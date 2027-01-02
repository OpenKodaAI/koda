# 04 — Chat

The main surface. One page serves three conversation kinds: a direct chat with an agent, a channel
with several agents, and a coding session. Owner: `features/chat`.

## Layout

- **Header (48px)**: avatar (agent, or stacked avatars for a channel), title, tag (role / topic),
  then a quiet status line when the agent is busy ("Reading src/checkout/validators.ts"). Right:
  members (channel), background jobs (from the first one on), search in conversation, `⋯`. After the
  title a shield says how well the runtime is guarded and opens what is covered; it has words only
  when the protection is minimal or absent.
  - `⋯` holds: pin or unpin, copy link, export, finish or reopen (a session or a fork), clear, delete. Export and
    delete are not offered on a phone. A finished session has a "Finished" mark beside its title.
  - Background jobs: a list with the command, its state and time, "Output" and "Stop".
  - A session header has one chip with the worktree branch and `+36 −3`, which opens the changes. A
    narrow header keeps only the numbers, and a channel drops its topic.
  - On a phone the header is the bar of the window: the name with one quiet line under it (what the agent
    does, the number of members, or the branch and its numbers). The members are in the side panel.
- **Transcript**: centred column, max width 760px, 24px side padding. Newest at the bottom; opens
  scrolled to the end. A "Jump to latest" pill appears when scrolled up and new content arrives.
- **Composer**: docked at the bottom of the column, floating above the transcript with a soft fade
  mask behind it.
- **Right panel**: **Made here** first, in every kind of conversation: miniatures of the files that the
  agents made in it, newest first, two per row and four until "View all"; a press opens the viewer, and
  in a channel each one shows who made it. Nothing is there until something was made. Then
  the agent's Home (see 05) for a dm; members + shared files for a channel (add an
  agent, "Make lead", "Remove from channel"; an archived member keeps its row and says so); changed
  files under the branch and its base, shared files (once anything is shared) and a folded "Context" summary for a session.
  **Shared files** rows are minimal: a 36px tile (the real image for images, the format mark for
  other files, a link glyph for links), the middle-truncated name, then `size · time`. Images open
  the lightbox, documents (sheets, docs, PDFs, slides, code, Markdown) open the artifact viewer,
  anything else scrolls to its message. Newly sent attachments appear at once.

## Messages

**On a phone** there is no gutter: the blocks start under the mascot and have the whole width. A finger
cannot hover, so the buttons of a message are a line under it: always under the last answer, and under
another message after a tap on it.

Three text levels per message: **author** (`text-sm font-medium text-fg`), **meta** (`text-xs
text-fg-muted`: role · time), **body** (`text-base`). One accent per row; no boxes around text.

- **Your messages**: right-aligned bubble, `bg-control`, `rounded-bubble`, no shadow, max 80% width.
  Attachments sit **above** the text: images as real thumbnails (one image large, up to 320px
  tall; 2–4 as a grid of square tiles, 3 in a row of three; more than four end in a `+N` tile),
  then files as compact chips. Images open the lightbox; document chips open the artifact viewer.
- **Format marks** (`FileMark`): a tile tinted by kind with the product logo for Office and
  Workspace files (Excel, Word, PowerPoint, Google Sheets/Docs/Slides) or a glyph in the kind's hue
  (PDF red, sheets green, docs blue, slides orange, code indigo, archives amber, media violet), so
  xlsx, docx and pdf never look alike. Used by chips, shared-file rows and the `file` block.
- **Agent names and avatars** (message headers, the typing row, members popover and panel) open
  that agent's direct chat (`/chat/dm-<id>`, found from the conversation list; an agent without
  one opens `/agents/<id>`). The name is the link ("Open chat with Nova", underline on hover); the
  avatar repeats it for the pointer only (lifts 2px on hover, out of the tab order). Inside the
  agent's own chat they are plain text. Worker cards link to the worker's own
  conversation, which opens read-only with "Back to #channel".
- **Mentions**: `@Name` of any agent in sent and agent text (not in code) renders as an inline
  agent token (`components/mention/AgentMentionToken.tsx`): the agent's static 18px mascot, then
  its name (no `@`) in `text-info`, medium weight; hover shows "Open chat with Nova", click opens the
  agent's chat (or its page). Reply quotes, "Replying to" and queued messages use the same token
  (read-only). In the composer a recognised `@Name` (picked from the menu or typed; casing follows
  the agent) shows the same way through a mirror behind the transparent textarea: the mascot covers
  the `@` and the name is coloured without changing weight, so caret, selection and wrapping stay
  put; Backspace right after (Delete right before) removes the whole mention; screen readers read
  the plain text.
