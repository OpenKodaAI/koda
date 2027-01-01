# 06 — Tasks

What the team is working on. Owner: `features/tasks`.

Tasks follow the team's **workflow**: an ordered list of states, a label catalogue and automation
rules (edited at `/tasks/workflow`, see that page's spec). Every state belongs to a **kind** —
`backlog`, `needs-you`, `planned`, `in-progress`, `in-review`, `done`, `cancelled` — and the glyph
fills as work advances (dashed ring → ring → half → three quarters → solid check / cross), drawn in
the state's colour (`StateGlyph`). A task carries both `stateId` and `status` (the state's kind), kept
in step by the Core, so the rest of the app can reason about kinds without knowing the team's names. Built-in states are translated (`tasks:status.<id>`); custom ones ("Staging", "Duplicate")
show the name the team gave them.

Tasks, counts, history and the workflow come from the Core (`tasks.*`, `workflow.get`, L17). The
window keeps only what belongs to it: view, filters, search text, collapsed columns, the open
drawer and drafts. A change shows at once and goes back, with the reason, when the Core refuses it.

## Page (`/tasks`)

- Header: title, open count, search, **Filter**, view switch (**Board** · **List**), "New task".
- **Filter** is the one menu for which tasks are on the page and how: Status, Assignee, Priority, Label
  and Source (each a list to tick), "Group by" (Status / Assignee / Priority) in the list, "Show
  closed" and the way to the **Workflow**. The button says how many filters are on. The Status filter
  lists the workflow's states with glyphs (a state picked there shows its tasks even when closed); the
  Label filter lists the catalogue as "group / name" with coloured dots, plus labels on imported tasks
  the catalogue does not know. Active filters show as removable chips under the header; "Clear".

### Board

One column per state, in workflow order. **Needs you** only shows when it has cards; states of the
`cancelled` kind only with "Show closed". The backlog and any empty custom state start as a slim
40px strip (glyph, vertical name, count) that still takes drops and expands on click; any full
column can be collapsed from its header. A closed state that is not shown is not read either: its
column says how many tasks it has and offers "Show closed". A column reads 100 cards at a time and
the next ones as its end comes near, so its count comes from `tasks.counts`, not from the cards.
Column header: state glyph, name, count, collapse and `+`
(new task in that state); body scrolls on its own; 280px wide; the board scrolls horizontally. Where
columns are out of sight, that edge fades and has an arrow that moves the board along.

Card (`bg-control`, `rounded-2xl`): key (mono, muted) + priority icon on the top row;
title (2 lines max); up to two labels (dot in the label's colour + name) then `+N`; footer with
assignee avatar (`sm`, live mood), subtask progress `2/5`, the pull request glyph and the due date
(red once its day is over). The PR glyph is the stage's Git mark in its colour (draft grey, open / review
requested / approved green, changes requested amber, merged violet, closed red) with a small red dot
when checks fail. Needs-you cards show the waiting reason in a neutral `bg-inset` well.

Drag and drop between columns and within a column: the card lifts (shadow + 2° tilt), a placeholder
shows the drop slot, columns highlight when hovered. A drop sets the task's state (and its kind).
Only a release drops the card: Esc, a gesture that the system takes away and a window that loses focus
put it back.
Keyboard alternative: Alt + arrows, or card menu → "Move to ▸" with the states grouped by kind (a
quiet heading on kinds with more than one state).

### List

A phone has the list only, and no columns: the state, the whole title in up to two lines, under it the
priority, the key and the age, and the agent on the right (ADR 0204).

Grouped table: state glyph, key, title (+ PR glyph), labels, assignee, priority, updated. Grouping
by status groups by state, in workflow order. Group headers collapse. Rows are 36px; click opens
detail.

## Detail (`/tasks/:taskId`, drawer over the page)

520px drawer from the right; the board stays visible behind.

- Header: key, source glyph (Koda / GitHub / Linear…), copy link, `⋯`, close. An imported task also
  has a chip with the state of its sync (up to date, waiting, held, conflict, disconnected).
- **Sync** (imported tasks): the upstream key as a link, then "Unlink". A conflict shows both sides
  with "Push mine" and "Keep theirs". Each held change shows its field, why it waits, what the run
  had read (its taint sources) and the text **as it will be sent**, with "Send", "Edit and send"
  and "Discard"; "Send all" when there are several.
- Title (inline editable, `text-lg`), then the properties, each as its
  value (the frame of the control shows on hover, focus and while it is open): Status (state picker), Assignee (agent
  combobox with avatars), Priority, Labels (label picker), Due date.
