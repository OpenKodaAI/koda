# 08 — Quick search

One box to go anywhere or do anything. `mod+K`, or the sidebar search field. Owner: `features/search`.

## Layout

Centred dialog, 640px wide, top at 18% of the window, `rounded-xl shadow-lg bg-overlay`, scrim behind.

1. **Input row** (48px): search icon, input ("Search or type a command…"), scope chip when a scope is
   active, `Esc` hint.
2. **Results** (max 420px, scroll): grouped with small neutral headers ("Needs you" is
   `text-fg-secondary`, not amber). While the index loads, an inline `MascotLoader` replaces the rows.
3. **Footer** (32px): key hints — `↑↓` navigate · `↵` open · `mod+↵` open in new tab · `Tab` filter.

## Content

- **Empty query**: "Needs you" (from the Core, `search.home`), "Recent" (last 6 conversations/pages), "Suggested
  actions" (New chat, New agent, New task, Toggle theme).
- **Typing**: `search.query` ranks agents, conversations, messages, artifacts, tasks and automations.
  A request that nobody waits for any more is cancelled. A message opens at its place in the
  conversation. Projects and pull requests, commands and settings are matched in the window, so they
  work while the Core does not answer. Max 5 per group with "Show all".
- **Scopes**: typing `@` limits to agents, `#` to channels, `>` to commands, `/` to settings. `Tab`
  on a group header scopes to that group; Backspace on an empty input clears the scope.

## Result row (40px)

Leading visual (agent avatar, status glyph for tasks, icon for commands), title with the matched
characters in `text-fg` and the rest `text-fg-secondary`, subtitle (role, branch, section) in muted,
right-aligned meta (shortcut for commands, time for conversations). Active row: `bg-hover` with a
2px accent bar on the left.

Commands come from every feature's manifest (`commands`) plus built-ins: theme (dark/light/system),
language, toggle sidebar, toggle right panel, open settings sections.

## Behaviour

- Opens with scale-in 180ms; results cross-fade as the query changes (no layout jump: the list
  height animates).
- Enter navigates the active tab; `mod+Enter` opens a new tab; the dialog closes.
- No results: small mascot (`waiting`) and "Nothing found for “query”" with "Ask <lead> instead",
  which opens the direct chat of the lead agent (R4371). Without a lead it opens the choice of an agent.

## Acceptance

- Fully usable without a mouse.
- Shows results from at least agents, conversations, tasks, automations, pull requests, commands and
  settings.
