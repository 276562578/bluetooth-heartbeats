import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const HR_REGEX = /^HR:(\d+) bpm$/;
const FOUND_REGEX = /^FOUND\|([^|]+)\|([^|]*)\|(.+)$/;
const STATUS_REGEX = /^STATUS:(.+)$/;

const HeartbeatIndicator = GObject.registerClass(
class HeartbeatIndicator extends PanelMenu.Button {
    _init(callbacks) {
        super._init(0.5, 'Bluetooth Heartbeats');
        this._callbacks = callbacks || {};

        this._hbox = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this._icon = new St.Label({
            text: '♥',
            style_class: 'heartbeats-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label = new St.Label({
            text: '-- bpm',
            style_class: 'heartbeats-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._hbox.add_child(this._icon);
        this._hbox.add_child(this._label);
        this.add_child(this._hbox);

        this._deviceLabel = new PopupMenu.PopupMenuItem('No device', {reactive: false});
        this._deviceLabel.label.set_style('font-weight: bold;');
        this.menu.addMenuItem(this._deviceLabel);

        this._scanItem = new PopupMenu.PopupMenuItem('Search devices...');
        this._scanItem.connect('activate', () => {
            if (this._callbacks.onScan)
                this._callbacks.onScan();
        });
        this.menu.addMenuItem(this._scanItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._deviceSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._deviceSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._disconnectItem = new PopupMenu.PopupMenuItem('Disconnect');
        this._disconnectItem.connect('activate', () => {
            if (this._callbacks.onDisconnect)
                this._callbacks.onDisconnect();
        });
        this.menu.addMenuItem(this._disconnectItem);

        this._lastDataTime = 0;
        this._scanning = false;
    }

    updateHR(hr) {
        this._label.set_text(`${hr} bpm`);
        this._lastDataTime = Date.now();
    }

    resetHR() {
        this._label.set_text('-- bpm');
    }

    setDeviceName(name) {
        this._deviceLabel.label.set_text(name ? `♥ ${name}` : 'No device');
    }

    setStatus(status) {
        switch (status) {
        case 'connecting':
            this._label.set_text('...');
            break;
        case 'disconnected':
        case 'no_device':
            this._label.set_text('-- bpm');
            break;
        }
    }

    setScanning(scanning) {
        this._scanning = scanning;
        this._scanItem.label.set_text(scanning ? 'Scanning...' : 'Search devices...');
        this._scanItem.setSensitive(!scanning);
    }

    clearDeviceList() {
        this._deviceSection.removeAll();
    }

    addDevice(addr, name, rssi) {
        const item = new PopupMenu.PopupMenuItem(`${name}  (${rssi} dBm)`);
        item.connect('activate', () => {
            if (this._callbacks.onDeviceSelected)
                this._callbacks.onDeviceSelected(addr, name);
        });
        this._deviceSection.addMenuItem(item);
    }
});

// BLE (Bluetooth Low Energy) requires a Python helper script because GJS
// does not have native BLE support. The helper uses the 'bleak' library.
export default class BluetoothHeartbeatsExtension extends Extension {
    enable() {
        this._settings = this._loadSettings();
        this._foundDevices = [];
        this._indicator = new HeartbeatIndicator({
            onScan: () => this._startScan(),
            onDeviceSelected: (addr, name) => this._selectDevice(addr, name),
            onDisconnect: () => this._disconnect(),
        });
        Main.panel.addToStatusArea('bluetooth-heartbeats', this._indicator);

        if (this._settings.deviceAddress) {
            this._indicator.setDeviceName(this._settings.deviceName || this._settings.deviceAddress);
            this._startHelper(this._settings.deviceAddress);
        } else {
            this._autoScanId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this._autoScanId = null;
                this._startScan();
                return GLib.SOURCE_REMOVE;
            });
        }

        this._staleCheckId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
            if (this._indicator &&
                this._indicator._lastDataTime > 0 &&
                Date.now() - this._indicator._lastDataTime > 15000)
                this._indicator.resetHR();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        if (this._autoScanId) {
            GLib.source_remove(this._autoScanId);
            this._autoScanId = null;
        }
        if (this._staleCheckId) {
            GLib.source_remove(this._staleCheckId);
            this._staleCheckId = null;
        }
        this._stopHelper();
        this._stopScan();
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
        this._foundDevices = [];
        this._settings = null;
    }

    _findPython() {
        const candidates = ['/usr/bin/python3', 'python3'];
        for (const p of candidates) {
            try {
                const proc = Gio.Subprocess.new(
                    [p, '-c', 'import bleak'],
                    Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE
                );
                proc.wait(null);
                if (proc.get_exit_status() === 0)
                    return p;
            } catch (e) {
                // try next candidate
            }
        }
        return 'python3';
    }

    // --- Settings ---

    _settingsPath() {
        return GLib.build_filenamev([this.path, 'settings.json']);
    }

    _loadSettings() {
        try {
            const file = Gio.File.new_for_path(this._settingsPath());
            const [ok, contents] = file.load_contents(null);
            if (ok)
                return JSON.parse(new TextDecoder().decode(contents));
        } catch (e) {
            // File doesn't exist yet — use defaults
        }
        return {deviceAddress: null, deviceName: null};
    }

    _saveSettings() {
        try {
            const file = Gio.File.new_for_path(this._settingsPath());
            const data = new TextEncoder().encode(JSON.stringify(this._settings, null, 2));
            file.replace_contents(data, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (e) {
            log(`BluetoothHeartbeats: failed to save settings: ${e.message}`);
        }
    }

    // --- Scan ---

    _startScan() {
        if (this._scanning)
            return;

        this._stopScan();
        this._scanning = true;
        this._foundDevices = [];
        this._indicator.setScanning(true);
        this._indicator.clearDeviceList();

        const pythonPath = this._findPython();
        const helperPath = GLib.build_filenamev([this.path, 'hr_ble_helper.py']);

        try {
            this._scanProc = Gio.Subprocess.new(
                [pythonPath, '-u', helperPath, '--scan'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );

            const stdout = this._scanProc.get_stdout_pipe();
            this._scanStream = Gio.DataInputStream.new(stdout);
            this._readScanLine();

            this._scanProc.wait_async(null, () => this._stopScan());
        } catch (e) {
            log(`BluetoothHeartbeats: scan failed: ${e.message}`);
            this._stopScan();
        }
    }

    _readScanLine() {
        if (!this._scanStream)
            return;

        this._scanStream.read_line_async(GLib.PRIORITY_LOW, null, (stream, result) => {
            try {
                const [line] = stream.read_line_finish(result);
                if (line === null)
                    return;

                const text = new TextDecoder().decode(line).trim();
                const foundMatch = text.match(FOUND_REGEX);
                if (foundMatch) {
                    const addr = foundMatch[1], name = foundMatch[2], rssi = parseInt(foundMatch[3]);
                    this._foundDevices.push({addr, name, rssi});
                    this._indicator.addDevice(addr, name, rssi);
                }
            } catch (e) {
                return;
            }
            this._readScanLine();
        });
    }

    _stopScan() {
        const found = this._foundDevices || [];
        this._scanning = false;
        if (this._scanStream) {
            try { this._scanStream.close(null); } catch (e) { /* */ }
            this._scanStream = null;
        }
        if (this._scanProc) {
            try { this._scanProc.force_exit(); } catch (e) { /* */ }
            this._scanProc = null;
        }
        if (this._indicator)
            this._indicator.setScanning(false);

        // Auto-connect if exactly one device found and no device currently selected
        if (found.length === 1 && !this._settings.deviceAddress) {
            const d = found[0];
            this._selectDevice(d.addr, d.name);
        }
    }

    // --- Device selection ---

    _selectDevice(addr, name) {
        this._disconnect();
        this._settings.deviceAddress = addr;
        this._settings.deviceName = name;
        this._saveSettings();
        this._indicator.setDeviceName(name);
        this._startHelper(addr);
    }

    _disconnect() {
        this._stopHelper();
        this._settings.deviceAddress = null;
        this._settings.deviceName = null;
        this._saveSettings();
        this._indicator.setDeviceName(null);
        this._indicator.resetHR();
    }

    // --- Helper process ---

    _startHelper(addr) {
        this._stopHelper();

        const pythonPath = this._findPython();
        const helperPath = GLib.build_filenamev([this.path, 'hr_ble_helper.py']);
        const argv = [pythonPath, '-u', helperPath];
        if (addr)
            argv.push(addr);

        try {
            this._subprocess = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );

            const stdout = this._subprocess.get_stdout_pipe();
            this._dataInputStream = Gio.DataInputStream.new(stdout);
            this._readNextLine();
        } catch (e) {
            log(`BluetoothHeartbeats: failed to start helper: ${e.message}`);
            this._scheduleRestart();
            return;
        }

        this._subprocess.wait_async(null, (proc, result) => {
            try { proc.wait_finish(result); } catch (e) { /* */ }
            this._cleanupStreams();
            if (this._settings?.deviceAddress)
                this._scheduleRestart();
        });
    }

    _readNextLine() {
        if (!this._dataInputStream)
            return;

        this._dataInputStream.read_line_async(GLib.PRIORITY_LOW, null, (stream, result) => {
            try {
                const [line] = stream.read_line_finish(result);
                if (line === null)
                    return;

                const text = new TextDecoder().decode(line).trim();

                const hrMatch = text.match(HR_REGEX);
                if (hrMatch && this._indicator)
                    this._indicator.updateHR(parseInt(hrMatch[1], 10));

                const statusMatch = text.match(STATUS_REGEX);
                if (statusMatch && this._indicator) {
                    const s = statusMatch[1];
                    if (s.startsWith('connecting'))
                        this._indicator.setStatus('connecting');
                    else if (s === 'connected')
                        this._indicator.setStatus('connected');
                    else if (s === 'disconnected')
                        this._indicator.setStatus('disconnected');
                }
            } catch (e) {
                return;
            }
            this._readNextLine();
        });
    }

    _scheduleRestart() {
        if (this._restartTimeoutId) {
            GLib.source_remove(this._restartTimeoutId);
            this._restartTimeoutId = null;
        }
        this._restartTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
            this._restartTimeoutId = null;
            if (this._settings?.deviceAddress)
                this._startHelper(this._settings.deviceAddress);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cleanupStreams() {
        if (this._dataInputStream) {
            try { this._dataInputStream.close(null); } catch (e) { /* */ }
            this._dataInputStream = null;
        }
    }

    _stopHelper() {
        if (this._restartTimeoutId) {
            GLib.source_remove(this._restartTimeoutId);
            this._restartTimeoutId = null;
        }
        this._cleanupStreams();
        if (this._subprocess) {
            try { this._subprocess.force_exit(); } catch (e) { /* */ }
            this._subprocess = null;
        }
    }
}
