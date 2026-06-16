#!/usr/bin/env python3
"""BLE Heart Rate helper for GNOME Shell extension.

Modes:
  --scan            Scan for BLE heart rate devices, output found devices, exit
  <device_address>  Connect to specific device and stream heart rate
  (no args)         Auto-scan, connect to first found device, auto-reconnect

Output formats:
  FOUND|<address>|<name>|<rssi>    (scan results)
  HR:<bpm> bpm                     (heart rate data)
  STATUS:<message>                 (status updates)
"""
import asyncio
import signal
import sys

from bleak import BleakClient, BleakScanner

HR_SERVICE = "0000180d-0000-1000-8000-00805f9b34fb"
HR_MEASUREMENT = "00002a37-0000-1000-8000-00805f9b34fb"

def parse_hr(data):
    flags = data[0]
    hr_format = flags & 0x01
    if hr_format == 0:
        return data[1]
    return int.from_bytes(data[1:3], "little")

async def scan_for_devices(timeout=10):
    devices = await BleakScanner.discover(timeout=timeout, return_adv=True)
    found = []
    for addr, (dev, adv) in devices.items():
        if HR_SERVICE in (adv.service_uuids or []):
            name = adv.local_name or dev.name or "Unknown"
            rssi = adv.rssi
            found.append((addr, name, rssi))
            print(f"FOUND|{addr}|{name}|{rssi}", flush=True)
    return found

async def stream_heart_rate(addr):
    async with BleakClient(addr, timeout=15) as client:
        def callback(sender, data):
            hr = parse_hr(data)
            print(f"HR:{hr} bpm", flush=True)
        await client.start_notify(HR_MEASUREMENT, callback)
        print(f"STATUS:connected", flush=True)
        while client.is_connected:
            await asyncio.sleep(1)
    print(f"STATUS:disconnected", flush=True)

async def scan_and_stream():
    """Auto mode: scan, connect to first found, reconnect on disconnect."""
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, lambda: sys.exit(0))

    while True:
        try:
            found = await scan_for_devices(timeout=10)
            if not found:
                print("STATUS:no_device", flush=True)
                await asyncio.sleep(10)
                continue
            addr, name, _ = found[0]
            print(f"STATUS:connecting|{name}", flush=True)
            await stream_heart_rate(addr)
        except (OSError, asyncio.TimeoutError, Exception) as e:
            print(f"STATUS:error|{e}", flush=True)
        await asyncio.sleep(10)

async def main():
    if len(sys.argv) > 1:
        arg = sys.argv[1]
        if arg == "--scan":
            found = await scan_for_devices(timeout=10)
            if not found:
                print("STATUS:scan_done_none", flush=True)
            else:
                print(f"STATUS:scan_done|{len(found)}", flush=True)
        else:
            # Connect to specific device
            loop = asyncio.get_running_loop()
            for sig in (signal.SIGINT, signal.SIGTERM):
                loop.add_signal_handler(sig, lambda: sys.exit(0))
            while True:
                try:
                    print(f"STATUS:connecting", flush=True)
                    await stream_heart_rate(arg)
                except (OSError, asyncio.TimeoutError, Exception) as e:
                    print(f"STATUS:error|{e}", flush=True)
                await asyncio.sleep(10)
    else:
        await scan_and_stream()

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as e:
        import traceback
        traceback.print_exc()
        sys.exit(1)
