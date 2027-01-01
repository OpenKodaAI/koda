# 03 — Status bar

The 56px strip at the bottom of the window. On the left what the team does and what it has left, in
the middle the navigation (02 — Sidebar), on the right the day and the machine. Quiet by default
(`text-xs text-fg-muted`), loud only when something needs attention. Every item is a button that
opens a popover above it. Owner: `features/statusbar`.

## Left — the team

- **Agents**: `● 4 running` with a pulsing dot when > 0. Popover lists running agents (avatar,
  activity line, elapsed time, Stop button). An agent that has a browser or this computer open says
  "using the browser" or "controlling the screen" in place of its activity (L23 §9). `?` when the count is not known.
- **Needs you**: `? 2` in `text-fg-secondary` (no tint) — only shown when > 0. Popover lists pending decisions with a jump link.

### Usage per provider

One chip per connected subscription or CLI login:
`[ProviderIcon] [mini bar] 42% 2h 48m`

- The chip shows only the tightest window: percentage used (or remaining, per the `usageDisplay`
  preference) and time until reset. The other windows are in the popover.
- Chips have no background tint. At ≥ 80% the percentage turns `font-medium text-fg`; at ≥ 95% it
  turns `text-danger`. The mini bar carries the colour.
- A login that reports no limits shows "?" and no bar. Numbers that are too old keep their value,
  dimmed, and the popover says "As of <time>".
- `statusBarDetail = compact` drops the reset time.
- When space runs out: drop bars, then labels, then collapse providers into `+N` (the most
  constrained provider collapses last).
- **Popover**: provider name and plan; each window as a full-width `Meter` with reset time, sorted
  tightest first; "Refresh" and "Manage providers" actions.

## Right — environment

In sight, in order: the branch of the open project, the day (`$14.62`), one glyph for the machine
(**System**) and the emergency stop. System takes an amber dot when something in it needs a look: a
device that cannot connect, a job that fails, a host that stopped. Its popover has one row for each
of the others below, and each row opens its own details.

| Item          | Shows                                                                  | Popover                                                                                                                         |
| ------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Today         | `$14.62`; the tokens (`1.8M tok`) while nothing was billed             | tokens in/out/cached, billed cost, the price of subscription work at API prices on its own line, top 3 models, link to Reports  |
| Branch        | current worktree branch (mono, truncated) + CI glyph                   | ahead/behind, last commit, checks                                                                                               |
| Terminals     | count                                                                  | list of sessions with cwd                                                                                                       |
| Ports         | count                                                                  | port → label, "Open"; a port of a host is `mac-mini:3000` and opens through a forward                                           |
| Memory        | `1.2 GB`, or `?` when the last measurement is old                      | parts of Koda with processes, processor and memory, then the largest processes                                                  |
| Hosts         | `2 hosts`                                                              | each host with its state, its processor and memory or when it was last seen, its runs and its own automations; link to Settings |
| Remote access | antenna + `1 device`, only while it is on; amber when it does not work | the paired devices with their last visit; link to Settings                                                                      |
| Sync          | glyph: synced / syncing (spins) / offline                              | jobs by kind with last success and failures, "Sync now"                                                                         |

## Behaviour

- Numbers that change tween (`AnimatedNumber`).
- Every number comes from the Core (L22). One that is not known is `?` or `—`, never zero. What does
  not exist on this computer is left out.
- While the Core restarts the bar keeps its last numbers, dimmed.
- Hover on an item: `bg-hover`, text becomes `fg`.
- One number per item. Its other numbers, and what a number leaves out or guesses, are in the
  popover: the first as rows, the second behind the mark of the title (`InfoTip`).
- Items hide as the window narrows; "Today", usage and "Needs you" hide last. The navigation never
  hides and keeps its place in the middle.

## Acceptance

- At 960px wide nothing overlaps or wraps.
- Warning/critical thresholds are visible in the bar and in the popover.
