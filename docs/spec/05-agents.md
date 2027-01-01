# 05 — Agents

Create, configure and understand the agents. Owner: `features/agents`.

## Agents page (`/agents`)

- Header: title, count, a quiet "Skills" button (to the skill library), the "New agent" primary
  button and a `⋯` menu with Import agent and Import folder. Tabs: **Your agents** · **Templates**.
- **Your agents**: responsive grid of cards (min 340px). Card: large mascot (76px, live mood) on a
  soft halo of its colour with its state (dot + mood, never cut) under it, then name + role as plain
  text, description (2 lines) and the model (`ModelIcon` + name). The whole card opens the editor; a
  chat button appears on hover. Hover lifts the border to `line-strong`; calm mascots wake up and
  look at the pointer. Agents created in this session appear in the grid.
- **Templates**: only the templates the user saved (there are no ready-made ones), newest first,
  in a grid of calm cards (min 400px): still mascot on a soft halo, name + role, one-line
  description, one meta line ("Saved 3 days ago" · `ModelIcon` + model name when the template saved
  one, followed by its effort as an `EffortPill`). One action, **Use** (→ `/agents/new?template=<id>`), and a `⋯` menu with **Rename** (dialog
  with the name; names are unique) and **Delete** (confirm, then a toast with Undo). No filters,
  no badges. The tab shows the count.
