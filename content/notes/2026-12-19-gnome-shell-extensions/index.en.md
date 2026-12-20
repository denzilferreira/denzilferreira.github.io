---
title: "GNOME Shell extensions: battery time and touchscreen toggle"
date: 2026-12-19
summary: "Notes on two small GNOME Shell extensions: remaining battery time in the top bar, and toggling touchscreen input from Quick Settings."
cover:
  image: images/battery-time.jpg
  relative: true
  hiddenInSingle: true
---

Two small GNOME Shell extensions I published in December 2026. Both are plain JavaScript with no external dependencies, licensed GPL-3.0.

## Battery Time

[Repository: denzilferreira/gnome-shell-battery-time](https://github.com/denzilferreira/gnome-shell-battery-time)

Shows the estimated remaining battery time in the top bar — `2h 5m` while discharging, or time until full while charging. When no estimate is available it falls back to `Full`, `Plugged in`, `Empty`, or `—`. The icon matches GNOME's own battery icon, including charging and plugged-in variants.

![Battery Time panel menu showing remaining time and battery details](images/battery-time.jpg)

Clicking the panel label opens a menu with status, charge, remaining time, power draw, energy, and battery health. Preferences let you toggle the icon, percentage and charging time, and choose the panel section (left/center/right).

**How it works:** the extension reads UPower's `DisplayDevice` over D-Bus (`org.freedesktop.UPower`), which aggregates all batteries and provides smoothed time estimates. If UPower is unavailable or gives no estimate, it computes an estimate from `/sys/class/power_supply`.

## Touchscreen Toggle

[Repository: denzilferreira/gnome-shell-touchscreen-toggle](https://github.com/denzilferreira/gnome-shell-touchscreen-toggle)

Adds a **Touchscreen** tile to Quick Settings (the top-right system menu) that enables or disables touchscreen input at runtime — no logout, restart, or driver unload required. Touchpads, mice and keyboards are unaffected. When touch is disabled, a small `touch-disabled-symbolic` icon also appears in the top bar as a reminder.

![Touchscreen tile in Quick Settings with touchscreen off](images/touchscreen-toggle.jpg)

**How it works:** the extension discovers input devices tagged `ID_INPUT_TOUCHSCREEN=1` by udev and toggles each kernel input device's `/sys/class/input/inputN/inhibited` attribute. When inhibited, the kernel stops delivering touch events to libinput/Mutter, so touches are ignored by the compositor and every Wayland client; re-enabling writes `0` and touch works again immediately.

Because sysfs input attributes are root-owned, toggling goes through a small root-owned helper (`/usr/local/libexec/touchscreen-toggle-helper`) plus a PolicyKit action that permits the active local session to run only that helper — with no arguments other than `enable` or `disable` — through `pkexec`, so toggling doesn't prompt for a password. The helper itself accepts no device paths or arbitrary values.

Two caveats: it needs a kernel that exposes the input `inhibited` attribute (present in Fedora 45's kernel; check `/sys/class/input/input*/inhibited`), and the state is read from the kernel each time and never persisted across reboots — after a reboot touch input starts enabled again, which avoids locking out a touch-only device across restarts.

If the helper, attribute or PolicyKit action is unavailable, the tile shows "Setup required" or "Unavailable" and is not clickable.

## Install

Both can be installed from source — clone the repo, copy the files into your user extensions directory under the UUID declared in `metadata.json`, and run `gnome-extensions enable <uuid>` (see the READMEs for the exact steps). Touchscreen Toggle additionally needs its one-time privileged helper setup: `sudo ./install.sh`.
