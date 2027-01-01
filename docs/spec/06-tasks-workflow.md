# 06b — Task workflow settings

How a team shapes its tasks: the states they move through, the labels they carry and the events
that move them by themselves. Owner: `features/tasks/workflow`. Data: `workflow.get`
and the workflow commands (L17 §3.3); task counts come from `tasks.counts`.

## Page (`/tasks/workflow`)

- Header: back arrow to `/tasks`, title **Workflow**. Tabs **Statuses ·
  Labels · Automations**; the open tab lives in the URL (`?tab=labels`, `?tab=automations`;
  Statuses is the default and has no parameter).
- One centred column (max 760px), like the settings pages. No right panel.
- Skeleton (headings + a card of rows) while the data loads.
- ⌘K: "Edit task workflow" (`tasks.workflow`, title `tasks:workflow.command`).

## Statuses

- One line runs from the top to the bottom, through every kind in order: **Set by agents · Backlog ·
  Unstarted · Started · In review · Completed · Cancelled**. On the line stands the kind with an info
  tip on what it means and a `+` that adds a state to it; beside it (under it on a phone), the states.
- **Set by agents** has the fixed _Needs you_ state. Agents put a task there when they are blocked on
  the user; it has no menu and no `+`, and cannot be edited, moved or removed.
- Row (44px, hairline-divided card): drag handle (in the gutter left of the card, on hover or
  focus), `StateGlyph` in the state's colour, name, description (muted, truncated), task count
  ("3 tasks", hidden at zero) and `⋯` (Edit, Move up, Move down, Delete). Double-click also edits.
- **Edit / add inline**: the row becomes a form — glyph preview, name, description, colour swatches
  (a radio group named by colour), Cancel / Save. Enter saves, Esc cancels. Empty or duplicate
  names show an inline error. Built-in states keep their translated name until renamed. Focus
  goes to the name on open and back to the row's `⋯` (or the `+`) on close.
- **Reorder** within a kind: drag the handle (the row follows the pointer, a line shows the drop
  slot; Esc cancels), arrow keys on the focused handle, or Move up / down in the menu. Moves are
  announced to screen readers. No animation besides the pointer itself.
- **Delete**: disabled for the last state of a kind (the menu says why). Otherwise a dialog names
  the state, says how many tasks are in it and always asks which state of the same kind they move
  to, also when it is empty, because a task can arrive while the dialog is open. Rules that pointed at it are switched off. A toast confirms.

## Labels

- Search (name, group, description) and **New label**.
- Labels grouped like the label menus: ungrouped first ("No group"), then each group by name.
- Row: colour dot, name, description, task count, `⋯` (Edit, Delete).
- Create / edit inline: name (saved in normal form — lowercase, dashes — with a "Saved as …"
  hint; duplicates rejected), description, group (existing groups, "No group" or "New group…"
  to type one), colour swatches. Renaming a label renames it on every task.
- Delete confirms with the number of tasks that carry the label; it is removed from them.
- Empty search: "No labels match …" with Clear search.

## Automations

- Rules save as soon as they change (a "Saved" tick shows for a moment once the Core stored it); there
  is no Save button.
- **At a glance**: every state in board order as a chain of glyph + name with thin arrows, and
  under each one the triggers that lead to it. Wraps onto more lines in narrow columns.
- **Agent updates** (Koda mascot): agent starts working · needs your answer · finishes the work ·
  run fails.
- **GitHub** (GitHub mark, "Manage in Integrations" link to `/integrations`; an info tip
  says it also applies to GitLab when connected): branch created · draft PR opened · PR opened ·
  review requested · changes requested · PR approved (ready to merge) · checks fail · PR merged ·
  PR closed without merging.
- Each row reads from left to right: the icon of the trigger, its name (an info tip says exactly when
  it happens), an arrow and a Select of states with glyphs. The first option, "Do nothing", has a
  neutral dash glyph and no arrow.

## Acceptance

- `/tasks/workflow` is not captured by `/tasks/:taskId`.
- Editing a state or label updates the board, pickers and drawer (same data).
- Deleting a state moves its tasks to the chosen state; deleting a label removes it from tasks.
- Every control is keyboard reachable; axe passes on all three tabs in both themes.
