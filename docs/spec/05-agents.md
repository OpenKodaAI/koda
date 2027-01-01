# 05 — Agents

Create, configure and understand the agents. Owner: `features/agents`.

## Agents page (`/agents`)

- Header: title, a quiet "Skills" button (to the skill library), the "New agent" primary button and a
  `⋯` menu with Import agent and Import folder. Tabs: **Your agents** · **Templates**, once there is a
  template.
- **Your agents**: the team as characters, two to four in a row without boxes: the mascot large with its
  live mood on a soft light of its colour, its name with the dot of its state, and one quiet line — what
  it does now, else its role. The whole of it opens the agent; a chat button appears on hover and with
  the keyboard. Calm mascots wake up and look at the pointer.
- **Templates**: only the templates the user saved (there are no ready-made ones), newest first,
  in a grid of calm cards: still mascot, name + role, one-line
  description, one meta line ("Saved 3 days ago" · `ModelIcon` + model name when the template saved
  one, followed by its effort as an `EffortPill`). One action, **Use** (→ `/agents/new?template=<id>`), and a `⋯` menu with **Rename** (dialog
  with the name; names are unique) and **Delete** (confirm, then a toast with Undo). No filters,
  no badges. The tab shows the count.
- Templates empty state: a calm mascot, "No saved templates yet", one sentence ("Templates are
  agents you saved to reuse. Save one from an agent's ⋯ menu, or at the end of creating one.") and
  a "New agent" button.
- Empty: sleeping mascot, "No agents yet", "Create your first agent".

## Create (`/agents/new`)

One page with one column (560px): who the agent is, then what it does. Nothing else has to be filled in.

1. **The character** — large, in the middle, with "Change look" (the `MascotPicker`) and a button that
   draws another one. It is idle and follows the pointer.
2. **Name, role and "What it does"** — the name is there already, a free one of Koda's list. "What it
   does" is the one thing that only the person knows, and it has the keyboard first. Under it are
   starting points that fill it: the saved templates, then four ideas (Review code, Triage bugs, Write
   docs, Research). They leave once there is text.
3. **The rest** — model with effort, instructions, tools, skills, knowledge: one line each, with its
   value, that opens in place. Koda fills them in: the model is the one of the team, the role and the
   instructions are written from "What it does" ("Written for you") until the person writes their own.

"Create agent" (`mod+Enter`) is in the header. With something missing it opens the line of the first
error, scrolls to it and the mascot says oops. What is typed is kept as a draft ("Draft saved"); "Start
over" empties it after a question. After creating, the mascot has its moment (~1.2s) and the conversation
with the new agent opens: what a person wants then is to ask it something. There is no describe-and-generate entry: agents are the only place with AI.

The character reacts to what the user does with one short gesture (`Mascot` `reaction`), at most one at
a time, latest wins, ≥ 900ms apart, so typing never makes it twitch (logic: `lib/reactions.ts`,
`create/use-creation-reactions.ts`): nod for a model, happy for a tool switched on and for a template or
an idea, curious for a new look, oops for errors. Reduced motion: no movement.

## Agent editor (`/agents/:agentId`)

Header: an arrow back to Agents, the mascot (press it to change the look), name (inline editable) with
the role, a status line (dot + current activity), "Chat", and `⋯` with Duplicate, Save as template,
Pause, Archive and Delete. Save / Discard appears in a bar at the bottom when something changed, and a
dot marks the pages with changes.

The pages stand on the left as plain words (`PageNav`), each a question about the agent. On a narrow
page they are one line to swipe.

| Page            | Sections, one under another |
| --------------- | --------------------------- |
| **Overview**    | Overview                    |
| **Profile**     | Identity, Instructions      |
| **Brain**       | Model, Limits               |
| **Knowledge**   | Documents, Memory           |
| **Abilities**   | Tools, Skills               |
| **Routines**    | Routines                    |
| **Files**       | Artifacts, Storage          |
| **Permissions** | Permissions                 |

`?section=` takes the name of a section: it opens the page that has it and scrolls to it. The right
panel, closed at first, is a live preview of the draft.

**Save as template** opens a small dialog asking for the template's name (prefilled with the
agent's name; required, unique among the user's templates). It saves what is on screen — look,
role, description, model, effort, instructions, tools and the agent's own skills — then a toast
confirms with a "View templates" action that opens the Templates tab.

