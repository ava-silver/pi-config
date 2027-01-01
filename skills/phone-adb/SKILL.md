---
name: phone-adb
description: 'Run adb against this phone from inside nix-on-droid over Wireless debugging. Use when you need an adb shell, to install or inspect apps, grant permissions, or read logcat on this phone. Triggers: "adb", "wireless debugging", "logcat", "pm grant".'
---

# Phone ADB

`adb` (from `android-tools`, in `hosts/phone/default.nix`) talks to this phone's own adbd over Wireless debugging. Wi-Fi must be connected; the connection port changes whenever Wireless debugging toggles or the phone reboots. This build has no mDNS, so ports come from the settings screen.

## Check first

```bash
adb devices
```

A `<ip>:<port> device` line means it works; skip setup.

## Pair and connect

Pairing persists across reboots (keys live in `~/.android`). Connecting needs the current port.

1. Ask the user to open **Settings > Developer options > Wireless debugging**, turn it on, and tap **Pair device with pairing code**. Ask for the IP, pairing port, and six-digit code. The pairing dialog must stay open; split-screen or a floating window works.
2. Pair: `adb pair <ip>:<pairing-port> <code>`
3. Ask for the port on the main Wireless debugging screen (it differs from the pairing port), then `adb connect <ip>:<port>`.
4. Confirm with `adb devices` and `adb shell id` (expect `uid=2000(shell)`).

## Tips

- `adb shell pm grant <pkg> <permission>` grants permissions that the app UI cannot, such as `android.permission.WRITE_SECURE_SETTINGS`.
- `adb shell settings put global ...` and `adb logcat -d | tail` work as on any device.
- If `adb devices` shows `offline` or nothing after a reboot, toggle Wireless debugging off and on, then run `adb connect` with the new port.
- Keep `adb` commands time-bounded (`timeout 30 adb ...`); a stale connection hangs.
