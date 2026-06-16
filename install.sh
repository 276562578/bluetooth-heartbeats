#!/bin/bash
set -e

UUID="bluetooth-heartbeats@heartbeats.local"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$UUID"

echo "Installing Bluetooth Heartbeats GNOME extension..."

mkdir -p "$EXT_DIR"

cp "$SRC_DIR/gnome-extension/extension.js" "$EXT_DIR/"
cp "$SRC_DIR/gnome-extension/metadata.json" "$EXT_DIR/"
cp "$SRC_DIR/gnome-extension/stylesheet.css" "$EXT_DIR/"
cp "$SRC_DIR/hr_ble_helper.py" "$EXT_DIR/hr_ble_helper.py"
chmod +x "$EXT_DIR/hr_ble_helper.py"

# Package as zip for gnome-extensions install (better compatibility)
cd "$SRC_DIR/gnome-extension"
cp "$SRC_DIR/hr_ble_helper.py" .
zip -qr /tmp/bluetooth-heartbeats.shell-extension.zip metadata.json extension.js stylesheet.css hr_ble_helper.py
rm -f hr_ble_helper.py

echo "Installed to $EXT_DIR"

# Install/upgrade via gnome-extensions
gnome-extensions install --force /tmp/bluetooth-heartbeats.shell-extension.zip 2>/dev/null && echo "Extension registered." || true

echo ""
echo "To activate: log out and log back in (GNOME Shell restart required)."
echo "Then enable: gnome-extensions enable $UUID"