- **Other things that `@` names** (L19 §5.1.2): an integration with the logo and the name of the
  service, an MCP server with the logo of MCP, a task by its key (`KODA-12`, its title in the
  tooltip) and a source of the agent's knowledge. They look and behave as a mention of an agent,
  everywhere the chat draws one, and open their page. An agent comes before anything else that has
  the same name, as the Core reads it. The name of an integration is drawn with its logo also while
  nobody connected it (`lib/references.ts`). A source is written by its identifier, because its
  title is not the person's (R385): the composer shows the identifier, a sent message the title.
- **A message to a channel** that names nobody is read by every member, and those whose role it
  concerns answer one after another (L19 §5.1.1, ADR 0205). While they read, a line with their
  avatars says "The team is reading…". Under the answer being written stands who comes after it,
  "Up next: Echo and Juno". The message itself stays where it was written: it is not listed as
  queued while somebody answers it.
- **Agent messages**: left-aligned, open text in every conversation kind (no channel bubbles).
  Mascot avatar (`lg`, 48px) in a 56px gutter, then name + "Role · time", then the blocks.
  Consecutive messages from the same author within 5 minutes collapse the header; their time shows
  in the gutter on hover. Hover tints the row with `bg-hover/40`.
- **Mood**: the avatar of a group's last message reflects its state (`lib/message-mood.ts`):
  `speaking` while streaming, `working` with a running work row, `waiting` on an unanswered
  decision/form, `error` after an error block, else `idle`. Status dot and animation only for live
  moods.
- **Day separators**: centred `text-xs text-fg-muted` ("Today", "Yesterday 11:12 PM").
- **Versions**: under an answer that was retried, `‹ 1 of 2 ›` shows the earlier ones, to read only.
- **Details of a call**: an open tool row has "Details": state, decision, time, input and the whole
  output, in pages.
