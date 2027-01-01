# 02 — Sidebar

Where everything lives. Top: search and fixed destinations. Middle: named sections the user owns.
Bottom: workspace utilities. Owner: `features/sidebar`.

## Anatomy (expanded, 280px)

1. **Search field** — looks like an input, opens quick search (`mod+K` hint on the right). Next to
   it a `+` button with a menu: New chat, New agent, New channel, New task, New automation, Add
   project.
2. **Destinations** — fixed rows with icon, label and optional count:
   Inbox (unread count) · Tasks (needs-you count; a small amber dot marks it, the number stays neutral) · Automations · Agents · Reports.
   The counts are `inbox.counts.all` and `tasks.counts.needsYou`; there is none until the Core answers.
3. **Sections** — from `services.sidebar.sections()`. Built-in kinds `agents`, `channels`,
   `projects`, plus any number of `custom` sections (e.g. "Launch").
   - Header: name in `text-2xs font-medium text-fg-muted`; chevron and actions (`+`, `⋯`) appear on
     hover. Click toggles collapse with a 200ms height animation. `⋯` menu: Rename, Sort by
     (Recent / Unread first / Name), Collapse others, Delete section (custom only).
   - A collapsed section that contains unread items shows a small dot next to its name.
   - Sections and rows reorder by drag (a 2px insertion line shows the drop position); rows can be
     dragged into another section. "New section" sits at the end of the list as a quiet row.
4. **Footer** — the user chip only; Integrations, Models, Settings and Help live in the account menu it opens, to leave the list more vertical room. Formerly an icon row plus the user chip
   (avatar, name; menu: Profile, Theme submenu, Language submenu, Keyboard shortcuts, Sign out).

## Rows

**Conversation row (dm)** — 48px: agent avatar (`md` in a 36px slot, with status), then two lines:
name on the first, last message preview on the second (`text-xs text-fg-muted`, one line). No role
tag. Right: relative time; a neutral unread count (`bg-active text-fg`, muted conversations: text
only) replaces the time when > 0. Unread rows have a **bold** name and a `text-fg-secondary`
preview.

**Conversation row (channel)** — same, but the avatar is an `AgentStack layout="grid"` and the name
is prefixed with `#`.

**Agent row** — 44px: `md` avatar, name and role (`text-xs text-fg-muted`) on two lines.

**Project row** — repo icon, `owner/name`, host label (plain text, no box). Expands to its worktrees:

- Worktree row: status glyph (working/needs-you/done/failed/idle), name, `primary` tag, and on the
  second line the branch in mono. Right: `+36 −3` and a red dot when checks fail.
- Under a worktree: its sessions (indented, 28px): status glyph, title, model slug in mono, time.
  The glyph comes from the open runs of the session (`runs.listActive`, R5587): working, needs you,
  waiting, or idle without one.

**Selected** row: `bg-selected`. **Hover**: `bg-hover` and a trailing `⋯` button (Pin, Mark as
read/unread, Mute, Move to section ▸, Open in new tab, Archive).

Row context menu = the same `⋯` menu.

Project rows add **Git profile ▸** first (then a separator): the profiles as radio items, usable ones
first, with logo, label, "Default" on the default one and the handle; profiles of another service
are disabled with the reason ("GitLab account — this project is on GitHub"). Then "Use the default
profile" (only when the project has its own pick), a separator and "Manage profiles…" (→
Settings → Git; "Add a Git profile…" when there are none). Choosing shows the same toast with Undo
as the code header (see 11 — Code).

## Collapsed (52px rail)

- Only icons: search, the five destinations (with dot badges), then one avatar per pinned/unread
  conversation (max 8, then `+N`), then the user avatar (same account menu).
- Every icon has a tooltip on the right. With a dot, the tooltip says the count ("Inbox · 7 unread"). Hovering the rail for 400ms does **not** auto-expand.
- Toggle with `mod+B` or the title-bar button.

## States

- Loading: 8 skeleton rows.
- Empty custom section: "Drag a conversation here".
- Filter: typing in quick search is the way to find things; the sidebar itself has an "Unread only"
  toggle in the `+`-adjacent filter button.

## Acceptance

- Collapse/expand of a section and of the whole sidebar is animated and persists.
- Unread is visible in three ways: bold title, count badge, section dot when collapsed.
- Agent mood changes (working, waiting, error) are visible on the avatar without opening the chat.