- **Waiting on you** card, raised like a request in the chat (R5771), with the reason and an action when the task needs you.
- **Run**: "Start" when an agent is assigned and idle, "Stop" while it works. When no agent could be
  chosen it says so and offers "Ask the lead again" (with a lead) or to assign one.
- Description (markdown, `@` mentions). The pencil next to the heading edits it in place; ⌘↵
  saves, Esc cancels.
- Subtasks: checklist with progress bar, add inline.
- **Development** (see below).
- Links: conversation / issue / URL chips, with add and remove. A web address opens in the browser. A pull request link is left out when the Development
  section already shows the pull request.
- Activity: timeline of events (avatar or user initials, text, time), older pages on request, and a
  comment box at the bottom ("Comment or tell the agent what to do…"). On a closed task the box
  offers "Reopen and start". A comment that could not be sent stays in the box.

Title and description are saved with the version the user was looking at. When someone changed them
meanwhile, the typed text stays, the user is told, and only a second save replaces the other text.

### Pickers

- **State picker**: a searchable menu — state glyph, name, a check on the current one, number hints
  (1–9 pick a state while the search is empty). States are grouped by kind; kinds with more than
  one state get a quiet heading ("Review", "Closed") and a hairline separates kinds.
- **Label picker**: multi-select popover with search; labels grouped by their group under quiet
  headings and shown as "group / name" with the label's colour dot; checks on the chosen ones. When
  the search matches nothing, the last row is **Create label "x"**: it adds the label to the
  workflow (normalised, next palette colour) and to the task.
- Both are used in the drawer and the new-task dialog. Outside pickers, grouped labels show only
  their name.

### Development

Where the implementation stands, from `task.development`:

- **Pull request**: GitHub mark, `#number title`, then stage (coloured Git glyph + label) · checks
  (passing / failing / running) · `+additions −deletions`. The row opens the pull request.
- **Branch**: branch icon, mono name, repo · commits, copy button.
- **Agent run**: agent avatar with the run's mood (working, waiting, finished = success, failed =
  error, stopped = idle), one line (what the agent wrote when it finished, else a text for the state), agent · state · relative time. Opens the conversation.
- **Automation hint**: one slim line with what the workflow will do next, e.g. "⚡ When the pull
  request is merged → ◐ Staging", from the next relevant trigger whose rule would move the task,
  and a quiet "Edit workflow" link.
- **Suggested links**: a branch or pull request that names the task's key without being linked, with
  "Accept" and "Dismiss".
- Empty: "No branch or pull request yet." with **Create branch**, which makes the branch in the
  task's repository; with several repositories it asks for one.

### Activity

Moves are stored as `::status:<stateId>` and rendered with the state's glyph and name; older codes
that carry a kind resolve to the first state of that kind. A move made by a workflow rule (`via`)
shows a small automation mark instead of an avatar and reads "Moved to ◐ In review · pull request
opened". The newest automatic move can be undone for ten minutes, from its entry or from the toast.
Changes made by Koda itself or by someone in the tracker name their author. Comments render agent
mentions.

### Mentions

Typing `@` in the comment box, the description editor or the new-task description opens a small
menu of agents (avatar, name, role), filtered as you type; ↑/↓ move, Enter or Tab pick, Esc closes
the menu (without closing the drawer). Picking inserts `@Name`. Mentions render as quiet
highlighted links that open the agent's direct conversation, which is made when there is none. Sending a
comment that mentions agents shows a toast ("Nova was notified").

## New task dialog

**Write**: the title is a large field and the description a plain text under it (with mentions). Below
them the properties stand in one line, each as its value: status (state picker; starts in the column
whose `+` opened it, closed states fall back to Planned), assignee (with "Let <lead> decide", shown
with the lead's avatar and only when the team has a lead), priority and labels (label picker). "Create"
and "Create and start", which needs an agent. A refused task keeps the form as it was.

**Import** (a button of the same dialog): a source (GitHub, GitLab, Linear, Jira), then its repository or account and a search or
an issue number. A forge has no search, so typing filters the open issues that are listed and a
number is read directly. An issue that is already a task offers "Open" instead of a second import.

## States

Empty board: idle mascot, "No tasks yet", "Create a task" / "Ask <lead> to plan your week" (with a
lead). A Core that does not answer: the reason and "Retry".
Filter with no results: "No tasks match" + Clear filters.

## Acceptance

- Drag and drop works with pointer; moving updates counts and animates neighbours (layout animation).
- The drawer opens/closes with a slide and returns focus to the card.
- Moving a task into a custom state sets both its state and kind; automatic moves are logged with
  the event that caused them and can be undone from the toast.