- Templates empty state: a calm mascot, "No saved templates yet", one sentence ("Templates are
  agents you saved to reuse. Save one from an agent's ⋯ menu, or at the end of creating one.") and
  a "New agent" button.
- Empty: sleeping mascot, "No agents yet", "Create your first agent".

## Create (`/agents/new`)

Two-column page: form left (max 560px), live preview right (sticky card). The preview shows the
agent being built as facts, nothing decorative: the big mascot on a backdrop tinted with its
colour, name, role, a model line (real family/provider mark + model name + the effort as an
`EffortPill`, uppercase, stronger per level), a greeting bubble ("Hi, I'm Nova…"), then connected
tools (brand icons), skill count and knowledge (the logo of each connected source + the count).

The preview is alive, with no mood picker. The mascot is idle (follows the pointer) and
`speaking` while its greeting retypes. It reacts to what the user does with
one short gesture (`Mascot` `reaction`), at most one at a time, latest wins, ≥ 900ms apart, so
typing never makes it twitch (logic: `lib/reactions.ts`, `create/use-creation-reactions.ts`):

| Change                                      | Reaction                                                     |
| ------------------------------------------- | ------------------------------------------------------------ |
| Model or provider changed                   | nod; the model line cross-fades to the new mark and name     |
| Integration switched from Off to Read/Write | happy; its icon pops into "Connected tools" (fades when off) |
| Name, role or description edited            | after a short pause the greeting retypes; mascot speaks      |
| Colour, shape or accessory changed          | curious; the backdrop eases to the new hue                   |
| Skill or knowledge added                    | the count ticks; no gesture                                  |
| Saved template applied                      | happy                                                        |
| Next pressed with errors                    | oops                                                         |

A template replaces many fields at once; that counts as one change, not a volley. Steps slide
12px in the direction of travel (back slides the other way), lists animate items in and out, and
after a template is applied (picked on Start or opened from `?template=`) the identity fields
are written in one after the other. UI motion
≤ 240ms, gestures ≤ 900ms. Reduced motion: no movement, every state changes instantly. The preview
never takes focus and announces nothing (the greeting is read whole, never mid-typing).

Steps (Stepper at the top, Back / Next, can jump to any visited step):

1. **Start** — "How do you want to start?" over one grid of equal tiles: **Blank** (a dashed outline
   with a plus) and every template that the user saved (its mascot, name and role). The chosen tile
   has a check; picking a template fills the form and moves on to Identity. With no templates, one line
   says that saved agents show up here. There is no describe-and-generate entry: agents are the only
   place with AI, and they are built by hand here. The step is always valid. The steps have a title and
   no sentence under it.
2. **Identity** — name, role, description and a simple character picker: colour (fur), shape and
   accessory (`MascotPicker` with `preview={false}`) plus "Surprise me". The preview column on
   the right is the hero.
3. **Brain** — the model as the shared rich `ModelSelect` (field variant, full width: searchable,
   grouped by provider with logos; each option shows model icon, tier, context window and price),
   reasoning effort as `EffortSlider` with the levels of that model and a quiet one-line
   description of the level under it, then the instructions editor.
4. **Abilities** — tools (integrations with access level), skills (the skills the template brings
   as the agent's own, removable, then every library skill with a switch, on by default),
   knowledge (the shared Knowledge block, see the editor's Knowledge section).
5. **Review** — summary of everything (Brain shows the model with its mark and the effort as an
   `EffortPill`) and an unobtrusive "Also save as a template" checkbox;
   "Create agent" (check icon) → short success state (mascot in its success mood, toast; ~1.2s) → navigates to
   the new agent's editor. When the box is checked the form is also saved to the user's templates.

## Agent editor (`/agents/:agentId`)

Header: mascot, name (inline editable), role as muted text, a status line (dot + current
activity), and actions: "Chat",
"Duplicate", `⋯` (Save as template, Pause, Delete). A "Saved"/"Unsaved changes" indicator with
The sections stand in four groups: Agent, How it thinks, What it does, Control. On a phone
the sections are one list that opens. An arrow leads back
to Agents. Save / Discard appears when the form is dirty. The right panel is a live preview of the draft:
mascot, name, role, then model (mark + name), reasoning effort as an `EffortPill`, memory,
storage and context usage.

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

Left: vertical section nav (sticky, 200px). Right: the section content (max 720px).

| Section          | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**     | What the agent does now (its activity, else its state, the same as in the header; "free" only when idle) with its active routines; then one framed strip of four numbers with their icons: messages, tasks done, tokens this week (with the line of the days) and cost; then the recent activity timeline with icons per kind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Identity**     | Name, role, description. Character: a large hero preview (mascot follows the pointer and shows the agent's live mood; no mood picker — moods are automatic; a change of look plays one curious glance), "Surprise me", then three choice rows — colour, shape, accessory. No eye choice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Instructions** | Markdown editor (mono, line numbers off, soft wrap) with Edit/Preview toggle, token count, and a collapsible "Tips" inset (no AI rewrite button). Version history dropdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Model**        | `ModelSelect` (field, full width), `EffortSlider` (levels of the model, one-line explanation of the level), fallback model as `ModelSelect` with a "No fallback" first option, temperature/advanced collapsed, "Compact at 90%" toggle, and the context meter when the Core knows how full it is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Memory**       | Switch in the header of the section. Search + filter by kind (fact, preference, project, feedback). List of entries: title, content (2 lines), kind badge, source (you/agent), updated time, pin; actions edit/delete. "Add memory" dialog. Empty (it has the only "Add memory" then) and disabled states.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Knowledge**    | Shared Knowledge block (`common/KnowledgeBlock.tsx`, also used in creation): FileDrop to upload documents, one address field that knows a repository from a page (the button says "Add repository" or "Add link", a repository also takes a branch) with a menu for a folder or a local repository, then **Connect a source** — tiles with real brand logos (Google Drive, Dropbox, Notion, Confluence, GitHub; in the editor also a "More sources" tile to Integrations), each with a plus, or a check when connected. The switch "Use on its own" is in the header of the section, with what it does in an info tip. Connecting opens a dialog that lists the folders, pages or repositories of the account to pick from (L13 §5.1); the source then joins the list with its logo, "Notion · 18 items · Syncs daily". List of items: type icon or brand logo, name, location (mono) or source line, size, status (Ready ✓ / indexing with progress bar / failed with Retry), remove. Items added in the session index on their own (mock) and turn Ready. Storage meter. |
| **Tools**        | Integrations as rows: brand logo with no tile, name, account, access segmented control (Off / Read / Read & write) and a switch to ask first. A heading names the switch once, where the rows have columns; a tool that is off has none. One line leads to the integrations that are not connected. MCP servers listed below: an icon of what the server is for (by its name, else the MCP mark), its state and tool count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Skills**       | Two groups. "{Name}'s own skills": the agent-specific skills as rows (title, one line of "When to use"), opening the skill editor; one quiet line with the agent's mascot when there are none. "From the library": global and built-in skills with a green Switch each (off = listed in `disabledSkills`, a normal draft change saved with the Save bar) and an "N of M on" meta line. Search appears past 8 skills. Header actions: "Skill library" (to `/agents/skills`) and "New skill" (editor pre-scoped to this agent).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Routines**     | Rows of one card: the icon of the trigger, name, when it runs · last run · next run, instruction preview, Run now, `⋯` and the enable switch. "New routine" dialog: name, trigger type (Schedule with presets and custom cron + human-readable echo; Event with integration + event select; Webhook with generated URL and copy), instruction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Artifacts**    | Toolbar: search, type filter, sort (recent, name, size, type), grid/list toggle. Grid tiles: a large soft-rounded tile with a miniature of the file's real content (see Artifact thumbnails), then name and one meta line "format · size · age" ("Word · 180 KB · 2h ago"); on hover the page lifts slightly, a checkbox appears top-left and Download + `⋯` top-right. List rows use a small version of the same miniature. Header: "New", a menu of tinted type tiles (document, slides, sheet, chart, image) that asks the agent to start one in its chat, and `⋯` with Check the folder and Track a file; when the folder is not watched it says "Manual refresh" with the button to check. Empty: "What should {Name} make?" over the same five tiles, larger. Bulk bar: select all, "N selected · size", Delete. Opens the artifact viewer (below).                                                                                                                                                                                                                  |
| **Storage**      | Usage: used vs limit, a stacked bar by category (artifacts, knowledge, memory, cache/logs) with a legend once something is stored; states ok / near (≥80%, warning) / full (agent pauses writing outputs); when it was counted, with a button to count again; "last cleaned", "Clear cache" when there is some, "See artifacts". Limit: on/off, presets 1/5/10/25 GB or custom value + unit, resulting free space. Output folder: path, "Choose folder", Reveal, reset to `~/Koda/agents/<name>`, "Only write inside this folder", and the other folders with their access. What the limit and the folders mean is in info tips.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Permissions**  | The mode is one scale of four stops, from the one that only looks to the one that works alone: Plan only, Ask first, Auto-edit, Full access. What the chosen one means stands under it; the warning of Full access and why a stop is not on offer stay in sight. Sensitive actions (send messages, spend money, delete files, publish) are four switches with their icons; what each allows is in an info tip, that Koda still asks (or cannot, with a CLI) is in sight. Browser profile (Own, Shared or a named one) with a note on who shares its sign-ins (L23 §5.2). Audience (Only me / Workspace / Anyone with the link).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Limits**       | Runs at the same time, steps in one run, minutes in one run, each with its icon, a number with its unit, and its range when what is typed is outside it. Budget per day: what counts now (the common one or its own), what is spent with a bar, an amount with its own Save, and a way back to the common one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Danger zone**  | Reset memory, Archive (an agent that works asks whether its work stops first), Delete (ConfirmDialog requiring the agent's name).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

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

Header: back arrow, "Skills", **Import** and the primary **New skill**. One toolbar with the search
and the filter pills **All · Global · By agent · Built-in**. Sections: "Global" (custom library
skills), one per agent that has its own skills (agent avatar + name as the heading, in team order),
then "Built-in". A skill is a card, and the whole card opens it: the icon of what the skill makes
(`lib/skill-icon.ts`, by its name; the concept's icon when the name says nothing), title and two lines
of "When to use". Who uses it shows, as avatars and a count, only when that is not every agent. Search
with no match or an empty filter shows a mascot and "New skill". Right panel: library and agent
skill counts, three steps on how agents use skills, recently edited skills. Palette: "Open skills",
"New skill".

### Skill editor (right drawer, 580px)

Header: tile, title, meta line. Fields: Title and Name side by side (the name follows the title as a
slug until edited; validated live after the first save attempt), "When to use" with a hint on
writing a good trigger line, Instructions (mono textarea that grows, Edit/Preview with the markdown
renderer, token estimate), "Available to" (SegmentedControl Every agent / One agent + agent
Combobox with avatars), "Tools it needs" (logo chips + "Add tool" menu, connected apps first),
Files (list + FileDrop). Footer: `⋯` (Duplicate, Copy to an agent ›, Move to the library or Make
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
