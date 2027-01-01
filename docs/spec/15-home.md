# 15 — Home

The screen the app opens on: the day at a glance, everything above the fold. Owner: `features/home`.

## Route and entry points

- `/home`. The router's index route and unknown paths redirect here (`app/router.tsx`); deep links
  (`/#/tasks/…`, `/#/chat/…`) open where they point.
- First row of the sidebar's main navigation ("Home", `House`), the rail, and ⌘K "Go to Home".
- No right panel: the summary owns the width (the panel hides when a page mounts no
  `RightPanelContent`).

## Layout

A centred column (`PageBody maxWidth="lg"`, 1152px), **no cards**: a header line, the team side by
side, then two equal columns split by a hairline, tasks on the left and code on the right. The
picture says it before the words do: faces, a bar, glyphs. Below a 768px container the columns
stack. At 1440×900 and at 1280×720 with the sidebar open and the status bar visible, nothing
scrolls: windows up to 800px tall show fewer rows (`use-short-window.ts`) and each capped list ends
in a "+N more" link. Smaller windows scroll the page.

A section heading is the link to its page, with a chevron. There is no "Open …" next to it.

### Header

- `h1` greeting by part of the day and first name ("Good afternoon, Maya"), the date under it.
- On the right: the tightest usage window across connected providers as a ring around the
  provider's logo, with used/left (it follows the usage-display preference; the time to reset is in
  the tooltip; opens Providers), today's cost (opens Reports), and one primary action, **New task**
  (`/tasks?new=1`). On a narrow window the two facts go under the greeting.

### Agents

The team in one row (up to sixteen; eight on short windows; then "+N more"; a narrow window
has one line to swipe): the live mascot
(`AgentAvatar`, 52px, follows the live store), the name, and one line: Needs you (warning), Failed
(danger) or Done (success) when that is the state, else what the agent is doing now, else the state
(Thinking, Working, Replying, Idle, Sleeping). The tooltip has both.

Who needs you comes first, then who failed; everyone else keeps the team's order so faces do not
jump as live states change. A face opens the agent's direct chat
(`/chat/dm-<agent>`, which the chat page turns into the conversation of that agent, R4365).

### Tasks

- One bar (`TaskBalance`): what needs you, what is in review and what is in progress, each part as
  long as its number, in the colours of the team's own states. The line under it has the numbers
  and is the key to the marks of the rows.
- Rows in that order, most urgent first: state glyph (its name is read by a screen reader), title
  (medium weight when it needs you), key and the assignee's mascot. Nine rows (six on short
  windows). Each opens the task drawer (`/tasks/:id`).

### Code

- The current repository and branch (the worktree on the status bar's branch, else the first
  repository's primary worktree) with changed files and `+added −removed`; opens the changes screen.
- **Pull requests** — open and draft ones across repositories, the ones that want attention first
  (changes requested or failing checks, then awaiting review, approved, drafts): the checks as one
  glyph, title, what it waits on when that is worth saying (Draft, Changes requested, Approved) and
  the number. Four rows (three on short windows).
- **Pipelines** — the latest runs of the current repository: the result as a glyph, commit title and
  how long ago. Three rows (two on short windows).

## Data

`hooks/use-home-data.ts` reads the Core through live queries, so the page follows the change feed
without a reload:

- `tasks.counts` for every number of the Tasks heading, summed per kind of state;
- `tasks.list` with the states that need you, are in review or in progress, all its pages, so that
  "+N more" is a true number;
- `tasks.workflow` (state colours and names), `agents.list`, `profile.get`, `status.snapshot`
  (today's cost, current branch), `providers.list` (usage windows) and `code.listRepos`;
- `code.listPulls` (open and draft, first page) for each project, and `code.sourceControl` and
  `code.listPipelines` for the current worktree. What fails or has more pages shows as partial.

Summaries are pure functions in `lib/summary.ts` (unit tested).

## States

- **Loading** — skeleton of the header, the team and the two columns, `role="status"`. Only the first paint
  waits for code and usage; later changes never bring it back.
- **Empty** (fresh workspace) — tasks and code each say what will appear there in one sentence with
  one action (Create a task, Connect a code host); the team shows idle. Preview it with
  `/?live=off#/home?preview=empty`; `?preview=loading` holds the skeleton.
- **Error** — one line and "Retry", when tasks, agents, the profile or the status cannot be read.
- **Unavailable** — "Coming soon", on a Core that does not serve tasks.

## Motion

The header, the team and the two columns fade up once, staggered (`Reveal`). Numbers do not count up. Mascots
move only as their live state asks. Everything is instant under reduced motion.
