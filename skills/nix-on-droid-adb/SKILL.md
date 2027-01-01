---
name: nix-on-droid-adb
description: 'Run adb against this phone or Google TV Streamer from inside nix-on-droid over Wireless debugging. Use when you need an adb shell, to install or inspect apps, grant permissions, or read logcat on the device. Triggers: "adb", "wireless debugging", "logcat", "pm grant".'
---

# Nix-on-Droid ADB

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

## Google TV Streamer (`tv` host)

The TV runs the `tv` host (`NIX_DROID_HOST=tv`). It needs the `master` build of ava-silver/nix-on-droid-app (32-bit app, aarch64 bootstrap). The settings screen can't stay open beside the terminal, so skip pairing:

1. From another machine that already has adb access, run `adb tcpip 5555` against the TV. Otherwise pair once with `tv-adb pair <pairing-port> <code>` and run `tv-adb connect <port>`, which pins 5555 itself.
2. In the TV terminal, run `tv-adb connect`. It connects to `localhost:5555`; accept the **Allow debugging** prompt with the remote and tick **Always allow**.
3. Confirm with `adb -s localhost:5555 shell id`.

Port 5555 resets on reboot. Drive the TV terminal from a remote machine with `adb shell input text '<text>'` followed by `input keyevent KEYCODE_ENTER`. Sideloading needs `settings put global verifier_verify_adb_installs 0` first, because Play Protect blocks the install; delete the setting afterward.

## Tips

- `adb shell pm grant <pkg> <permission>` grants permissions that the app UI cannot, such as `android.permission.WRITE_SECURE_SETTINGS`.
- `adb shell settings put global ...` and `adb logcat -d | tail` work as on any device.
- If `adb devices` shows `offline` or nothing after a reboot, toggle Wireless debugging off and on, then run `adb connect` with the new port.
- Keep `adb` commands time-bounded (`timeout 30 adb ...`); a stale connection hangs.
