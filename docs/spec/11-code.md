# 11 — Code

Review what agents changed and ship it. Owner: `features/code`.

All routes share a project header: the logo of the service + `owner/name`, Git profile picker, worktree
switcher (dropdown with status glyphs and branches) and one "Project options" menu (new worktree,
project settings; on a phone also the Git profile). The logo's hint names the service, the default
branch and the computer; the computer is written out only when it is not this one or cannot be
reached. A project that waits for its review shows the button "Review project". The primary action of a
page is on the page, never in this header, so the name of the project stays whole. Then the tabs: **Changes** · **Pull
requests** (count) · **Issues** (count) · **Pipelines** (CI glyph) · **Terminal**.

### A project without Git

A project can be any folder. Without a Git repository the header shows a folder icon and only the
name: no Git profile and no worktree switcher. The tabs are **Folder** · **Terminal**. The Folder page
says "This project is a folder", one sentence on why there are no changes (or which repository is around
it or in it), "Start a chat here" with a menu of the agents once the project is trusted, and a
quiet "Start a Git repository" when that is possible. Nobody has to use it. Any other address of the
project shows this page. When the folder becomes a repository, the page turns into Changes by itself.

The dialog "Add project" says "Any folder works, with or without a Git repository." The review of such a
project says what Koda can undo there and what it cannot.

### Git profile (who agents work as)

Each project works under one Git profile (see 13 — Settings → Git → Profiles): its own pick, or the
default. Agents in the project commit, push and open pull requests as it.

- **Header trigger**: quiet button, no border — service logo + profile label + chevron; when the
  project follows the default, a muted "Default" after the label (from a wide header up; narrower
  headers keep it for screen readers only and truncate the label so the project name stays whole).
  No profiles: "Add a Git profile", which opens Settings → Git.
- **Picker** (a dropdown menu, opened by click, Enter or Space; arrows move, Esc closes and returns
  focus): title "Agents in this project work as", then the profiles as radio items — usable ones
  first — each with logo, label (+ "Default" for the default), `Name <email>` and the handle; the
  current one is checked. Profiles whose service cannot push to the project's host are disabled with
  the reason in plain text ("GitLab account — this project is on GitHub"); local-only profiles fit
  every host. Then "Use the default profile · <label>" (only when the project has its own pick), a
  separator and "Manage profiles" (→ `/settings/git`).
- Choosing shows a toast "<project> now uses <label>" (or "now follows the default profile, <label>")
  with **Undo**, which puts the previous choice back.

`/code/:repoId` redirects to the primary worktree's changes.

`/code` lists the projects as cards: the logo of the service, name, owner, the last runs as small bars,
open pull requests, changed lines, and up to three worktrees with their state, each a link to its
changes. What the service did not report is left out, never a zero; only the first 12 cards ask the
service. No projects: the mascot and the way to add one.

## Changes (`/code/:repoId/changes/:worktreeId`)

Three areas: file list (left, 280px) · diff viewer (centre) · commit panel (inside the file list
column, bottom).

- **Branch row**: `feature/checkout-flow-v2 → main`, ahead/behind (`↑2 ↓0`), `+36 −3`.
- **File list**: sections "Staged changes (2)" and "Changes (3)", each collapsible with "Stage all" /
  "Unstage all". Row: file icon, name, dimmed directory, `+14 −3`, status letter (M/A/D/R/U, colored),
  and on hover stage/unstage and discard buttons. Tree/list toggle. Selected file highlights.
- **Diff viewer**: sticky file header (path with copy, status, `+/−`, previous/next change arrows,
  **Unified | Split** toggle, wrap toggle, "Open file"). Lines: gutter with old/new numbers, `+`/`−`
  marker, syntax-highlighted code (Shiki), add/del row backgrounds with stronger word-level
  highlights, hunk headers as quiet separators with "Expand" affordance. Split view shows old left,
  new right, aligned.
  - Hovering a line shows a `+` in the gutter to add a **review note**; notes render inline as a
    card (your avatar, text, "Send to agent", Delete). Existing agent comments render the same way.
