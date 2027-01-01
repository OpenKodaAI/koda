# 07 — Automations

Work that runs without being asked. Owner: `features/automations`.

## Page (`/automations`)

- Header: title, count, "New automation". Tabs: **All** · **Scheduled** · **Event-driven** ·
  **Paused**.
- One list of 60px rows on the page: the agent's `md` avatar (shows its mood), name, and a
  second line "trigger · agent" ("Weekdays 9:00 AM · Nova"),
  last run status glyph + relative time, next run ("in 19h"), a sparkline of the last 14 runs
  (neutral bars, failures red), enable switch, `⋯` (Run now, Edit, Duplicate, Delete).
- Above the list: one strip of three numbers with their shapes — Active (a dot for each automation, up
  to 16), Runs this week (the bars of the last ten runs) and Success rate (a ring) — and an "Upcoming"
  strip with the next 5 runs on a timeline (3 on a phone).

## Detail (`/automations/:automationId`)

Two columns.

**Left — configuration** (editable form, with Save/Discard when dirty):

The steps hang on one line, and the mark of each is what is chosen in it: the trigger, the mascot of
the agent, the text, the place of the result.

1. **When** — trigger type segmented control (Schedule / Event / Webhook).
   - Schedule: one line that reads as a sentence, of selects: how often (Every hour, Daily, Weekdays,
     Weekly, Custom, Cron), at what time, and the timezone (every IANA zone), quieter than the rest. The
     days of the week are round buttons under it when the preset lets them be chosen. Under the line
     stand the next three times on a small timeline, which come from the Core. A sentence ("Runs on
     weekdays at 9:00 AM (São Paulo)") says it to a screen reader, and to everyone for a cron.
   - Event: the services and events that the Core lists, the account when there are several, what to
     watch, a filter, and how the event arrives with its delay. What is missing (an account, an API
     key, an address) says so with the way to add it. "Receive instantly" sets up a webhook at the
     service: Koda makes it, or shows what to paste (address, events, secret) and checks for a first
     delivery.
   - Webhook: the address and the signing secret, which exist once the automation is saved. The
     secret hides again after 30 seconds; a new one or the secret of the sender can replace it.
2. **Who** — the team in a row of mascots with their names; one is chosen.
3. **What** — instructions with tokens. Plain-text syntax: `@Nova` mentions an agent (by name),
   `@/release-notes` asks the agent to load a skill (by slug), `{{date}}` is a variable
   (parsing in `lib/prompt-tokens.ts`). Typing `@` opens a list with two groups — **Agents**
   (avatar, name, role) and **Skills** (icon, slug, title; the library skills the chosen agent has
   on plus its own) — filtered as you type; after `@/` only skills (the older `@skill:slug` form still parses and is rewritten on load). ↑/↓ move, Enter or Tab
   insert, Esc closes (the dialog stays open). Under the text three quiet buttons: **Insert
   variable** (menu), **Mention agent** and **Add skill** (insert `@` / `@/` and open the
   list). Tokens are drawn in place: a mention shows the agent's tiny mascot over the `@` and the
   name in the link colour, a skill its icon, a variable a quiet chip. The field stays a native
   textarea (caret, selection, undo, label) with the highlight drawn behind its transparent text.
4. **Where** — destination: a conversation, the Inbox, or nowhere (silent).
5. **Advanced** (one line that opens): a description, the model (the rich `ModelSelect`; first option
   **Agent's model**, which names the agent's current model), the host, max run time, what to do with
   the times that Koda missed, the check before a run and "Skip if nothing changed".

An automation without a name takes one from the first words of its instructions when it is saved.

**Right panel** (detail page): the saved **Instructions** with the same tokens in read-only form
(mascot + name, skill icon + slug), then **Runs with**: the model (override or the agent's) and
the agent's effort as an `EffortPill`; then this week's totals and recent failures.

**Right — runs**: success rate (a ring), avg duration and avg cost (an info tip says over
how many runs), then the run history with the headings of its columns: status glyph, started (relative), duration, tokens, cost, one-line summary; expanding a run shows
its output in a quiet inset and "Open conversation". A running entry shows a live timer. A value that
the Core does not know shows as unknown, and a skipped or failed run gives its reason.

Header actions: enable switch, "Run now" (starts a run on the Core), `⋯`. A pause that Koda made says
why. Text that an agent wrote has to be read and confirmed before the automation can be on.

The first enabled schedule offers once to launch Koda at login (L26 §5.7).

## New automation

A dialog with templates first (Morning digest, Triage new issues, Weekly report, Watch CI, Dependency
updates, Blank) as cards with a glyph, then the same form as the detail in a single column. "Webhooks" in Integrations opens
it on a blank automation with the webhook trigger.

## States

Empty: sleeping mascot, "Nothing is automated yet", template chips.

## Acceptance

- Toggling enable updates the row immediately (paused rows are dimmed).
- The schedule sentence updates live as the form changes.