- **Hover actions** (floating toolbar at the message's top right, `xs` buttons): Reply, React, Copy,
  Retry (agent messages), `⋯`.
- **Reactions**: quiet `bg-hover` pills under the message; yours are `bg-selected` with a hairline
  ring. Click toggles with a spring pop.
- **Replies**: a quoted one-line reference above the message, click scrolls to the original and
  flashes it.
- **Thinking**: an agent shows **once**. The Core writes the message of a run, empty, when the run
  starts, so that message carries the face (mood `thinking`), the name and a shimmer "Thinking…"
  until there is a word or a step (an sr-only status announces it). The same line stands under the
  last words while the next step of the model is open. Only while a run has no message yet does a row
  with the same place and looks stand for it; the message takes over without a jump. Nothing else in
  the message repeats the face: the rows of the work have the icon of their step.
- **Streaming**: text appears progressively with a caret; the avatar is in `speaking` mood.
- **History**: the top of the transcript shows a mascot loader ("Loading earlier messages") when it
  scrolls into view, then "This is the start of your conversation with Rune". The first load uses
  a skeleton with a mascot loader, never a spinner.

## Work rows (between replies)

Reasoning and tool calls collapse into one quiet `text-xs` line: `Worked for 38s`, the icon of each kind
of tool with its count, the changed lines `+58 −11` and `1 failed` in red. A screen reader hears the
number of steps.

- Running: the icon of the step, shimmer `Working for 6s` and the current step on the same line.
- Expanded: tool-call rows (24px), each `icon  Verb  target-in-mono        +6 −2`. Running rows
  shimmer; failed rows are red with the error on expand; rows with output expand
  to a mono inset. Reasoning uses the Lightbulb icon.
- Collapse/expand animates height (200/180ms).

**How much of it shows** is the person's choice: "Agent activity" in Appearance, and in the `⋯` menu
of every conversation, also on a phone. It is a device setting (`activityDetail`, L26 §5.1), it counts
for every conversation, and it changes what is on the screen at once. The words of an agent, its
requests and its results are the same at every level.

| Level                | Work                                                                                                                                                                             | Plan, worker, diff, session of the screen                                                                   | Sources |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------- |
| **Compact**          | All the work of a message is one line, where the agent worked last: the time together, the changed lines and what failed. While it runs, the verb of the step without its target | One line each (the step at hand, the worker's state, the path), and a press opens the card (`ActivityFold`) | Folded  |
| **Normal** (default) | One line for each stretch of work between two replies                                                                                                                            | Cards                                                                                                       | Folded  |
| **Verbose**          | Every step in its own row, with the reasoning as text and the output open                                                                                                        | Cards                                                                                                       | Open    |

A session of the screen stays a card while it lives, because its Stop must be in reach. A press opens
or folds one line at any level; another level drops what was opened by hand.

## Rich blocks

Every `MessageBlock` type in `domain/chat.ts` has a renderer. All cards share one frame
(`BlockCard`): `rounded-xl border border-line bg-surface`, no shadow; tone (warning / danger /
success) only changes the border colour. One header pattern (`BlockCardHeader`): icon + title +
quiet meta, no divider (`bar` variant with a divider only for code and diff). No nested boxes:
inner sections are rows or hairline-separated lists, never bordered cards inside cards.

Shared vocabulary for cards and lists: `BlockVisual` (`icon` from a fixed `BlockIcon` set, `brand`
logo, `agent` mascot or `person` avatar) and `BlockAction` (`{ label, href? }`; internal hrefs route,
external open in a new window; without an href there is no button).

| Block          | Looks like                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`         | Markdown: headings, lists, links (info color), inline code chip, blockquote, tables, task lists. 14/22.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `code`         | Bar header: language + filename + Copy (turns into ✓ "Copied" for 1.5s). Body: `bg-inset`, mono 12.5px, Shiki, line numbers when > 6 lines, collapses beyond 24 lines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `diff`         | Bar header (path, status as quiet text, `+a −b`), unified hunks with add/del backgrounds and word-level highlights, "Open in changes".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `images`       | Media gallery (`MediaItem`). 1 = large; 2 = two columns; 3 = mosaic with the first featured; 4+ = 2×2 ending in `+N`. The still of a video is marked with the length of the video: the chat has the picture, not the video (R5581). Click opens the lightbox.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `audio`        | Play/pause, waveform bars that fill as it plays, time, speed (1× / 1.5× / 2×), expandable transcript.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `link`         | Open Graph preview. `large` (default): image (1.91:1) on top, favicon · site · author · date, title, 2-line description. `compact`: text left, 64px thumbnail right. The still of a video shows its length, and the link opens the page that plays it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `links`        | Several links as one stack: header "Links · N links", rows with favicon tile, title, meta and a small thumbnail; folds after 3 with "Show N more".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `cards`        | `grid` (2 or 3 columns) or `carousel` (snap scroll with prev/next). Each card: cover image or visual, title, description, meta, action.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `list`         | Rows with visual, title, secondary line, meta and action; rows with `checked` are a checklist with "n of m done", as it stood when the agent wrote it: the marks take no clicks (R5581). Folds after `limit` (5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `stats`        | KPI row: label, big value, delta (arrow + colour, `good` flips the meaning), filled sparkline; columns split by hairlines, as many as fit; a value is never cut.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `file`         | Icon tile by type, name (middle-truncated), size. With `blobId`, "Open" shows it like an attachment: text as text, and "Download". Without its bytes (an older block, or a file over 10 MB) it is only named.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `table`        | Compact table with sticky header, zebra off, horizontal scroll, caption.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `chart`        | `line`, `bar`, `area` or `donut`; `stacked` for bar/area. Stacked charts and donuts get a side legend (under the chart where both do not fit) with totals and shares (brand logos when a series has `brand`); the donut shows the total in its centre. Values format as number, percent, currency or tokens.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `decision`     | **Decision box.** Raised with a soft shadow and no border while pending; pinned above the composer it shows its title once, in the card's own line. Title, description, details as a hairline-separated definition list, options as buttons (recommended primary, destructive in danger tone); number keys `1…n` choose. Answered: "✓ You chose **Approve**" with Undo for 5s.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `form`         | Title, description, fields (text, textarea, select, radio cards, checkboxes, number, date, toggle) with validation on submit, submit button without a footer divider. After submit: read-only summary with "Edit".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `task`         | Task card: status glyph, title then key, assignee avatar, priority; click opens the task.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pull-request` | Flat PR card: state shown by the icon colour + quiet text, title `#number`, branches, `+a −b`, checks line, reviewers; actions right ("Review", "Merge when ready").                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ci`           | Flat pipeline card: status, workflow, branch, duration, job strip; the failing job is a plain row with "View log" and "Ask Bolt to fix" (agent icon).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `issue`        | Issue card: source glyph, title then number, labels.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `artifact`     | Artifact card: kind icon (FileText, LayoutTemplate, FileCode2, Image, Sheet, Presentation), title, summary, "Open" (opens in the right panel).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `agents`       | Agents that an agent made for the person: avatar, name and role, one row each; a row opens the page of the agent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `channel`      | A channel that an agent made or invited others to: name, how many agents, their avatars; click opens it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `sources`      | One folded line: stacked favicons + "N sources ⌄", expanding to a numbered list.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `memory`       | A quiet violet line with the Brain icon: "Saved to memory — Launch is Friday at 10:00" with "Undo".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `error`        | Danger-bordered card: title, detail. "Retry" is there on the last answer while nothing works, and runs that answer again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `worker`       | Sub-agent card: model logo tile, worker name (opens its conversation ↗), state (shimmer "Working", "Update", ✓ Done, ✕ Failed, Stopped, Cancelled), time (not on a phone), summary, and a `⋯` menu with what the state allows: Stop, Continue (with a note), Reassign, Cancel. Failed workers get a danger border.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `plan`         | Checklist with pending / active (a turning ring) / done steps and a progress bar.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `computer`     | A session of the browser or of this computer (L23 §9): agent, state, and why it paused or ended. **Watch** opens the live pictures with the time of the last one and the last action in words; it never opens by itself and closes when it is out of sight. **Stop** is there while the session lives and does not ask. **Resume** when it is paused. A take-over shows what the agent wants, the address, "Open the page" and "I'm done". In the page every key goes to the page; Shift+Escape gives the keyboard back. On a host (L23 §5.11) the title names it, there is no Watch, and a take-over says that the address is the word of that host and when it is away.                                                                                                                                                  |
| `service`      | **Card of a service** (L08 §9.4, ADR 0206). Header: the logo and name of the integration, what was found or done in one line ("Found 3 messages"), and the account when there are several. Each item is drawn as the thing it is: message, event, file, page, issue, pull request, build, problem, deployment, payment, contact, product, design, video or rows. Several items are rows with their actions in a menu, one item is larger and has its buttons: the first action, Open, a suggestion, and the rest in a menu. Shows 4 items, then "Show N more". Answering and commenting happen in the card, deleting and cancelling ask first, and a done line says what you did and when. A suggestion is written into the composer and not sent. Without the right to write, only opening and copying the link are left. |

The sample data has all of them: `dm-rune` is the showcase conversation containing every
block type; `launch` is a calm channel; `dm-nova` has pending decisions; `s-eu-promo` is a
coordinator session with workers and work rows.

## Pending requests

An expired or cancelled MCP question leaves the pinned row. Retain a single
read-only line with the question title and its status in the transcript.
Do not show a submitted choice, a filled form or a control that could retry it.

**What is above the composer floats.** The request that waits, the banner of a run and the messages
in the queue lie over the end of the transcript, like a toast. They take no room in it: the
transcript keeps its height, and nothing in it moves when one comes, opens or goes. Their height is
known to the transcript, so a person who scrolls to the end still sees the last words above them,
and "Jump to latest" stands above them too.

Unanswered `decision` and `form` blocks also appear as **one row over the composer**, 48px high: the
request's title, "Nova needs a decision", "1/2" with previous/next, "Show in conversation" and a
primary "Answer" (or "Fill in N fields") button. "Answer" opens the request in place, up to 40% of
the window high, and "Hide" folds it back. A sign-in that is filled in and the start of a session of the screen show their
details in that place too, because they say which host and which site get it (L23 §5.11). Answering
there answers the block in the transcript. Up-arrow in an empty composer
focuses the row, and number keys `1…n` choose a decision's option without opening it.

**On a phone a request is asked once** (ADR 0204). "Answer" leads to the request in the transcript, and
the row is gone while its answers, or the answer that can still be taken back, are in sight. The
card is led to whole when it fits, so that the question shows with its answers. The row says "Needs
you", because the header has the name already. When the transcript does not have the request, the
row opens it in place as on the desktop.

**The card of a request** has an amber mark beside its question, its facts on an inset ground, and
then the answers (`AnswerBar`). On a phone two answers share a line, 44px high, with the recommended
one under the right thumb; of more than two, the recommended one has a line of its own. The answers
to an approval that last ("Allow for this session", "Always allow") are behind "More options", with
the sentence that says which rule they save. Nothing of what is approved is left out or cut. The same
bar answers in the inbox and where a phone confirms with its own lock (L24 §5.9).

## Composer

A `rounded-2xl bg-surface border` box, min 2 rows (1 on a phone), grows to 10. Every toolbar control is `md`
(32px), including Send.

- Placeholder: "Message Nova…" / "Message #launch, or @ an agent" / "Ask anything, @ to
  mention files, / for commands".
- **Attachments**: `+` menu (Upload file, Add image, Add link, From knowledge), drag and drop, and
  paste. Pasting one or more images (screenshots, copied images) attaches them; when the clipboard
  also holds plain text (a spreadsheet selection) the text is pasted instead. Attachments show in
  a row at the **top** of the composer box: images as 64px rounded thumbnails (object URLs; click
  opens the lightbox, a round `×` appears on hover or focus), then files as chips (format mark,
  middle-truncated name, size, `×`). Object URLs are revoked when an attachment is removed or the
  composer unmounts unsent; sent ones belong to their message.
- **`@` menu**: rows are `AgentAvatar sm`, name and the translated role. Agents in the conversation
  first (in channels `@everyone` before them; in a dm the agent you talk to is left out), then
  "Bring into this chat" with every other agent. Then come the connected integrations (logo, name,
  and the connected accounts, or "Nova has no access yet"), the MCP servers that are on, the tasks
  that changed last and the indexed sources of the agent; in sessions, files after. Each group shows
  4 rows, and 8 once something is typed. A name can hold spaces (`@Google Calendar`), and accents
  need not be typed. Typing filters, ↑↓ move,
  Enter or Tab choose, Esc dismisses, click chooses. Mentioning an agent from outside the
  conversation brings it in: a quiet system line "Nova was brought into this chat" follows your
  message, it joins the members and it answers. **`/` menu**: commands (`/plan`, `/clear`,
  `/compact`, `/fork`, `/review`, `/remember`…). Both are filterable lists above the composer.
- **Bottom row, left**: `+`, permission mode menu (Ask first · Auto-edit · Full access · Plan only;
  the default shows only its icon, other modes show their name, full access is amber). A chat in which
  nobody chose a mode shows the one of its agent. When something lowers the mode, the button has a
  warning sign in place of the arrow, and the menu begins with one line that says which mode holds now
  and why, and with the way to change that: "Use Full access in this chat" when the agent itself has a
  lower mode, "Open Settings" when it is the sandbox, a change outside Koda or the vault, and "Review
  full access" when a CLI has limits that nobody accepted (R5846).
- **Bottom row, right**: model picker — the shared `ModelSelect` (ghost, opens upward): the trigger
  shows the `ModelIcon`, the whole model name and the level of effort (what runs the model is in the list, not on the button), and at the last level of the model its drawing goes on
  behind them, also while the picker is closed (R5785); the popover has
  search, models grouped by provider (logo heading; each row: icon, name, tier, context window,
  price, check on the current one) and, under the list, the `EffortSlider` with the levels
  of the chosen model, or "No reasoning control" for one without. `ultra`, which Codex has above `max`,
  has its own drawing and a line that helpers work too and use more of the plan (R5866). Context control (ring + "58%" button with a hover state; tooltip "58% of
  context used · 580K of 1M tokens — click for details"; click opens the full breakdown, see
  below; a dashed ring when nobody reports the share), voice button (click →
  recording state with live waveform and timer, click again to stop; without a way to transcribe
  the click opens a small window at the button, with "Use on this computer" and the size of the
  download as the main action, "Use a provider" and the progress, and the recording starts when the
  model arrived, L14 §5.5), Send (primary circular
  button; becomes **Stop** square while the agent is working).
- Enter sends, Shift+Enter newline (or per the `sendWith` preference). While the agent works,
  Enter queues the message: the next queued message shows as one line over the composer with
  remove, and "+2" opens the others.
- A sent message is in the chat at once, then the agent thinks and its answer arrives piece by piece
  (L06). In the browser preview the answer comes from the sample data.

## Context usage

What fills the lead agent's context window in this conversation. The side-panel summary (dm and
session panels) starts with the model icon, name and the `EffortPill`; the composer
popover ends with the same line. Data: `services.chat.contextUsage(id)`
→ `ContextUsage` (`domain/context.ts`: `limitTokens`, `autoCompactAt` `'auto' | 'off' | 0–1`,
`bufferTokens`, `categories[{ id, tokens, count?, items?[{ name, tokens, brand? }] }]`, `deferred?`).
Categories: messages, files and attachments, tool definitions, integration tools, integration
instructions, skills, knowledge, memory, sub-agents, system prompt. The chat keeps it live (new
messages add tokens, the model picker sets the limit, compaction and clear shrink messages).
Pure helpers live in `features/chat/lib/context-usage.ts` (largest-remainder percentages that sum to
100.0, bar widths with a minimum visible share, thresholds, `formatTokenCount` → `224.2K`).

`ContextUsagePanel` (exported from `@/features/chat`, read-only unless callbacks are passed):

- **Header**: "Context", then the share used (`text-xl`, `tabular`) + "used", and `used / limit` in
  mono on the right.
- **Bar**: one 8px rounded bar, a solid segment per category (largest first, 2px gaps, colours from
  the chart series), free space as the empty track, the auto-compact reserve hatched at the end.
  Hovering a segment shows "name · tokens · share" and highlights its row; hovering a row dims the
  other segments. The bar is `role="img"` with the full breakdown as its name; the list is the data.
- **Notice** (one line, only state that changes colour together with the header figure): ≥ 80%
  amber "30K left before older messages are summarised", ≥ 95% red "Almost full…", or "will be
  summarised before the next reply" once past the compaction point.
- **Breakdown**: rows of dot, name, tokens, share in three aligned columns (mono, tabular). Rows
  with parts expand to the five heaviest (brand logos for integrations) + "N more · tokens". Then,
  after a gap, muted rows for the auto-compact reserve and free space; then "Loaded on demand, not
  counted" definitions with "—" as share.
- **Controls** (after a hairline): an "Auto-compact" switch; while on, "Compact at" (Auto · 955K,
  50%, 75%, 90%; turning the switch back on restores the last threshold), then a one-line hint;
  quiet "Compact now" (keeps ~8% of message tokens as a summary, toast with tokens freed) and
  "Clear conversation" (confirm dialog).
- Composer: the control opens it in a 368px popover above the composer, as tall as the window
  allows, scrolling inside when taller. Session right panel: `variant="summary"` (four categories +
  "Show more", no on-demand rows, no controls).
- **Unknown share**: a dashed ring and who manages the context ("Managed by Claude Code"); the popover
  also says "Context usage unavailable". The side panel names the source of a number only when it is an
  estimate.
- Every conversation has usage: one without a snapshot starts from a baseline (system prompt and
  the default reserve) and grows with its messages.

Sample data: `dm-nova` comfortable (58%, auto), `s-eu-promo` near its 90% compaction point (87%),
`s-checks` almost full with auto-compact off (96%); other conversations derive from the lead's usage.

## Attachments data

`Message.attachments: MessageAttachment[]` (`domain/chat.ts`): `name`, `sizeBytes`, `mime`, and for
images `url` (object URL when pasted or picked, data URI in the sample data) with optional `width`/`height`.
System messages may carry `notice: { kind: 'agent-joined', agentId }`, rendered translated. Sample data:
`#launch` has a message with two screenshots, an xlsx and a PDF (and Rune's reply mentioning
@juno); `dm-nova` has an inbox screenshot and a docx. Pure helpers: `lib/attachments.ts`
(`splitAttachments`, `imageGrid`, `filesToAttachments`, `revokeAttachmentUrls`, `pastedFiles`),
`lib/mentions.ts` (`mentionedAgents`, `linkMentions`, `mentionRanges`, `splitMentions`,
`deleteMention`, `canonicalMentions`), `lib/references.ts` (`chatReferences`), `lib/agent-links.ts` (`agentHref`).

## Empty conversation

Centred: agent mascot (`2xl`, idle), "Start a conversation with Nova", the agent's description, and
three suggestion chips that fill the composer and fit any agent.

## Acceptance

- `dm-rune` renders all block types correctly in both themes.
- Decision and form blocks are fully interactive and keyboard accessible.
- The transcript stays pinned to the bottom while streaming unless the user scrolls up.
