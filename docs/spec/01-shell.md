# 01 — Shell

The frame that never changes: title bar on top, sidebar left, page in the middle, optional
contextual panel right, and a strip at the bottom with the navigation between what the team does and
what the day costs. Owner: `app/shell`.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ● ● ●  ◧  ‹ ›  │ tab │ tab │ tab │ +                              ◨      │ title bar 44
├───────────┬──────────────────────────────────────────┬───────────────────┤
│           │                                          │                   │
│  sidebar  │                 page                     │   right panel     │
│  280      │            (bg-canvas, rounded)          │   360             │
│           │                                          │                   │
├───────────┴──────────────────────────────────────────┴───────────────────┤
│ team, usage           ( ⌂  ✉  ✓  ⚙  ☺  ▤ )            day, machine, stop │ strip 56
└──────────────────────────────────────────────────────────────────────────┘
```

## Layout

- Window background is `frame`. On macOS and Windows 11 (22H2 and later) it is translucent: a soft
  blur of what is behind the window shows through the bar, the sidebar and the strip, under a tint
  that keeps every word readable. On other systems, in the browser and on a phone it is solid, and
  also when the system asks for less transparency or more contrast, or "Translucent frame" is off in
  the appearance settings (ADR 0211). It has no light or colour of its own.
  The sidebar sits directly on the frame. The page and the right panel are opaque
  `canvas` with `rounded-panel`, with a gap between them that hosts the resize handle.
- Below 700px the window is a phone: see [On a phone](#on-a-phone).
- Minimum window 960×600. Below 1240px wide the right panel overlays the page instead of pushing it.

## Title bar (44px, drag region)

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
4. **Right side** — toggle right panel (`mod+.`), shown only when the page provides panel content. While
   the panel is closed, a small count on it says how many files the agents made in the open conversation.

Everything interactive is `no-drag`.

**The way back.** A page that opens from another one has an arrow in front of its title. It leads to
the place the person came from (settings remember the page before them), or to the parent page when
there is none; the arrows of the title bar go through the whole history (R5773).

## On a phone

```
┌────────────────────────┐
│ ‹  Name 12      ⌕  …  + │ one bar 52: the page puts its name and its buttons here
├────────────────────────┤
│                        │
│          page          │
│                        │
├────────────────────────┤
│  ⌂    ✉    ▭    ✓    … │ five places with their names
└────────────────────────┘
```

- **One bar** (ADR 0204). The arrow, the name and the actions of a page are in the bar of the window,
  through `InPageBar`. Where a page puts nothing, the shell shows the name of the tab and the search.
  Home has no name there: its greeting is the title.
- **Navigation**: Home, Chats, Inbox, Tasks, More. More is a sheet with Automations, Agents, Reports,
  the settings and the account, which on a paired phone also holds notifications and "Sign out". A conversation, a form and every page that opens from another one have no
  navigation and an arrow.
- **Chats** is the sidebar as a page, over the page that was open. Choosing one closes it. The arrow of
  that conversation leads back to it; the arrow of a conversation that was opened from elsewhere
  leads there.
- `Dialog` and `Drawer` come from below over the whole width and can be pulled down. The side panel
  fills the page, and the arrow closes it. The overview panels are not there.
- Sizes come from the tokens of `touch.css` where the pointer is a finger.
- While the keyboard is open the app ends above it, and the bar stays in sight.

## Right panel

- Two kinds, each remembered on its own (R5774): **context** (a chat, a project), open at first, and
  **overview** (agents, tasks, automations, reports, models, integrations), closed until asked for,
  because it repeats in numbers what the page already lists.
- Shows what the current page passes through `<RightPanelContent>` (agent home in chats, task
  detail, source control…). Hidden entirely when the page provides nothing.
- Width 360 by default, resizable 280–640 by dragging its left edge; double-click resets.
- Opens and closes with a spring; the page reflows smoothly.

## Sidebar docking

- Resizable 220–420 by dragging its right edge; double-click resets to 280.
- Collapses to a 52px icon rail (see 02). The width moves with a spring.

## Keyboard

`mod+K` quick search · `mod+B` sidebar · `mod+.` right panel · `mod+,` settings · `mod+N` new chat ·
`mod+1…9` switch tab · `mod+W` close tab · `mod+[` / `mod+]` back/forward.

## Acceptance

- Resizing either panel is smooth (no text reflow jank) and persists across reloads.
- The tab strip never pushes the right-side buttons off screen.
- Works with `?platform=mac` and `?platform=win`.
