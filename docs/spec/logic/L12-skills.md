# L12 — Skills

## 1. Purpose and scope

A skill is a reusable way of working that an agent loads when its description matches the task. Koda
uses the open **Agent Skills** format (a folder with `SKILL.md` plus optional files) so the same
skill works in Koda's native runtime and in the agent CLIs it drives. This document owns: the format
and Koda's extensions, the three scopes (built-in, global, agent), progressive disclosure, versions,
the `create_skill` / `revise_skill` tools, import and export as zip with a safety review (scripts
disabled until trusted), materialising skills into the directories each CLI reads, required tools
per skill, and `disabledSkills`.

Not covered: where the skill index sits in the prompt and its token accounting (L07), the shell tool
that runs scripts (L08), approvals and taint (L09), runtime launch details (L05).

Screens served: the Skill library (`/agents/skills`), the skill editor drawer, the editor's Skills
section, the creation Abilities step, template skill seeding, the `skills` category of
`ContextUsage`.

## 2. Data model

**`skills`**

| Column                      | Type                             | Null | Default    | Notes                                                                                                                                                                                                             |
| --------------------------- | -------------------------------- | ---- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | TEXT PK                          | no   |            | `skl_<ulid>`; built-ins use `skl_builtin_<name>` (stable across installs)                                                                                                                                         |
| `name`                      | TEXT                             | no   |            | slug, §5.2                                                                                                                                                                                                        |
| `scope`                     | TEXT                             | no   |            | `built-in` \| `global` \| `agent`                                                                                                                                                                                 |
| `agent_id`                  | TEXT FK→agents ON DELETE CASCADE | yes  |            | required iff `scope = 'agent'`                                                                                                                                                                                    |
| `source`                    | TEXT                             | no   |            | `built-in` \| `custom` \| `imported`                                                                                                                                                                              |
| `current_version`           | INTEGER                          | no   | 1          |                                                                                                                                                                                                                   |
| `scripts_trusted`           | INTEGER                          | no   | 0          | built-in: 1; created by the user at `local-desktop`: 1; created from a device, by an agent, by import or from an external edit: 0 until trusted (§4.2); a copy carries its source version's value (§4.2 "Copies") |
| `state`                     | TEXT                             | no   | `'active'` | `active` \| `pending` (awaiting approval) \| `deleted`                                                                                                                                                            |
| `deleted_at`                | INTEGER                          | yes  |            | tombstone for Undo (24 h)                                                                                                                                                                                         |
| `origin`                    | TEXT JSON                        | yes  |            | `{ kind: 'import', file } \| { kind: 'copy', from } \| { kind: 'agent', runId }`                                                                                                                                  |
| `created_at` / `updated_at` | INTEGER                          | no   |            |                                                                                                                                                                                                                   |

Name uniqueness is enforced by the Core (§5.2) because it spans scopes; index
`ix_skills_name (name, state)` and `ix_skills_agent (agent_id, state)`.

**`skill_versions`**

| Column              | Type            | Notes                                                            |
| ------------------- | --------------- | ---------------------------------------------------------------- |
| `skill_id`          | TEXT FK CASCADE |                                                                  |
| `version`           | INTEGER         | PK with `skill_id`                                               |
| `title`             | TEXT            | 1–80                                                             |
| `description`       | TEXT            | 12–1 024                                                         |
| `instructions`      | TEXT            | Markdown body, ≤ 100 000 chars                                   |
| `tools`             | TEXT JSON       | integration ids                                                  |
| `files`             | TEXT JSON       | `{ path, blobId, sizeBytes, executable, script }[]`              |
| `frontmatter_extra` | TEXT JSON       | `license`, `compatibility`, unknown metadata keys, kept verbatim |
| `author`            | TEXT            | `user` \| `agent` \| `import` \| `external` \| `built-in`        |
| `run_id`            | TEXT NULL       |                                                                  |
| `tainted`           | INTEGER         | 0/1                                                              |
| `note`              | TEXT NULL       | change note (agents must give one in `revise_skill`)             |
| `created_at`        | INTEGER         |                                                                  |

**`agent_disabled_skills`** — `agent_id` FK CASCADE, `skill_id` FK CASCADE, PK both. Only
`built-in` and `global` skills may appear.

**`skills_fts`** — FTS5 over the current version's `title`, `description`, `name` (for
`skill_search` and the library search).

**`skill_writes`** — primary key (`run_id`, `call_id`), `agent_id`, `input_hash` (SHA-256),
`result` (JSON), `requested_at`. Index on agent and time. Receipts survive version pruning
and run removal so a replay cannot create additional writes or reset a daily limit.

**`skill_external_edits`** — primary key (`root`, `skill_id`, `dir`), `tree_hash` (SHA-256),
`version`, `detected_at`. The skill foreign key cascades. The directory remains external,
and the recorded hash is an observation rather than a grant. Clear these machine-local paths
on foreign import. Revalidate current bytes before accepting.

