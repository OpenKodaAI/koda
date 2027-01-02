# 0211. A frame that lets the desktop through

## Context

The frame of the window, which holds the bar, the sidebar and the strip at the foot, had a still
light in violet and rose over a solid colour (ADR 0201). The light was decoration in the one colour
that means Koda and its agents, and it was the same over every desktop. The owner asked for a frame
that is a soft blur of what is behind the window, as easy to read as before.

A page cannot see what is behind its window, so only the system can draw that. macOS and Windows 11
have materials for it. Linux has no such thing that Electron can ask for, and a browser and a phone
have no window of their own.

## Decision

**The system draws the material, the page tints it.** The window asks for a material and has a clear
background. The body paints `--bg-frame` over it at 84 % (dark) and 86 % (light), and not at 100 %.
The page, the side panel, the first use and everything that floats stay opaque.

| System               | Material            | Why this one                                                                                                    |
| -------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------- |
| macOS                | vibrancy `sidebar`  | the material of the system for this place; it follows the state of the window as in other apps                  |
| Windows 11 from 22H2 | `acrylic`           | blurs what is behind the window. Mica shows the wallpaper only, and not the windows in between                  |
| other Windows, Linux | none, a solid frame | below build 22621 Electron leaves a window without a material see-through and black, so main looks at the build |
| browser, phone       | none, a solid frame | there is no window of Koda                                                                                      |

`transparent` stays off. With it macOS gives no shadow and no round corners, and Windows does not
maximise the window.

**Words pass AA over every desktop.** The blur, the dimming and the tint of the system help, but they
have no published values and differ by version. So the test counts without them: raw white, black and
loud colours behind the tint. The quiet words of the frame and its state colours are a little
stronger there (`on-frame`), because the tint alone would have to be at 95 % and nothing would be
seen through it. The sidebar, the bar and the strip carry `on-frame`; the page does not.

**The page decides, main follows.** The page knows the theme and the setting before it draws
(`first-paint.js`), so it marks the document (`data-frame`) and tells main with `koda:window-look`:
a theme and a yes or no, nothing else. Main sets the theme of the system for its windows from that,
which gives the material, the buttons of Windows and the colour of a resize the look of Koda and not
that of the system. Main tells the page that there is a material with an argument of the window, not
by its name of the system.

**Less when a person asks for less.** "Translucent frame" in the appearance turns it off on one
device. It is on by default and shown only where there is a material. "Reduce transparency", a higher
contrast and the forced colours of the system make the frame solid by themselves, also while Koda
runs, because the browser engine follows them as media queries.

## Consequences

- No violet light is left, also not on Linux, in the browser and in the first use. Violet again means
  Koda, its agents and what is live.
- Word colours of the frame have a second set of tokens. A new token for words that is used in the
  sidebar needs one too; `window-frame-tokens.test.ts` holds the contrast.
- A new thing that lies straight on the frame must not assume an opaque colour under it.
- The system draws the material, so no test here sees it. What a person looks at on a Mac and on
  Windows is in the [manual checklist](../testing/manual-checklist.md).
- Checked in the sources of Electron 45.7.0 and in the documents of Microsoft on
  [system backdrops](https://learn.microsoft.com/windows/win32/api/dwmapi/ne-dwmapi-dwm_systembackdrop_type)
  and [Mica](https://learn.microsoft.com/windows/apps/design/style/mica), on 2 January 2027.
