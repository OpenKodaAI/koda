# 0192. Move the pointer from a process of its own

## Context

Desktop use needs native code that moves the pointer and presses keys. A crash
in it must not end the Core or main. Someone must be able to cut it off in the
middle of a call. Three platforms need three ways in, and Wayland asks the
person through a portal.

## Decision

Run the driver in a utility process that main starts and may kill. The Core
sends one validated request at a time over a port. One interface covers
`robotjs` 0.9.1 for macOS, Windows and X11, the RemoteDesktop portal through
`@homebridge/dbus-native`, and `uinput` after an explicit choice. Main tells the
driver where the windows of Koda are. The driver refuses input there and keeps
the times of its own events for the check of an injected click.

Main captures the screen and hands raw pixels to the Core. A worker of the Core
scales and encodes them with `sharp`.

## Consequences

A native failure ends one session. The driver holds no secret except the
restore token of the portal. A picture crosses one process boundary before it
is encoded, and its cost is measured with L27 B29. `robotjs` ships binaries for
the six targets, which enter the signature check of the release.

## Alternatives considered

`@nut-tree-fork/nut-js` is published less often. Loading the driver in main would put
native code beside the stop path. Encoding in main would hold the thread that
owns the hotkey.