**`skill_materializations`** — `root` (absolute runtime-specific skills root), `skill_id`, `dir` (absolute
materialised folder), `version`, `tree_hash`, `ref_count` INTEGER (live CLI processes using this
root), `written_at`. PK (`root`, `skill_id`). One folder per root is shared by every session that
works in that root (work#17); the reference count, not a session, decides its lifetime (§5.6).

Both CLI tables carry a nullable `proof` (R3230, ADR 0158). A receipt binds the exact
physical checkout or preserved edit to its purpose, canonical location, skill, version
and tree digest (R3180, ADR 0157). Retain unsigned legacy rows without inferring
ownership from a row, reference count or matching bytes. Verify the receipt again
before moving or removing a checkout and before adopting a preserved edit.
A replacement directory stays intact. An external observation records the
identity of a change and cannot authorize deletion. A locked vault postpones
operations that need to verify a receipt.

File bytes live in the blob store (L02 §5.6), referenced by `skill_versions.files[].blobId` with
`blob_refs.owner_kind = 'skill_file'` (L14 §2).

There is no `skills/` folder in the data dir (R12): skill content lives in the database and blobs,
and folders exist only as materialised copies (§5.6).

## 3. Contract

### 3.1 Queries

The built-in ID is `skl_builtin_<slug>`. Its library view has global scope and source `built-in`.
A review file has a size, SHA-256 and script indicator. To stay within the channel budget a large
text entry may carry `textBlobId` instead of inline `text`. The local review reads that source
through L14 in bounded ranges before enabling trust. A truncated preview cannot authorize a script.

| Name               | Input                                                    | Output                                                                                                                                                                  | Principal      | Errors                                    |
| ------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------- |
| `skills.list`      | `{ scope?, agentId?, query?, cursor?, limit≤500 = 500 }` | page of `Skill` (current version)                                                                                                                                       | remote-allowed | —                                         |
| `skills.get`       | `{ id, version?, approvalId? }`                          | `Skill & { version, versions: { version, author, createdAt, note }[], scriptsTrusted, externalEdits: { root, version, detectedAt }[], required: RequiredToolStatus[] }` | remote-allowed | `skill.not_found`                         |
| `skills.file`      | `{ id, path, version?, approvalId? }`                    | `{ text } \| { blobUrl }` (text ≤ 256 KB)                                                                                                                               | remote-allowed | `skill.not_found`, `skill.file_not_found` |
| `skills.effective` | `{ agentId }`                                            | `{ skill: Skill, available: boolean, missingTools: ID[] }[]`                                                                                                            | remote-allowed | `agent.not_found`                         |
| `skills.usage`     | `{ id }`                                                 | `{ agentIds: ID[] }` (agents that load it)                                                                                                                              | remote-allowed | —                                         |

For local desktop review, `approvalId` selects the exact pending proposal for this skill
instead of a numbered version (R459). The two selectors are mutually exclusive. A pending
revision projects the proposed next version, with its own instructions, files and tools,
without script trust or publishing the draft to runtime discovery. Creation uses the same
approval-bound lookup. After any asynchronous file read the proposal and file identity
must still match. A withdrawn, stale or unrelated proposal returns `skill.not_found`.
Review never exposes the private approval payload or changes the effective version.
The expanded local approval card shows the proposed instructions, tools and source
files as plain text, with sizes and SHA-256 for binary and text assets. Review cannot
enable script trust. Both lookups use the card ID and follow approval changes (R465).

### 3.2 Commands

| Name                               | Input                                                                                                                                                           | Output                                          | Principal      | Errors                                                                           |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------- | -------------------------------------------------------------------------------- |
| `skills.create`                    | `{ form: SkillForm, files?: UploadRef[] }`                                                                                                                      | `Skill`                                         | remote-allowed | `skill.invalid`, `skill.name_taken`, `skill.limit_reached`                       |
| `skills.update`                    | `{ id, baseVersion, form, files? }`                                                                                                                             | `Skill` (new version)                           | remote-allowed | `skill.not_found`, `skill.built_in_read_only`, `db.conflict`, `skill.name_taken` |
| `skills.restoreVersion`            | `{ id, version }`                                                                                                                                               | `Skill` (new version copying it)                | remote-allowed | `skill.not_found`                                                                |
| `skills.move`                      | `{ id, placement: { scope: 'global' } \| { scope: 'agent', agentId } }`                                                                                         | `Skill`                                         | remote-allowed | `skill.name_taken`, `skill.built_in_read_only`                                   |
| `skills.copy`                      | `{ id, placement, title, suffix }`                                                                                                                              | `Skill`                                         | remote-allowed | `skill.limit_reached`                                                            |
| `skills.duplicate`                 | `{ id }`                                                                                                                                                        | `Skill`                                         | remote-allowed | `skill.limit_reached`                                                            |
| `skills.delete` / `skills.restore` | `{ id }`                                                                                                                                                        | ok                                              | remote-allowed | `skill.built_in_read_only`, `skill.not_found`                                    |
| `skills.setEnabled`                | `{ agentId, skillId, enabled }`                                                                                                                                 | ok                                              | remote-allowed | `skill.not_library`                                                              |
| `skills.trustScripts`              | `{ id, version }`                                                                                                                                               | `Skill`                                         | local-only     | `skill.not_found`                                                                |
| `skills.export`                    | `{ ids: ID[] }` (≤ 50)                                                                                                                                          | `{ path }` (zip written via main's save dialog) | local-only     | `export.write_failed`                                                            |
| `skills.importStage`               | `{ grant }`: a path grant (L03 §5.8) for the zip or folder the user picked (the Core opens main's dialog and mints it) or dropped; a plain path is not accepted | `SkillImportReview`                             | local-only     | `import.invalid`, `import.unsafe_path`, `import.too_large`, `path.grant_invalid` |
| `skills.importCommit`              | `{ importId, picks: { name, placement, rename?, trustScripts: boolean }[] }`                                                                                    | `Skill[]`                                       | local-only     | `import.expired`, `skill.name_taken`                                             |
| `skills.resolveExternalEdit`       | `{ skillId, root, accept: boolean }`                                                                                                                            | `Skill`                                         | local-only     | —                                                                                |

`SkillForm` is `features/agents/lib/skills.ts` `SkillForm`; its validation (`validateSkillForm`,
`validateSkillName`, `isNameTaken`) moves to `src/contracts/skills` and runs on both sides.
`skills.create` and `skills.update` stay remote-allowed, but a version they create from a principal
other than `local-desktop` that adds or changes any file leaves the skill untrusted (§4.2), so a
paired device cannot plant a script that agents then run on the desktop (work#16).

### 3.3 Tools (semantics; schemas in L08)

| Tool              | Input                                                                                                                     | Result                                                                | Risk    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------- |
| `load_skill`      | `{ name }`                                                                                                                | `{ name, title, instructions, files: { path, sizeBytes, script }[] }` | `read`  |
| `read_skill_file` | `{ name, file }`                                                                                                          | text (≤ 256 KB) or `skill.file_binary`                                | `read`  |
| `skill_search`    | `{ query, limit≤10 = 5 }`                                                                                                 | `{ name, title, description, available }[]`                           | `read`  |
| `create_skill`    | `{ name, title, description, instructions, tools?: ID[], files?: { path, text }[], scope?: 'agent'\|'global' = 'agent' }` | `{ id, status: 'created'\|'pending_approval'\|'deferred' }`           | `write` |
| `revise_skill`    | `{ name, note, title?, description?, instructions?, tools?, files? }`                                                     | `{ version, status: 'created'\|'pending_approval'\|'deferred' }`      | `write` |

Reading a skill from a workspace, including discovery, import, `SKILL.md` and support files,
uses L08 §5.7’s verified Workspace reader. A command-generated file pending review under L09
§5.10 cannot enter an index, skill version or model context. Version review never grants script
execution or changes the trust state of a skill.

**Runs whose instruction comes from outside** (L09 §5.6.1, agents-data #5). For a run whose
instruction source is `external`, the effective skills are the agent's own skills (scope `agent`)
only: the index (§5.3), `skill_search`, `load_skill` and `read_skill_file` see nothing else, and
`load_skill` or `read_skill_file` of a library (built-in or global) skill fails
`skill.not_available`. On a CLI runtime only those skills are materialised, into that run's own
root (§5.6). An owner who wants such a run to use a library skill copies it to the agent
(`skills.copy`); the `audience = anyone` dialog says so (`agents.audience_anyone_skills`, L10
§5.5.1). Global skills hold the owner's own playbooks and reference files, which a stranger's
message must not be able to read.

For a run whose instruction source is `external` (L09 §5.6), `create_skill` and `revise_skill` are
offered and always ask (`skill.write`, details flag `external`) in every mode; no rule or "Always
allow" covers it, and an approved skill or version is stored `tainted = 1` with scripts untrusted
(§4.2), so a stranger's text never becomes a trusted skill without a person reading it.

On a remote-core host run (edge3#7, R58) they call back to the desktop through
`home.skills.write { rootRunId, runId, callId, op, input }` (L24b §3.2, §5.19): the desktop applies
§5.5 and L09 exactly as for a local run, with the host run's taint, and the result (including
`pending_approval`) is returned to the host. While the Core link is down they are **deferred** (L18
§5.13.5): the model receives `status: 'deferred'` and the call is replayed with its `callId` at the
next link and decided by §5.5 then, with the caller's recorded provenance (R77, R79): the taint,
instruction source, effective mode and chain depth the host stored with the call, taint being the
stricter of the recorded and the desktop-known value (L24b §5.19, replayed at §5.28 step 6). A write the desktop refuses on
replay becomes a needs-you item with the payload (L18 §5.13.5). A version created either way reaches host runs in their next
bundle, and installed automations with their next `rev` (§5.6, L18 §5.13.2).

### 3.4 Streams

None. Change-feed topic `skills` (L00).

### 3.5 Domain events

Names follow L18 §2.6 (work#23).

| Event                                                                                                                                                                   | Persisted     | Payload                         | Consumers                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------- | -------------------------------- |
| `skill.external_edit_detected`                                                                                                                                          | yes           | `{ skillId, agentId?, root }`   | `inbox` (L25, R27)               |
| `skill.created` and `skill.revised` (`version`, `author`) when `author = agent`                                                                                         | yes           | `{ skillId, agentId, version }` | `activity` (L10 `tool` row)      |
| the same two events for other authors, `skill.moved`, `skill.deleted`, `skill.restored`, `skill.enabled_changed` (`agentId`), `skill.scripts_trusted`, `skill.imported` | no (bus only) | ids                             | materialiser (§5.6), change feed |

Consumed: `approval.resolved` (L09; pending skills and versions); `runtime.process_started` and
`runtime.process_exited` (L05, bus only; materialisation, §5.6); `integration.grant_changed` (L16,
bus only; availability). Agent delete reaches this module as a port call of L10 §5.4.

## 4. State machines

One library backs skill RPCs, templates, agent creation and prompt discovery (R386).
Recover staged files and seed packaged skills before hosting clients. Agent edits,
approval resolution and the corresponding library writes share the deciding transaction.
A missing integration grant or connection keeps the skill unavailable.

### 4.1 Skill

| From \ Event | create/import (user) | agent `create_skill` untainted, own scope | agent write needing approval | approve  | reject / expire | update                                  | delete    | restore (≤ 24 h) | 24 h after delete          |
| ------------ | -------------------- | ----------------------------------------- | ---------------------------- | -------- | --------------- | --------------------------------------- | --------- | ---------------- | -------------------------- |
| none         | `active`             | `active`                                  | `pending`                    |          |                 |                                         |           |                  |                            |
| `pending`    |                      |                                           |                              | `active` | removed         | `pending` (user edits before approving) | removed   |                  |                            |
| `active`     |                      |                                           |                              |          |                 | `active` (version+1)                    | `deleted` |                  |                            |
| `deleted`    |                      |                                           |                              |          |                 |                                         |           | `active`         | purged; blob refs released |

A `revise_skill` needing approval leaves the skill `active` on its current version and stores the
proposed version as `pending` in the approval payload. Approval appends it only if the original
version and owner still match. Keep proposed blobs referenced until resolution. Denial, expiry
and cancellation release them without changing an active version. A new `pending` skill is
invisible to discovery, list and load. Only the local desktop can review or edit it by explicit
ID. Each edit supersedes its old card and issues a fresh one in the same transaction. Only the
card bound to the reviewed version may activate it. An agent-authored revision starts untrusted,
including a text-only edit, so it cannot turn previously approved files into new instructions
for execution without a fresh review (R274).

### 4.2 Script trust (per skill)

| From \ Event | `skills.trustScripts` (`local-desktop`) | new version that adds, removes or changes **any** file (not only files classified as scripts), authored by `agent`, `import` or `external`, or created by any principal other than `local-desktop` | new version by the user at `local-desktop` | new user-authored version that changes no file |
| ------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------- |
| `untrusted`  | `trusted`                               | `untrusted`                                                                                                                                                                                        | `untrusted`                                | `untrusted`                                    |
| `trusted`    | —                                       | `untrusted`                                                                                                                                                                                        | `trusted`                                  | `trusted`                                      |

Trust covers every file of the version, because a file not classified as a script (`helper.txt`)
can still be run with `sh helper.txt` (work#16).

**Copies.** A copy (`skills.copy`, `skills.duplicate`, an agent duplicate's own skills (L10 §5.3), a
template's skill snapshot (L10 §5.8) and an agent created from it) carries the source version's
`scripts_trusted`, `author` and `tainted`; a copy made by a principal other than `local-desktop`
is `untrusted`. A change of placement by `skills.move` preserves identity, contents and trust and advances
the revision once. A stale editor cannot revert it through `skills.update` (R483).
Library opt-outs follow the skill ID through renames. Moving to an agent clears these
associations, even if the skill later returns to the library (R485). So copying an imported, untrusted
skill at the desktop does not make it "created by the user": nobody trusted files they did not see. The flag only decides what is materialised
(§5.6); whether a command may run at all is L09's shell guardrail and sandbox, not this flag.

## 5. Rules and limits

### 5.1 Format

```
<name>/
  SKILL.md          ---
                    name: release-notes              # required, equals the folder name
                    description: Use when …          # required, 12–1 024 chars
                    license: MIT                     # optional, kept
                    compatibility: …                 # optional, ≤ 500 chars, kept
                    metadata:                        # optional string map
                      koda-title: Release notes
                      koda-tools: github, slack
                    ---
                    <Markdown instructions>
  scripts/ references/ assets/ …                     # optional files
```

Koda's fields ride in `metadata` with the `koda-` prefix so other tools ignore them. Unknown
frontmatter keys and metadata are preserved verbatim on export (`frontmatter_extra`). `title`
defaults to `titleFromName(name)` when `koda-title` is absent. `allowed-tools` is read and kept but
not enforced (permissions are L09's). The bounded YAML reader rejects duplicate keys, tags,
aliases and deep nesting. Save the validated raw header and line endings in `frontmatter_extra`
for byte-preserving export. When editing, update only Koda's own fields and retain unknown
fields. Validate all manifest paths together, then pin and verify each blob against its length
and SHA-256 before use (R274).

### 5.2 Names and scopes

- Slug `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–48 chars (Koda is stricter than the spec's 64 so names fit the
  UI and `koda-` prefixed folder names stay short).
- A library name (built-in or global) is unique among every non-deleted skill. An agent skill's name
  differs from every library name and that agent's other skills; two agents may own the same name.
- **Built-in** skills ship in `resources/skills/` with the app (initially `web-research`,
  `summarize-document`, `create-document`, `create-spreadsheet`, `create-slides`, `create-chart`,
  plus every skill an L16 catalogue entry references in its `skills` list, which also ships in the
  bundle).
  At boot the Core upserts them by stable id; a changed bundle creates a new version authored
  `built-in`. They are read-only; "Duplicate to customise" uses `skills.copy`.
- **Global** skills are custom library skills, on for every agent unless in `disabledSkills`.
- **Agent** skills belong to one agent.

Effective skills of an agent = library skills not in `disabledSkills` + its own skills
(`effectiveSkills`). A skill is **available** when every integration in its `tools` has a grant
other than `off` for the agent (`integration_grants`, L16) and the agent is on a connected account (L16 §5); unavailable
skills stay listed in the UI with "Needs <tool>" and are left out of the prompt index.

R1270. Evaluate each requirement at discovery and load, even when the skill
definition is cached. Report the effective grant and the agent's membership
of a connected, unexpired account separately. A locked vault withholds the
grant. Unknown integrations and an absent agent satisfy neither condition.

The native slash menu (R393) follows the conversation lead's effective, available skills,
including entries deferred by the prompt budget. Respect the imported `user-invocable: false`
opt-out without hiding the skill from progressive disclosure. Built-in chat commands reserve
their names, including `review` and `task`. Return only the skill ID, slash name and a description
of at most 200 characters. An imported read-only conversation offers no skill commands.

### 5.3 Progressive disclosure

The mock chat menu and command dispatch share the same discovery rules. An explicit command
binds the selected skill id and version in the queue. Recheck availability, the user-invocable
flag and the version when the run starts and after a decision. If a skill changes during the
wait, fail with `skill.not_available` before a scripted reply can consume the result.

1. **Index** (always in context, placement and budget by L07 §5.8): one line per available
   effective skill, `- <name>: <description>`, ordered own skills first, then global, then
   built-in, each by name. For an external-instruction run the effective skills are the agent's
   own only (§3.3). Past L07's budget (4 000 tokens or 3 % of the window) the index keeps the
   30 skills the agent used most recently, the rest are deferred, and the agent gets `skill_search`
   (`DeferredContext` `skills`).
2. **Load:** `load_skill` returns the instructions and the file list. Loaded instructions stay in the
   session's history like any tool result (compaction rules in L07).
3. **Files:** `read_skill_file` returns one file. Scripts are run only through the shell tool (L08)
   from the materialised copy (§5.6) when the skill is trusted and L09 allows the command. An
   untrusted skill materialises `SKILL.md` only: its other files are listed (scripts with
   `script: true`) and readable through `read_skill_file`, but no copy exists on disk to execute.

### 5.4 Versions

Each save is a new version; `current_version` points at the newest active one. Up to 100 versions
per skill are kept; older ones are pruned except version 1, and their blob refs released.
`baseVersion` on update gives optimistic concurrency (`db.conflict`). Restoring a version appends a
copy as a new version.

### 5.5 Agent-written skills

L09 can require review even for a clean, agent-scoped change (R320). Carry its reasons on the
same non-blocking proposal that protects the new skill or revision. Preserve them on host replay
and card replacement. A rule or permission mode by itself leaves the taint flag unchanged.

"Exposed" is L09's run flag set when knowledge snippets or attachment content entered the context
(work#15); it does not taint (R11) but gates these persistent writes like taint does.

| Tool           | Target          | Run neither tainted nor exposed                                                    | Run tainted or exposed |
| -------------- | --------------- | ---------------------------------------------------------------------------------- | ---------------------- |
| `create_skill` | own agent scope | allow; skill untrusted                                                             | ask (`skill.write`)    |
| `create_skill` | global scope    | ask (`skill.write`, flag `global`): every agent would load it, so a person decides | ask                    |
| `revise_skill` | own agent skill | allow                                                                              | ask                    |
| `revise_skill` | global skill    | ask                                                                                | ask                    |
| `revise_skill` | built-in        | refused `skill.built_in_read_only`                                                 | refused                |

Every agent write records `author = agent`, `run_id`, `tainted`, `note`, appears in the run's `work`
block as a tool call, and adds a `tool` activity entry (L10 §5.6.4). Limits: 10 skill writes per run,
50 per agent per day; a write past either fails with tool error `skill.limit_reached` and creates
nothing. Charge the request even when it awaits approval. Resolve local days in the effective
budget timezone. Keep a receipt keyed by run and call ID with a canonical input digest and
result only, so reconnects replay the original outcome without a second write or charge.
Reusing that key for different input fails with `db.conflict`. Files given inline are text only (≤ 256 KB each, ≤ 20 per call).

### 5.6 Materialising skills for agent CLIs

Before advertising a local CLI slash command, verify the live signed session,
current audience and ability to create the applicable checkouts without
writing any files. At dispatch, require the same prepared lease, versions,
authenticated directories and unchanged files. An interrupted refresh or
changed checkout withholds the command. Apply the external audience at both
checks (R3184). This checks Koda's own `load_skill` capability. Discovery by
a third-party CLI remains a separate runtime capability.

The native runtime reads skills from the database. CLI runtimes (L05) read folders, so when a CLI
runtime process starts the Core writes the effective, available skills of the agent:

| Runtime                   | Directory (under the working root) |
| ------------------------- | ---------------------------------- |
| `claude-cli`              | `.claude/skills/koda-<name>/`      |
| `codex`, `copilot`, `acp` | `.agents/skills/koda-<name>/`      |

The working root is the session's worktree for coding sessions and the agent's output folder
otherwise (L05), except for an external-instruction run, whose root is its per-conversation folder
`<outputDir>/external/<cnv_id>/` (L05 `runtime_sessions.cwd`, L07 §5.11, L09 §5.6.1): there only the
agent's own available skills are materialised (§3.3), so no library skill and no folder of the
owner's other runs is on that root. Several sessions of one agent can share a root (every non-coding session uses the
output folder), so materialisations belong to the root, not to a session (work#17). Rules:

- **Lifetime.** On CLI process start the Core writes (or reuses) the folder for each effective
  skill and increments `ref_count` for (`root`, `skill_id`); on that process's exit it decrements.
  "Session end" means the CLI process exited. At `ref_count = 0` the Core retires
  the verified checkout. At boot, reset old counts to zero. Verify the current
  signed agent output or worktree and the receipt in §2 before cleanup. Retry
  after a vault unlock without resetting live holders (R3180, R3181).
  A writer can keep a file open across a directory rename. Check the physical
  file versions across the final read in the retirement directory. Preserve
  a late edit for review. When the command inventory quarantines that edit,
  require instruction approval before accepting the matching bytes as an
  untrusted, tainted revision (R3186, L09 §5.10).
  A platform can refuse to move a checkout with an open writer. Keep its
  authenticated row and files for the next reconciliation (R3831). If the
  move succeeds, compare every validated file with the bounded archive after
  the final ownership check and before removing any file. The writer may
  have changed bytes without changing the reported size or timestamps.
  Recheck both directories after verifying the receipt. If the source or edit
  parent has changed, leave both folders and the receipt intact. Never move
  over an occupied destination.
  Retire directly to the external edit location below. A writer can prevent
  a second rename after the final read, so sign and record late edits there
  under their original identity and version. On a failed database write,
  restore the authenticated checkout and its original receipt only at a
  vacant address. Never replace a competing folder or receipt.
- When a different skill already holds `koda-<name>` in that root (two agents with same-named own
  skills working in one root), the later one is not written for that process, the holder's folder
  is left unchanged, and the chat shows the `skills.materialize_failed` notice. Review cards
  use `approval.skill.name` and `approval.skill.reason` for the affected skill and reason.
- The `koda-` prefix avoids clobbering the user's own skills; a folder that exists without a
  `skill_materializations` row is never touched.
- In a git worktree, `.claude/skills/koda-*` and `.agents/skills/koda-*` are appended to
  `.git/info/exclude` (never to `.gitignore`), so nothing is committed. Exercise this with real Git in a temporary
  repository with isolated configuration. Repository initialization and status are fixture operations
  supervised by the test runner, outside the sandbox availability probe (R313). Use a fresh empty
  global config file in the fixture directory. Git on Windows rejects the OS null device
  path for this setting (R329).
- `SKILL.md` is written with `name: koda-<name>` so it matches its folder; other files are copied
  from blobs only when the skill is trusted (§4.2); an untrusted skill gets `SKILL.md` alone.
- Writes are atomic (temp dir + rename) and serialised per (`root`, `skill_id`) by an in-process
  mutex, so two sessions never rewrite the same folder at once. On `skill.revised` or
  `skill.enabled_changed` while `ref_count > 0`, the folder is rewritten; CLIs pick it up on their
  next skill lookup.
- Watch each live runtime family and verify the stored tree when a change
  settles, at the end of a turn and before the next turn (R3181). While
  the lease is active, check its verified file metadata every two seconds.
  This idle check reads files only. Resolve the session's authority when a
  mismatch or event calls for a refresh, not on every tick. Checks made in
  one synchronous dispatch decision share a single authority read (R4050).
  A mismatch or pending event triggers a tree check, including when native
  events go missing or never settle. Coalesce events while a check runs and
  cancel both timers on release. Keep the turn checks independent of watcher
  availability (R4002). Sessions sharing the working
  directory across different runtime families can all read a changed checkout.
- The Core compares the folder's tree hash to `tree_hash` (under the same mutex) before rewriting
  or removing it, on every reuse (each CLI process start on that root), and at the start of each
  turn of a CLI session on that root (work3#9). A difference means something outside Koda (the CLI
  agent itself, a shell command, or the user) edited it: the folder is preserved as
  `koda-<name>.external-<ts>`, a fresh copy of the stored version is written before the process
  or turn starts, `skill.external_edit_detected` raises an inbox item, and every session with a
  live CLI process on that root is marked tainted (L09 §4.3, source kind `skill_external_edit`),
  because one of them may have written the edit and all of them may have read it. A session
  starting on the root therefore always loads the stored version, never another session's edit. `resolveExternalEdit { accept: true }`
  imports the edit as a new version with `author = external`, `tainted = 1`, and the skill
  untrusted. `skills.get` names the oldest waiting edit of each folder (`externalEdits`), only to a
  caller at this computer; an edit of an older version than the current one can only be discarded.
  A discarded edit stays in its folder on disk (R5598). Reason: a CLI agent editing its own skill bypasses Koda's tools, so its edit is
  treated like an untrusted import.
- On a remote-core host run the effective skills travel in the run bundle (L24b §5.15) and the host
  Core materialises them under the same rules, in the host working root (L24b §5.31 for CLI
  runtimes on hosts); external edits there are detected by the host Core and reported to the
  desktop as `skill.external_edit_detected` with the host's id, then handled as above.

Home-directory skill folders (`~/.claude/skills`, `~/.agents/skills`) are never written.

**Root ownership (R274).** Use the canonical physical runtime directory under the signed
session root as the lease key. Serialize all writes to that directory so two same-named
skills cannot race to claim a path. Verify the session again before each turn. Preserve
external edits in `<working root>/.koda/skill-edits/<family>/koda-<name>.external-<ts>`,
outside both CLI discovery trees. Exclude this quarantine folder from Git too. Use a
validated common Git directory supplied by the worktree owner when `.git` is a file.
A text pointer in an untrusted checkout never grants write access. Refuse unsupported
or changed paths. On acceptance, check the preserved tree hash and original skill version
again. A second edit cannot replace the reviewed bytes.

### 5.7 Import and export

**Export** writes a zip with one folder per skill in the §5.1 layout. Multiple skills are allowed
(≤ 50).

**Import** stages into the data dir's `tmp/imports/<imp>/` (L02 §5.1) with these checks (shared with L10 §5.9):

| Check       | Limit / rule                                                                                                                 | Error                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Entry paths | relative, NFC, no `..`, no drive letter, no NUL, no leading `/`; realpath inside staging                                     | `import.unsafe_path` |
| Entry types | regular files and dirs only (no symlinks, hard links, devices)                                                               | `import.unsafe_path` |
| Counts      | ≤ 20 skills, ≤ 200 entries, ≤ 50 files per skill                                                                             | `import.too_large`   |
| Sizes       | ≤ 20 MB uncompressed total, ≤ 5 MB per file, `SKILL.md` ≤ 256 KB, ratio ≤ 100 per entry                                      | `import.too_large`   |
| Names       | case-insensitive duplicate paths rejected; `SKILL.md` frontmatter valid; `name` equals folder (a `koda-` prefix is stripped) | `import.invalid`     |

`SkillImportReview` per skill: name, title, description, instructions as **source text** (never
rendered: rendered Markdown hides HTML comments the model still reads), the list of every file —
each text file with its full text available in the review, each binary with its size and sha256 —
with each **script** flagged (in `scripts/`, executable bit, shebang, or extension `sh bash zsh
fish ps1 bat cmd py rb pl js mjs cjs ts php exe dll so dylib`), required tools, name clash with a
suggested rename, and whether Koda's secret matcher (L03) found a stored secret value. Commit
creates skills with `source = 'imported'`, `author = import`; scripts stay untrusted unless the
pick says `trustScripts: true`. The box is enabled only after every file of that skill was listed
as above, because trust materialises every file, not only scripts (§4.2). L10 §5.9's
`trustScripts` and the editor's "Trust" dialog (`skills.trustScripts`, §9) follow the same rule.

**Review lifetime (R274).** A local grant is redeemed once. Check the quarantine of the
source and directory members when staging and committing. A stored secret match in text
requires a sanitized copy. Recompute the manifest and digest from the sanitized bytes, show
the actual resulting source with `secretDetected`, and leave those files untrusted even when
the request includes `trustScripts`. Skip a contaminated binary or an item whose structure
cannot survive sanitization. Keep the remaining valid items available. The UI only receives
a text blob ID for larger text files. The private plan and binary files have no review URL.

Only the requesting client can commit a review, once, for one hour. Pin the sanitized
manifest and its files under temporary `skill_file` owners beginning with `review:`.
A restart can discard temporary disk staging. The client can still retry a rolled-back
selection until expiry. Validate the stored manifest and file digests again before saving.
Release the review references atomically with the selected skills and clear abandoned reviews
on expiry. Remove private staging and review references when sealing exports or restores.

### 5.8 Library limits

| Limit                        | Value                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------ |
| Global skills                | 500                                                                            |
| Own skills per agent         | 100                                                                            |
| Files per skill / total size | 50 / 20 MB                                                                     |
| Instructions                 | 100 000 chars (the editor warns above 5 000 tokens, the spec's recommendation) |
| Description                  | 12–1 024 chars                                                                 |
| Title                        | 1–80 chars                                                                     |

### 5.9 `disabledSkills`

`skills.setEnabled` and `agents.update { disabledSkills }` (L10) write `agent_disabled_skills`.
Disabling affects the next run's index; a skill already loaded in a running session stays in its
history. Moving a library skill to one agent removes it from others (`skills.move`); their
`agent_disabled_skills` rows for it are deleted. Copying a skill to an agent (`copySkill`) also adds
the library original to that agent's `disabledSkills` in the same transaction.

The Core and simulator treat the disabled names as part of the editable agent (R519).
When a standalone toggle or copy changes the set, advance the agent's revision and notify
agent readers in the same commit. A repeated toggle does neither. Renaming, deleting,
restoring or moving a disabled skill out of the library changes the projected names for
each affected agent. Advance each of those revisions once. Edits to the skill body alone
leave them unchanged. An agent form already owns its single revision increment (L10 §3.2).

For a portable agent, map disabled names to the active global and built-in skill IDs
at review time (L10 §5.9, R520). Report a missing match and leave it out of the
imported set. A direct edit with any nonexistent library name fails atomically.

## 6. Failure and recovery

| Failure                                                                              | Behaviour                                                                                          | User sees                                                    |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Materialisation write fails (disk, permissions) or folder name held by another skill | process starts without that skill; warning logged                                                  | warning notice in the chat (key `skills.materialize_failed`) |
| Core crash with folders materialised                                                 | at boot every `ref_count` resets to 0 and the folders are removed (external edits preserved first) | nothing                                                      |
| Built-in bundle corrupt at boot                                                      | built-ins from the last good version stay; logged                                                  | nothing                                                      |
| `load_skill` for a deleted or disabled skill                                         | tool error `skill.not_available`                                                                   | the agent adapts                                             |
| Name clash on move/copy/import                                                       | `skill.name_taken`                                                                                 | toast as today; import review suggests a rename              |
| Crash during import commit                                                           | single transaction; staging kept until expiry                                                      | retry commit                                                 |
| Approval expires                                                                     | proposed skill or version dropped                                                                  | inbox item closes as expired                                 |

## 7. Security

- **Untrusted code (finding 15, work#16):** a skill whose files were added or changed by an agent,
  an import, an external edit or a remote principal materialises only `SKILL.md` until a local
  user trusts the version after seeing its files. Trust is a materialisation switch, not an
  execution control: every command still goes through the shell tool's guardrails and sandbox
  (L08, L09), which are what actually decide whether code runs.
- **Zip-slip and bombs:** §5.7 checks run before anything leaves staging.
- **Persistent injection:** skill instructions are prompt text that reloads in every session;
  agent writes after untrusted content, knowledge or attachment content ask (§5.5, work#15); global
  writes by agents always ask; provenance and `tainted` are stored per version and shown in the
  version list.
- **Repository hygiene:** materialised folders are excluded through `.git/info/exclude` and removed
  when no CLI process uses them; Koda never writes home-directory skill folders.
- Skill files are read through blobs, never from arbitrary paths; `read_skill_file` paths are
  matched against the version's manifest.

## 8. Performance

| Operation              | Budget (p95)        | Technique                                                            |
| ---------------------- | ------------------- | -------------------------------------------------------------------- |
| Index assembly per run | 5 ms for 600 skills | current-version rows cached in memory, invalidated by `skills` topic |
| `skills.list` (all)    | 25 ms               | one query, no instructions bodies (loaded by `skills.get`)           |
| Materialise 50 skills  | 150 ms              | verify blobs and copy independent bytes, parallel 8                  |
| Import stage of 20 MB  | 1 s                 | bounded archive reader with per-entry limits                         |

## 9. UI mapping

The drawer keeps unsaved fields and their original version when another window edits a skill. Reload discards the draft explicitly. New files upload on save. Both the drawer and import review display source as text before permitting trust (R360).

| Screen / store                                                       | Fed by                                                                      | UI change required                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills-store`                                                       | `skills.list`, create/update/delete/move/copy with optimistic update        | `newSkillId` removed; ids from the Core                                                                                                                                                                                                                                                                                                                                                                                                         |
| Skill library page, filters, side panel counts and "recently edited" | `skills.list`, `skills.usage`                                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Skill editor drawer                                                  | `skills.get`, `skills.update` (with `baseVersion`), files via uploads (L14) | new: "Changed outside Koda" with the folder and the time, "Keep as a new version" and "Discard changes" (`skills.resolveExternalEdit`, desktop only, R5598); version list with author and Restore; "Scripts disabled — Trust" banner (desktop only), whose dialog lists every file of the version (text in full, binaries with size and sha256, instructions as source) before "Trust" is enabled (§5.7); "Needs <tool>" chips when unavailable |
| Built-in read view                                                   | `skills.get`                                                                | —                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Editor Skills section switches                                       | `skills.setEnabled` or the Save bar patch (L10)                             | unavailable skills show "Needs <tool>"                                                                                                                                                                                                                                                                                                                                                                                                          |
| Library `⋯` menu                                                     | `skills.export`; header "Import"                                            | new: Export…, Import with review dialog                                                                                                                                                                                                                                                                                                                                                                                                         |
| Inbox                                                                | `skill.external_edit_detected`, `skill.write` approvals                     | new inbox kinds (L25); the item of an external edit opens the drawer of its skill                                                                                                                                                                                                                                                                                                                                                               |
| `ContextUsage.skills`, `deferred.skills`                             | L07 from §5.3                                                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Creation and templates (`seedSkills`)                                | `skills.create` for each own skill inside `agents.create`                   | —                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## 10. Acceptance criteria

All criteria run in the `node` Vitest project on `linux-ci` unless tagged otherwise (core#42).

1. A `SKILL.md` whose `name` does not match its folder, or whose description is shorter than 12
   chars, fails import with `import.invalid`.
2. Name rules: a global name equal to any agent skill name is `skill.name_taken`; two agents may own
   the same name.
3. The prompt index lists only available effective skills, own first, and defers past L07's budget
   with `skill_search` offered.
4. A skill whose required integration grant is `off` is excluded from the index and reported with
   `missingTools`.
5. `load_skill` returns instructions and the file manifest; `read_skill_file` with a path outside
   the manifest returns `skill.file_not_found`.
6. `create_skill` in an untainted run creates an own-scope untrusted skill; in a tainted run, and
   in an untainted run whose context received a knowledge snippet from an uploaded file, it
   creates a pending `skill.write` approval; `revise_skill` on a global skill always asks.
7. Saving creates version n+1; updating with an old `baseVersion` returns `db.conflict`; restore
   appends a copy.
8. A zip with `../x`, an absolute path, a symlink or a 200:1 entry is rejected and nothing is written
   outside staging.
9. An imported skill materialises only `SKILL.md` until `trustScripts`; a later agent-authored
   version that only adds `helper.txt` resets trust; a version saved by `skills.update` from a
   `device:` principal that changes any file leaves the skill untrusted, while the same edit from
   `local-desktop` keeps trust.
10. For a `claude-cli` process in a worktree (fake CLI), effective skills appear under
    `.claude/skills/koda-*`, the paths are in `.git/info/exclude`, `git status` is clean, and the
    folders are gone after the process exits.
11. Editing a materialised folder externally preserves it as `.external-<ts>`, rewrites a clean
    copy and raises an inbox item; accepting imports it as a tainted version with untrusted scripts.
12. Disabling a library skill for an agent removes it from that agent's next index only.
13. Copying a library skill to an agent creates `<name>-<agent>` and disables the original for that
    agent in one transaction.
14. Export then import round-trips frontmatter (including unknown keys), instructions and files
    byte for byte.
15. Built-ins are read-only (`skill.built_in_read_only`) and a changed bundle at boot adds a version.
16. Two concurrent fake-CLI sessions of one agent in its output folder share one materialised
    folder per skill; when the first process exits the folder stays and is unchanged, and it is
    removed when the second exits; after a simulated Core crash, boot removes it.
17. Session A (fake CLI) edits `SKILL.md` of a materialised folder in place; session B starting a
    CLI process on the same root gets the stored version, the edit is preserved as
    `.external-<ts>`, one `skill.external_edit_detected` is emitted, and session A is tainted; the
    same edit made between two turns of A is detected at A's next turn start (work3#9).
18. `create_skill { scope: 'global' }` from an untainted run creates a `skill.write` approval with
    flag `global`; approved, the skill is global and untrusted.
19. An external-instruction run's `create_skill` asks even in `full-access` with an "Always allow"
    rule; approved, the skill is `tainted = 1` with scripts untrusted.
20. A host run with the link down gets `status: 'deferred'` from `revise_skill`; at reconnect one
    version is created (two replays of the same `callId` create one). A deferred `create_skill`
    recorded by a tainted or external-instruction host run asks (`skill.write` approval with the
    recorded taint sources) and the approved skill is `tainted = 1`, whatever the desktop-known
    taint of the run (R77).
21. External-instruction skills (§3.3): an external-instruction run of an agent with one own skill
    and one global skill has only the own skill in its index; `skill_search` does not return the
    global one; `load_skill` and `read_skill_file` on the global one fail `skill.not_available`;
    on a fake CLI adapter only the own skill is materialised, under
    `<outputDir>/external/<cnv_id>/`.
22. Write limits (§5.5): the 11th skill write of one run and the 51st of one agent in one day
    (fake clock) fail with `skill.limit_reached` and create nothing; the next day's first write succeeds.
23. Pruning (§5.4): saving version 101 prunes the oldest version except version 1 and releases the
    blob refs only it held; version 1 stays readable.
24. Same-named skills on one root (§5.6): two agents with own skills named `report` start fake-CLI
    processes on one root; the second gets no `koda-report` folder of its own, the first's folder is
    unchanged, and the second's chat shows `skills.materialize_failed`.
25. Copies (§4.2): `skills.copy` at `local-desktop` of an imported untrusted skill creates an
    untrusted copy with `author = import` and the source's `tainted`; copying a trusted skill
    keeps it trusted at `local-desktop` and makes it untrusted from a `device:` principal; an agent
    duplicate and a template's "Use" carry the same values.
26. Trust review (§5.7): the import review of a skill holding `SKILL.md` with an HTML comment,
    `helper.txt` and a PNG shows the comment in the source text, the full text of `helper.txt` and
    the PNG's size and sha256; `skills.importStage({ path })` returns `import.invalid` and a valid
    grant stages the zip.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L09 (`skill_external_edit` taint source, L09 §5.15; `skill.write` asks
always for `scope = 'global'` and in external-instruction runs, L09 §5.2 step 16), L24b
(`home.skills.write` and the deferral of skill writes while the link is down, L24b §5.19; the
recorded caller provenance of a deferred write, L24b §5.19, round 6), L08
(`create_skill { scope }` and `status: 'deferred'`, L08 §5.10). Open:

- **L05 M6 spike**: the working root per runtime and the skill directory each CLI reads (§5.6
  materialises into them); tracked in L05 §11 (M6 spike). Owner: L05 (M6 lead).

### Contracts (coordinator, at the owning milestone)

- Views (R18): `Skill` gains `version`, `scriptsTrusted`, `available`, `missingTools`.
- Review 06: `skills.importStage` input `{ grant }` instead of `{ path }`, error
  `path.grant_invalid`; `SkillImportReview` file entries carry `text` (text files) or
  `{ sizeBytes, sha256 }` (binaries) and instructions as source text.
