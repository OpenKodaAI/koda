# Wayland portal and `uinput` (M9)

Measured on Linux x64 on 2026-12-29 with `@homebridge/dbus-native` 0.7.9, Node 22.24.0 and the real
`dbus-daemon` 1.14.10. The bus is private: its own configuration in a temporary folder, one Unix
socket, no service files. The portal is a fake one, written over the same library
(`src/driver/wayland/testing.ts`). No compositor, GNOME, KDE or `/dev/uinput` was there. What the fake
portal does comes from the description of the portal, so it shows our side and not theirs.

## What the client needs of the bus

| Question                      | Result                                                                                                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| File descriptors              | None. One session has the input and the screen, and the driver reads only the size, the place and the number of the stream. `OpenPipeWireRemote` and `ConnectToEIS` are not called (R4446).                                                                                    |
| Address                       | The library also accepts `unixexec:`, which starts a program, and `tcp:`. The driver reads the address itself, takes only `unix:path=` and `unix:abstract=` and gives the library an open socket.                                                                              |
| Sign-in                       | `EXTERNAL` works. The library would also try `DBUS_COOKIE_SHA1` and `ANONYMOUS`, so the driver names the one.                                                                                                                                                                  |
| Sender of a signal            | `bus.signals` of the library drops it. The driver reads the raw messages, where the bus itself writes the sender.                                                                                                                                                              |
| A second process answers      | Every process of the person can send a `Response` with the right path, also to all. Without the check of the sender the driver took a false stream and a false token. With it, it waits for the portal.                                                                        |
| A second process listens      | The usual policy of a session bus lets every process of the person watch all messages. `dbus-monitor` saw the value of a call. So a program of the person can read the restore token while it travels. No client can prevent that. The same program can ask the portal itself. |
| Start of the portal           | `StartServiceByName` fails for a name without a service file, also when somebody has the name. The driver asks for the owner first and starts the portal only when there is none.                                                                                              |
| Portal or interface not there | The bus answers with an error at once. The driver says `computer.unsupported`.                                                                                                                                                                                                 |
| Portal ends                   | `NameOwnerChanged` with an empty new owner. It ends every wait and the session.                                                                                                                                                                                                |
| Kill of the driver            | The bus closes the connection and tells the portal, also when the driver was stopped with `SIGSTOP` before. The fake portal then has no session. Whether a compositor lets a pressed key go at that moment only a real one can show.                                           |

## Space of the coordinates

The portal takes a point in the logical unit of the compositor. At a scale of 1.25 a screen of 1920 ×
1080 pixels has a stream of 1536 × 864. So the space of the stream is not the space of the pixels, as
L23 §5.4 said before (R4596). The Core turns a pixel into a place with the size of the stream. A
click on pixel 960, 540 arrives at the fake portal at 768, 432.

The portal gives no name that Electron knows. The size of the stream finds the screen. Its place
decides only between screens of one size, because the corners of the portal and of Electron differ
when the scales differ.

## `uinput`

| Question                    | Result                                                                                                                                                                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ioctl`                     | Node has none, Electron 45 has no `node:ffi`, and no dependency offers one. The device needs `ioctl` before its first event.                                                                                                                              |
| Way without a native module | The driver opens `/dev/uinput` and hands the open file to `/usr/bin/python3` or `/usr/bin/perl`, which makes the calls and ends (R4599). `strace` with answers put in showed the right calls from both, `UI_SET_EVBIT`, `UI_SET_KEYBIT`, `UI_DEV_CREATE`. |
| Numbers and layout          | A C program with `linux/uinput.h` printed the numbers of the calls, the size of `input_event` (24) and of `uinput_user_dev` (1116) and the places of their fields. The tests hold the bytes to them. x64 and arm64 are equal, other machines may not be.  |
| End of the device           | It belongs to the open file. After the helper ended, only the driver had it: a pipe in its place was closed at once with the driver's end.                                                                                                                |
| Layout                      | A key has no character. The driver reads the layout from the X server beside the compositor, and types nothing that it does not find there.                                                                                                               |

## Only a real desktop can show

The steps are in the [manual checklist](../../testing/manual-checklist.md#desktop-use).

| What                                                                                  | Machine                        |
| ------------------------------------------------------------------------------------- | ------------------------------ |
| Dialog, its words, `persist_mode`, the new token at each start                        | GNOME, KDE Plasma              |
| Unit and place of the stream at 1.25 and with a second screen                         | GNOME, KDE Plasma              |
| Place of a screen as Electron tells it on Wayland                                     | GNOME, KDE Plasma              |
| Direction of a scroll, two clicks in a row, a character that the layout does not have | GNOME, KDE Plasma              |
| Whether an injected event sets the idle time to zero, and its delay                   | GNOME, KDE Plasma              |
| Pressed key and button after a kill                                                   | GNOME, KDE Plasma              |
| Stop shortcut and sign under a compositor                                             | GNOME, KDE Plasma              |
| Everything of `uinput` that is more than bytes                                        | Sway or another without portal |