### Saved templates (data)

`AgentTemplate` is a template the user saved: `id, name, role, description, mascot, skills,
savedAt`, plus the saved brain and tools (`providerId, modelId, effort, instructions, tools`) when
the source had them. Served by `services.agents.templates()` and kept for the session by
`useTemplatesStore` (`features/agents/store/templates-store.ts`: `load`, `save`, `rename`,
`remove`, `restore`); `useTemplates()` reads it. `applyTemplate` restores everything the template
saved, with a fresh mascot seed so the new agent is its own character; `formToTemplate` (end of
creation) and `agentToTemplate` (editor) build what `save` takes. The sample data starts with two
templates the user saved from their own agents ("PR reviewer", "Release notes").

What the sections hold (max 720px, no boxes; few-used options are in a `Fold`):

| Section          | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**     | What the agent does now (its activity, else its state, the same as in the header; "free" only when idle) with its active routines; then four numbers: messages, tasks done, tokens this week (with the line of the days) and cost; then the recent activity timeline with icons per kind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Identity**     | Name, role, description. Character: a large hero preview (mascot follows the pointer and shows the agent's live mood; no mood picker — moods are automatic; a change of look plays one curious glance), "Surprise me", then three choice rows — colour, shape, accessory. No eye choice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Instructions** | Markdown editor (mono, line numbers off, soft wrap) with Edit/Preview toggle, token count, and a collapsible "Tips" (no AI rewrite button). Version history dropdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Model**        | `ModelSelect` (field, full width), `EffortSlider` (levels of the model, one-line explanation of the level), fallback model as `ModelSelect` with a "No fallback" first option, temperature/advanced collapsed, "Compact at 90%" toggle, and the context meter when the Core knows how full it is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Memory**       | Switch in the header of the section. Search + filter by kind (fact, preference, project, feedback). List of entries: title, content (2 lines), kind badge, source (you/agent), updated time, pin; actions edit/delete. "Add memory" dialog. Empty (it has the only "Add memory" then) and disabled states.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Knowledge**    | Shared Knowledge block (`common/KnowledgeBlock.tsx`, also used in creation): FileDrop to upload documents, one address field that knows a repository from a page (the button says "Add repository" or "Add link", a repository also takes a branch) with a menu for a folder or a local repository, then **Connect a source** — tiles with real brand logos (Google Drive, Dropbox, Notion, Confluence, GitHub; in the editor also a "More sources" tile to Integrations), each with a plus, or a check when connected. The switch "Use on its own" is in the header of the section, with what it does in an info tip. Connecting opens a dialog that lists the folders, pages or repositories of the account to pick from (L13 §5.1); the source then joins the list with its logo, "Notion · 18 items · Syncs daily". List of items: type icon or brand logo, name, location (mono) or source line, size, status (Ready ✓ / indexing with progress bar / failed with Retry), remove. Items added in the session index on their own (mock) and turn Ready. Storage meter. |
| **Tools**        | Integrations as rows: brand logo with no tile, name, account, access segmented control (Off / Read / Read & write) and a switch to ask first. A heading names the switch once, where the rows have columns; a tool that is off has none. One line leads to the integrations that are not connected. MCP servers listed below: an icon of what the server is for (by its name, else the MCP mark), its state and tool count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Skills**       | Two groups. "{Name}'s own skills": the agent-specific skills as rows (title, one line of "When to use"), opening the skill editor; one quiet line with the agent's mascot when there are none. "From the library": global and built-in skills with a Switch each (off = listed in `disabledSkills`, a normal draft change saved with the Save bar) and an "N of M on" meta line. Search appears past 8 skills. Header actions: "Skill library" (to `/agents/skills`) and "New skill" (editor pre-scoped to this agent).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Routines**     | Rows: the icon of the trigger, name, when it runs · last run · next run, instruction preview, Run now, `⋯` and the enable switch. "New routine" dialog: name, trigger type (Schedule with presets and custom cron + human-readable echo; Event with integration + event select; Webhook with generated URL and copy), instruction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Artifacts**    | Toolbar: search, type filter, sort (recent, name, size, type), grid/list toggle. Grid tiles: a large soft-rounded tile with a miniature of the file's real content (see Artifact thumbnails), then name and one meta line "format · size · age" ("Word · 180 KB · 2h ago"); on hover the page lifts slightly, a checkbox appears top-left and Download + `⋯` top-right. List rows use a small version of the same miniature. Header: "New", a menu of tinted type tiles (document, slides, sheet, chart, image) that asks the agent to start one in its chat, and `⋯` with Check the folder and Track a file; when the folder is not watched it says "Manual refresh" with the button to check. Empty: "What should {Name} make?" over the same five tiles, larger. Bulk bar: select all, "N selected · size", Delete. Opens the artifact viewer (below).                                                                                                                                                                                                                  |
| **Storage**      | Usage: used vs limit, a stacked bar by category (artifacts, knowledge, memory, cache/logs) with a legend once something is stored; states ok / near (≥80%, warning) / full (agent pauses writing outputs); when it was counted, with a button to count again; "last cleaned", "Clear cache" when there is some, "See artifacts". Limit: on/off, presets 1/5/10/25 GB or custom value + unit, resulting free space. Output folder: path, "Choose folder", Reveal, reset to `~/Koda/agents/<name>`, "Only write inside this folder", and the other folders with their access. What the limit and the folders mean is in info tips.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Permissions**  | The mode is one scale of four stops, from the one that only looks to the one that works alone: Plan only, Ask first, Auto-edit, Full access. What the chosen one means stands under it; the warning of Full access and why a stop is not on offer stay in sight. Sensitive actions (send messages, spend money, delete files, publish) are four switches with their icons; what each allows is in an info tip, that Koda still asks (or cannot, with a CLI) is in sight. Browser profile (Own, Shared or a named one) with a note on who shares its sign-ins (L23 §5.2). Audience (Only me / Workspace / Anyone with the link).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Limits**       | Runs at the same time, steps in one run, minutes in one run, each with its icon, a number with its unit, and its range when what is typed is outside it. Budget per day: what counts now (the common one or its own), what is spent with a bar, an amount with its own Save, and a way back to the common one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### Artifact thumbnails

`ArtifactThumbnail` (exported; `size="tile" | "row"`) draws a scaled-down, non-interactive, `aria-hidden` miniature of the artifact's own preview content (`services.agents.artifactContent`), cropped at the bottom with a soft fade:

- Document: first page on light paper (title, headings, paragraphs, tables). PDF: the same, with a quiet stack of pages behind when it has more than one.
- Spreadsheet: top-left corner of the first sheet on light paper: column letters, row numbers, header row, formatted values.
- Slides: the first slide at 16:9 with its title and opening points. Chart: the real stacked bars, title and legend.
- Image: the image itself, cover-fitted (cut-outs on a checkerboard). Code: first lines highlighted, with a gutter and file tab. Markdown: rendered. Web page: a small browser window with the page.
- Each type has a quiet tile tint (its hue from the token palette mixed at the theme's soft tint strength: low chroma on dark, pale on light) and, on tiles, a format mark (product logo for Word/Excel/PowerPoint/Google Docs/Sheets/Slides, else a neutral glyph).
- Performance: content is trimmed to what the crop shows, loaded once per artifact version and shared, and mounted only when the tile nears the viewport. Loading shows the bare tint; missing content shows the type glyph on the tint.

### Artifact viewer

Large dialog, exported from the feature index (`ArtifactViewer` controlled; or `openArtifact(artifact,
list?, options)` with `<ArtifactViewerHost />` mounted once). Header: name and "format · size ·
updated · by agent". Toolbar: prev/next with "n of total", open in conversation/task, download,
reveal in folder, rename, delete. ← / → browse, Esc closes. Content per type: spreadsheet (name
box + formula bar, column letters, row numbers, frozen header, number formats, selected cell with
arrow keys, sheet tabs), PDF (thumbnail rail, page x of y, zoom and fit), document (paginated
paper with headings, paragraphs, lists, tables), slides with a filmstrip, highlighted code,
rendered markdown, web page in a browser frame, filled chart, image (checkerboard for
transparency, dimensions, zoom and fit). Loading shows a `MascotLoader`; unsupported content shows
an error mascot with Download. Deleting (single or bulk) asks for confirmation with the space
freed, then a toast with Undo; storage usage updates.

## Skills

A skill is a reusable way of working an agent loads when its "When to use" line matches the work.

### Model

`Skill` (`domain/agent.ts`): `id`, `name` (slug, e.g. `release-notes`), `title`, `description`
(when to use, one or two sentences), `instructions` (markdown), `files` (`{ name, sizeBytes }`
reference material and scripts), `tools` (integration ids it needs), `scope: 'global' | 'agent'`,
`agentId` (owner when `scope` is `agent`), `source: 'built-in' | 'custom'`, `updatedAt`.

- **Global** skills form the workspace library; every agent can use them. **Built-in** ones ship
  with Koda, are global and read-only.
- **Agent** skills belong to one agent only.
- `Agent.skills` holds the agent's own skills (fixtures); `Agent.disabledSkills` lists library skills
  the agent has switched off. Effective skills = library minus `disabledSkills` + own skills
  (`effectiveSkills` in `features/agents/lib/skills.ts`).
- Names are slugs (`a-z`, `0-9`, single dashes, max 48). A library name is unique across all
  skills; an agent skill's name must differ from the library and from that agent's other skills, so
  two agents may own skills with the same name.
- Data: `services.skills.list()` returns built-in, global and every agent's skills. The session
  store (`useSkillsStore`) holds creates, edits, moves and deletes, and which skill the editor shows.
- Moves: promote an agent skill to the library, make a library skill specific to one agent (others
  lose it), move between agents, copy any skill to an agent to customise it (the copy is named
  `<name>-<agent>` and the agent switches the library version off), duplicate. A move into a name
  clash is refused with a toast; moves and deletes offer Undo.

### Skill library (`/agents/skills`)

Header: back arrow, "Skills", search, **Import** and the primary **New skill**. Tabs: **All · Global · By
agent · Built-in**. Sections: "Global" (custom library
skills), one per agent that has its own skills (agent avatar + name as the heading, in team order),
then "Built-in". A skill is a row, in two columns where there is room, and the whole of it opens the skill: the icon of what the skill makes
(`lib/skill-icon.ts`, by its name; the concept's icon when the name says nothing), title and two lines
of "When to use". Who uses it shows, as avatars and a count, only when that is not every agent. Search
with no match or an empty filter shows a mascot and "New skill". Right panel: library and agent
skill counts, three steps on how agents use skills, recently edited skills. Palette: "Open skills",
"New skill".

### Skill editor (right drawer, 580px)

Header: the icon of the skill, title, and where it comes from with who uses it. What holds the skill back
comes first: tools that are missing, scripts that nobody read yet. Fields: Title as a large field with
the name under it (the name follows the title as a slug until edited; validated live after the first save
attempt), "When to use", Instructions (mono textarea that grows, Edit/Preview with the markdown renderer,
token estimate), "Available to" (one list: every agent, or one of them), and the line "Tools and files"
that opens the tools it needs (logo chips + "Add tool" menu, connected apps first) and its files (list

- FileDrop). The versions are one line at the end, once there is more than one. Footer: `⋯` (Duplicate, Copy to an agent ›, Move to the library or Make
  specific to › / Move to another agent ›, Delete), Cancel, Save / Create skill. Built-in skills
  open read-only (rendered instructions, tools, files) with "Duplicate to customise". Closing with
  unsaved edits asks to discard. Delete confirms and names the agents that lose the skill.

## Agent Home panel (right panel in a dm)

Exported from the feature's index for chat to use. Tabs along the top: **Home · Tasks · Files · Settings**.

- **Home**: big avatar + name + status line; "Needs you" items first (amber), then In progress,
  Planned, Closed (collapsed, "Show 12 more"), each a compact task row with key, title, time. Then
  Routines with their trigger icon and next run, a compact storage line ("2.1 GB of 5 GB" with a
  meter and "Manage"), then Connected tools as logos.
- **Tasks**: this agent's tasks, filterable.
- **Files**: artifacts (thumbnails, open in the viewer) and knowledge.
- **Settings**: model (`ModelSelect`), effort (`EffortSlider`), permission mode, memory switch and "Open full settings".

## Acceptance

- All editor sections are complete and interactive (local state), with dirty tracking.
- The mascot preview updates live while editing identity.
- Creating an agent end-to-end works visually, including the success moment.
- Loading states use `MascotLoader`, not spinners.
- Deleting artifacts lowers the storage usage, and Undo restores it.
