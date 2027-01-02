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
background. The body paints `--bg-frame` over it at 72 % (dark) and 60 % (light), and not at 100 %.
The page, the side panel, the first use and everything that floats stay opaque.

| System               | Material            | Why this one                                                                                                    |
| -------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------- |
| macOS                | vibrancy `sidebar`  | the material of the system for this place; it follows the state of the window as in other apps                  |
| Windows 11 from 22H2 | `acrylic`           | blurs what is behind the window. Mica shows the wallpaper only, and not the windows in between                  |
| other Windows, Linux | none, a solid frame | below build 22621 Electron leaves a window without a material see-through and black, so main looks at the build |
| browser, phone       | none, a solid frame | there is no window of Koda                                                                                      |

`transparent` stays off. With it macOS gives no shadow and no round corners, and Windows does not
maximise the window.

**Words pass AA over every desktop, and the desktop can be seen.** A material covers what is behind
with a colour of its own before our tint comes on top. Counted over raw white and black the tint had
to be 84 and 86 %, and then a white window behind the frame and a black one differ by 22 of 255 steps
in the dark and 11 in the light: nearly nothing. So the test puts white, black and loud colours
through a model of the material first (`test/fixtures/frame-material.ts`):

| Material        | Model                                                          | Where the numbers are from                                                                                        |
| --------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Windows acrylic | brightness of `#2c2c2c` at 96 %, of `#fcfcfc` at 85 %, own hue | published by Microsoft in [WinUI][winui]. That the window material of the system has the same is likely, not said |
| macOS `sidebar` | `#1f1f1f` at 45 %, `#f7f7f7` at 70 %                           | **assumed.** Apple publishes no value and we found no measurement                                                 |

The assumption for macOS takes the weaker cover of the two dark and of the two light materials in a
[public imitation][imitation] of the older ones (45 and 80 %, 70 and 85 %). Its `mediumLight`, at 30 %,
is left out: that is a judgement, and no source says which of them `sidebar` is like. The dark tint is
as low as AA allows over the assumption. The light one could go to 40 % and stays at 60 %, which holds
down to a cover of 58 %. [Cherry Studio][cherry], an Electron app with the same vibrancy `sidebar`, has
55 % in both themes, and [VS Code Vibrancy][vscode] has 30 % on macOS and 80 % on acrylic.

**If the real cover is weaker than assumed, quiet words fall below AA**: in the dark over a white window
and in the light over a black one, to 3.1:1 and 2.4:1 if there were no cover at all. So the manual
checklist has a step for it.

The quiet words of the frame and its state colours are a little stronger there (`on-frame`), because
the tint would have to be higher without that. The sidebar, the bar and the strip carry `on-frame`; the
page does not.

[winui]: https://github.com/microsoft/microsoft-ui-xaml/blob/main/controls/dev/Materials/Acrylic/AcrylicBrush_themeresources.xaml
[imitation]: https://gist.github.com/wwwonka/e606e4319566a2a01b52715341158876
[cherry]: https://github.com/CherryHQ/cherry-studio/blob/v1.5.0/src/renderer/src/assets/styles/color.scss
[vscode]: https://github.com/illixion/vscode-vibrancy-continued/blob/main/themes/Default%20Dark.json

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
- Acrylic evens out the brightness of what is behind and keeps its hue. On Windows the frame follows
  colours, and a white and a black window behind it look nearly the same.
- The system draws the material, so no test here sees it. What a person looks at on a Mac and on
  Windows is in the [manual checklist](../testing/manual-checklist.md).
- Checked in the sources of Electron 45.7.0 and in the documents of Microsoft on
  [system backdrops](https://learn.microsoft.com/windows/win32/api/dwmapi/ne-dwmapi-dwm_systembackdrop_type)
  and [Mica](https://learn.microsoft.com/windows/apps/design/style/mica), on 2 January 2027. The values
  of the materials and of the other apps were read on the same day.