- **Commit panel**: message textarea ("Commit message"; typed by hand — no generated messages), then the
  identity line "Committing as Maya Costa" over `<maya@acme.dev>` with the service logo, plus
  "· Signed" when the profile signs commits — it opens the same Git profile picker. Then one
  stateful primary button: **Stage files → Commit → Push → Create PR**, with a dropdown for
  alternatives (Commit & push, Amend, Stash); Commit stays disabled until the message has text,
  and a line under it says so. While the button offers "Create pull request", a plain
  line under it reads "Opening as @handle". Commits are authored with the profile's name. Under it,
  the last 3 commits (sha mono, message, time).
- **Right panel**: the worktree's state, name and path, its sessions and its pull request. It does not
  repeat the branch row.
- Empty: "Working tree clean" with a success mascot.
- On a narrow page the files are above the diff.

## Pull requests (`/code/:repoId/pulls`, `/pulls/:number`)

**List**: filter tabs (Open · Draft · Merged · Closed), rows with state icon, title, `#number`,
author (agent avatar or name), branch, labels, checks glyph, review state, comments count, updated.

**Detail**: header with state badge (Open green / Draft grey / Merged violet / Closed red), title,
`#412`, `source → target` branch chips, author, `+a −b`, files/commits counts. Beside the title:
"Mark ready" (a draft), "Request review" (a small form: the review agent of the project, or a login)
and a menu with "New worktree" and Close or Reopen. Tabs:
**Conversation** · **Files changed** · **Checks**.

- Conversation: description (markdown), timeline of comments and review events; review comments
  show their code context (3 lines) and thread replies with Resolve; comment box with
  Comment / Approve / Request changes split button. "Send comments to agent" puts a box beside each
  comment; until then no comment has one.
- Files changed: file tree + the same diff viewer, with inline comments.
- Checks: list of checks with status glyph, name, duration, detail; failing ones first, expandable
  to a log excerpt (mono inset, error lines red) with "Re-run" and "Fix with Rune" (agent icon; hands the fix to Rune).
- **Sidebar** (right panel content, no actions but the merge): Reviewers with state, Labels and Linked
  tasks/issues (each only when there are any), and the
  **merge box** — states: "Checks running" (pending), "1 check failing" (blocked, red), "Changes
  requested", "Ready to merge" (green, primary "Merge" with method dropdown: squash / merge /
  rebase, and "Merge when ready" toggle), "Merged".

## Issues (`/code/:repoId/issues`)

List with source glyph (GitHub / GitLab / Linear / Jira), number, title, labels (hue dots), assignee
agent, comments, age. Row click opens a drawer: body, labels, "Assign to agent" (creates a task +
worktree), "Open in browser".

## Pipelines (`/code/:repoId/pipelines`, `/pipelines/:pipelineId`)

**List**: a bar with the last runs as small bars, "2 of 3 passed" (runs that ended with a result) and "Run
workflow"; then rows with status glyph, commit message, workflow name + sha, branch, trigger, duration,
started. The height of a bar is the duration, its colour the result.

**Detail**: stages as columns left to right connected by lines; each job a pill with status glyph,
name, duration. Selecting a job shows its log below (mono, line numbers, ANSI-like coloring, error
lines highlighted, auto-scroll for running jobs). Actions beside the title: "Fix with an agent" is the one
filled button of a failed run; "Re-run failed" has "Re-run all jobs" in its menu; Cancel while it runs.
Under the facts, quiet links: "Ask Bolt to explain" (Bolt's summary appears under them) and the saved
explanation when there is one. While no agent is chosen, a saved explanation stands alone.

## Terminal (tab)

Visual only: tabs of terminal sessions, a mono viewport rendering `lines` with prompt coloring and a
blinking cursor on the active one; "New terminal", split, clear. One line says how the terminal is: its
exit code when it is known, else "Process ended". A pane says its name only beside another pane.

## Acceptance

- Unified/split toggle keeps scroll position.
- The stateful commit button walks through its stages with local state.
- Picking a Git profile in the header updates the commit panel line at once; Undo restores it.
- On a GitLab project, GitHub profiles are listed but disabled with the reason, and the reverse.
- The header does not overflow at a 1280px window with the right panel open.
- A folder without Git shows no error, no branch and no count of changes anywhere.
- PR merge box covers all five states across the pull requests of the sample data.
