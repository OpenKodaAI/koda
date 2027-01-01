# Desktop driver on X11 (M9)

Measured on Linux x64 on 2026-12-29 with Electron 45.7.0, `robotjs` 0.9.1 and Xvfb with one display
of 1280 × 800 and no window manager. The driver ran in a `utilityProcess` of Electron. The container
runs as root, so these runs used `--no-sandbox`. The product never does.

## What was seen

| Question                     | Result                                                                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Load and start               | `robotjs` loads in a `utilityProcess` with its prebuilt binary. The process answers 56 ms after the fork, a second one after 55 ms.                                                                                                  |
| Coordinates                  | One space for `robotjs`, the root window and `screen.getCursorScreenPoint()`: pixels from the top left corner. A place outside is moved to the edge without an error, so the driver compares the place it reads back.                |
| Time of a call               | About 10 ms for each call, 210 ms for a double click.                                                                                                                                                                                |
| Text with `robotjs`          | `Az1 @#` arrives through `unicodeTap`. `ã`, `ç`, `€` and `😀` give nothing. `typeString('ação 😀 x')` gives `ao  x`. A character is cut to a byte.                                                                                   |
| Text over our own connection | XTEST with borrowed keys types `Olá, ação ÇÃO`, `€ß`, `😀👍`, `日本` and Polish letters into a text field of Chromium without a loss. 73 characters take 340 ms.                                                                     |
| Borrowed keys                | Chromium reads a key with its old character when it is pressed right after `ChangeKeyboardMapping`. A wait of 100 ms after the change and before the next use of a key is enough here. One change for all characters keeps it short. |
| Scroll                       | `scrollMouse(0, 3)` goes up and `(2, 0)` goes left. A notch is 120 pixels in Chromium.                                                                                                                                               |
| Idle time                    | A move, a key and a click of the driver all set `powerMonitor.getSystemIdleTime()` to 0. So X11 counts injected events, and the check of L23 §5.7 needs the times of the driver.                                                     |
| Kill inside a call           | `SIGKILL` ends the process in 4 ms, also while it hangs in a call of the library.                                                                                                                                                    |
| Keys after a kill            | Shift and the left button stay down in the X server. A fresh driver lets them go.                                                                                                                                                    |
| Global shortcut              | A second registration of the same keys returns `false`. Injected keys fire the shortcut too, so an agent can stop itself and cannot prevent a stop.                                                                                  |
| `desktopCapturer`            | 15 ms for a picture. `display_id` equals the id of `screen`. The requested size of the display is exact. A request with another shape keeps the shape of the display (300 × 300 gives 300 × 188), so main checks the size.           |
| Black screen                 | A bare root window gives `(0, 0, 0, 255)` for each pixel. The cover byte is what tells it from a frame in which nothing was drawn.                                                                                                   |

## The stop, measured in the built app

`e2e/electron/computer.electron.ts` presses the shortcut at the X server while the Core is stopped
with `SIGSTOP`. It reads the pointer from the X server without a pause between two reads.

| Driver at the press     | Last move of the pointer | Mouse button let go |
| ----------------------- | ------------------------ | ------------------- |
| moves without end       | 0 to 2 ms                | 132 to 271 ms       |
| stopped inside its work | 0 ms                     | 114 to 219 ms       |

Five runs with a working driver and five with a stopped one. The browser process that the Core had named got `SIGKILL` after one second.

## Not verified here

| What                                                                                       | Machine                                   |
| ------------------------------------------------------------------------------------------ | ----------------------------------------- |
| `robotjs` in the packaged and signed app, and which process macOS names for Accessibility  | macOS                                     |
| Coordinates of `robotjs` in points, with Retina and with a second display of another scale | macOS                                     |
| Coordinates with a scale of 150 % and with two displays of different scales                | Windows                                   |
| `ã`, `ç`, an emoji and Japanese through `unicodeTap`                                       | macOS and Windows                         |
| Modifiers after a kill, and that the release of a button that was not down has no effect   | macOS and Windows                         |
| Whether an injected event changes the idle time                                            | macOS and Windows                         |
| A frame without the permission is empty and not a picture of the wallpaper                 | macOS                                     |
| The refusal of input by a window with higher rights                                        | Windows                                   |
| A panel that takes a click and leaves the keys where they are                              | macOS, Windows, X11 with a window manager |
| The sign and the panel are absent from a capture                                           | macOS and Windows                         |
| The borrowed keys with an input method such as IBus or Fcitx                               | Linux desktop with X11                    |
