# 01 — Shell

The frame that never changes: title bar on top, sidebar left, page in the middle, optional
contextual panel right, status bar at the bottom. Owner: `app/shell`.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ● ● ●  ◧  ‹ ›  │ tab │ tab │ tab │ +                              ◨      │ title bar 40
├───────────┬──────────────────────────────────────────┬───────────────────┤
│           │                                          │                   │
│  sidebar  │                 page                     │   right panel     │
│  280      │            (bg-canvas, rounded)          │   360             │
│           │                                          │                   │
├───────────┴──────────────────────────────────────────┴───────────────────┤
│ status bar 28                                                            │
└──────────────────────────────────────────────────────────────────────────┘
```

## Layout

- Window background is `frame`. The sidebar sits directly on the frame (no card). The page and the
  right panel are `canvas` cards with `rounded-xl` and a hairline border, separated by a 4px gap that
  hosts the resize handle. 4px gap between the cards and the status bar / window edge on the right.
- Minimum window 960×600. Below 1240px wide the right panel overlays the page instead of pushing it.

## Title bar (40px, drag region)

Left to right:

1. **Window controls gap** — 76px on macOS (traffic lights are native). On Windows/Linux the native
   controls are on the right: reserve 138px at the far right instead. In the browser build draw
   inert macOS-style dots so screenshots look like the app.
2. **Toggle sidebar** (`mod+B`), **Back**, **Forward** (`mod+[` / `mod+]`) — ghost icon buttons;
   back/forward disabled when there is no history.
3. **Tab strip** — one tab per open page.
   - Tab: 32px tall, `rounded-md`, icon (mascot for agent chats, glyph otherwise), title (truncate,
     max 200px), close `×` on hover. Active: `bg-active text-fg`; inactive: `text-fg-muted`,
     hover `bg-hover`.
   - Tab state glyph replaces the icon when the page reports `working`, `needs-you`, `done` or
     `failed` (see `usePageTab`).
   - `+` opens quick search in "open in new tab" mode. Middle-click or `mod+W` closes a tab; the
     last tab cannot be closed. Tabs reorder by drag.
   - Clicking a sidebar item navigates the active tab; `mod+click` opens a new tab.
   - Tabs shrink evenly down to 96px, then the strip scrolls horizontally with fade edges.
4. **Right side** — toggle right panel (`mod+.`), shown only when the page provides panel content.

Everything interactive is `no-drag`.

**The way back.** A page that opens from another one has an arrow in front of its title. It leads to
the place the person came from (settings remember the page before them), or to the parent page when
there is none; the arrows of the title bar go through the whole history (R5773).

## Right panel

- Two kinds, each remembered on its own (R5774): **context** (a chat, a project), open at first, and
  **overview** (agents, tasks, automations, reports, models, integrations), closed until asked for,
  because it repeats in numbers what the page already lists.
- Shows what the current page passes through `<RightPanelContent>` (agent home in chats, task
  detail, source control…). Hidden entirely when the page provides nothing.
- Width 360 by default, resizable 280–640 by dragging its left edge; double-click resets.
- Opens/closes with a 240ms width + fade transition; the page reflows smoothly.

## Sidebar docking

- Resizable 220–420 by dragging its right edge; double-click resets to 280.
- Collapses to a 52px icon rail (see 02). The transition is a 240ms width tween.

## Keyboard

`mod+K` quick search · `mod+B` sidebar · `mod+.` right panel · `mod+,` settings · `mod+N` new chat ·
`mod+1…9` switch tab · `mod+W` close tab · `mod+[` / `mod+]` back/forward.

## Acceptance

- Resizing either panel is smooth (no text reflow jank) and persists across reloads.
- The tab strip never pushes the right-side buttons off screen.
- Works with `?platform=mac` and `?platform=win`.
