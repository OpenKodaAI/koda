# L10 — Agents

## 1. Purpose and scope

An agent is a named teammate: identity, mascot, brain (model, effort, fallback, sampling), instructions,
tool grants, permissions, storage settings, per-agent limits and its own collections (memory,
knowledge, skills, routines, artifacts). This document owns the agent record and its lifecycle:
create (with a persisted creation draft and server-side validation), update, duplicate, pause,
archive, delete with cascade, templates, export and import, the onboarding starter team, the
derivation of every field of the `Agent` view (mood, activity, `workingCount`, `contextUsage`,
`stats`, `recentActivity`), the workspace lead agent (§5.11) and storage accounting
(`AgentStorage`).

Not covered here (referenced): memory entries (L11), skills and `disabledSkills` (L12), knowledge
items (L13), artifacts and blobs (L14), routines (L18), what permissions, grants and audience allow
(L09), budgets of any scope, the per-agent daily budget included (L09 §5.13, R3), run states and
queues (L06), context accounting (L07), model profiles and fallback triggers (L04), the usage
ledger and the token and cost fields of `AgentStats` (L21 §5.9.10).

Screens served: `/agents` (grid and Templates tab), `/agents/new`, `/agents/:agentId` (every editor
section), the Agent Home panel, `/welcome` step 1, every mascot avatar in the app (live mood).

## 2. Data model

All tables live in `koda.db` (L02). IDs and times follow L00 §4.1. `rev` is an optimistic-concurrency
counter bumped on every write.

**`agents`**

| Column                                                      | Type    | Null | Default       | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ------- | ---- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                        | TEXT PK | no   |               | `agt_<ulid>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `name`                                                      | TEXT    | no   |               | 1–32 chars, trimmed, NFC                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `name_key`                                                  | TEXT    | no   |               | lower-case, accents folded; UNIQUE among rows where `state != 'deleting'` (partial unique index `ux_agents_name_key`)                                                                                                                                                                                                                                                                                                                                                             |
| `role`                                                      | TEXT    | no   |               | 1–40 chars                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `description`                                               | TEXT    | no   | `''`          | 0–280 chars                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `mascot_seed`                                               | TEXT    | no   |               | 1–64 chars `[a-z0-9-]`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mascot_shape`                                              | TEXT    | no   |               | `MascotShape` enum (CHECK)                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `mascot_hue`                                                | TEXT    | no   |               | `MascotHue` enum (CHECK)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `mascot_accessory`                                          | TEXT    | no   | `'none'`      | `MascotAccessory` enum (CHECK)                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `provider_id`                                               | TEXT    | yes  |               | `prv_…` connection (L04); null = no model chosen yet                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `model_id`                                                  | TEXT    | yes  |               | model profile id (L04)                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `effort`                                                    | TEXT    | no   | `'medium'`    | L04 §2.6 `EffortLevel` (`none` \| `minimal` \| `low` \| `medium` \| `high` \| `xhigh` \| `max` \| `ultra`), stored as chosen; L04 maps/rounds per model                                                                                                                                                                                                                                                                                                                           |
| `fallback_provider_id`                                      | TEXT    | yes  |               |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `fallback_model_id`                                         | TEXT    | yes  |               | must differ from (`provider_id`,`model_id`); when the hop crosses a billing or provider boundary L04 §5.9 decides whether it may happen                                                                                                                                                                                                                                                                                                                                           |
| `fallback_allow_crossing`                                   | INTEGER | no   | 0             | consent for a crossing fallback hop (L04 §5.9, work#13); set only by `local-desktop`                                                                                                                                                                                                                                                                                                                                                                                              |
| `credential_id`                                             | TEXT    | yes  |               | `crd_…` (L04) pinned for this agent; NULL = the connection's default credential. Never dangles: removing a pinned credential fails `provider.in_use` unless forced, which clears the pin (L04 §5.2)                                                                                                                                                                                                                                                                               |
| `temperature`                                               | REAL    | yes  | NULL          | NULL = provider default; 0.0–2.0                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `max_output_tokens`                                         | INTEGER | yes  | NULL          | NULL = model default capped at 16 000; 256–model max                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `compact_policy`                                            | TEXT    | no   | `'auto'`      | `auto` \| `off` (L07 owns the threshold; a conversation may override it with a fraction, L06 `auto_compact`)                                                                                                                                                                                                                                                                                                                                                                      |
| `instructions_version`                                      | INTEGER | no   | 1             | FK-like pointer into `agent_instruction_versions`                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `memory_enabled`                                            | INTEGER | no   | 1             | L11                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `external_memory`                                           | TEXT    | no   | `'off'`       | `off` \| `pinned` \| `pinned-and-recall`: what of this agent's memory a run whose instruction comes from outside may see (L11 §5.5); set only by `local-desktop` after the statement `agents.external_memory_risk`; covered by `perm_mac`                                                                                                                                                                                                                                         |
| `external_knowledge`                                        | INTEGER | no   | 0             | 1 = runs whose instruction comes from outside may search and receive this agent's knowledge (L13 §3.3); `local-desktop` only, after the statement `agents.external_knowledge_risk`; covered by `perm_mac`                                                                                                                                                                                                                                                                         |
| `external_runtime_acks`                                     | TEXT    | no   | `'[]'`        | JSON `[{ runtime, targetKey, rows: [{ key, letter }] }]`: the CLI-runtime rows (`approval`, `scope`, `denylist` of L05 §5.9 whose letter is `A` or `N`) the owner accepted as not enforced for runs whose instruction comes from outside, per runtime and execution target (§5.5.1, L09 §5.6.1); coverage follows L05 §2.5's order; set only by `local-desktop` after the statement `agents.external_runtime_scope_risk`; covered by `perm_mac`; default and narrowest value `[]` |
| `knowledge_auto_inject`                                     | INTEGER | no   | 1             | L13 §5.6                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `perm_mode`                                                 | TEXT    | no   | `'ask'`       | `PermissionMode`; meaning in L09; set at create from the Settings `permissionMode` (L26, default `ask`); `ask` is also its covered default (below)                                                                                                                                                                                                                                                                                                                                |
| `perm_send` / `perm_spend` / `perm_delete` / `perm_publish` | INTEGER | no   | 0             | L09 §5.5                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `perm_audience`                                             | TEXT    | no   | `'only-me'`   | L09 §5.6 owns what each value accepts                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `perm_mac`                                                  | TEXT    | no   | `'unsigned'`  | row MAC (L03 §5.14; its per-row version `ver` is embedded in the value) over the `perm_*` columns, `external_memory`, `external_knowledge`, `external_runtime_acks` and `fallback_allow_crossing`; `unsigned` only for a row written by a sealing step (seed, import, foreign restore, vault reset) or inserted at the defaults while locked (L03 §5.14); never signed as found (R74, below)                                                                                      |
| `browser_profile`                                           | TEXT    | no   | `'own'`       | `shared` \| `own` \| `bpr_…` (L23); `own` so one take-over sign-in never serves every agent (edge#19)                                                                                                                                                                                                                                                                                                                                                                             |
| `output_dir`                                                | TEXT    | no   |               | absolute path, `~` expanded                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `restrict_to_output_dir`                                    | INTEGER | no   | 1             |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `storage_limit_bytes`                                       | INTEGER | yes  | 5 368 709 120 | NULL = unlimited; else 104 857 600 – 1 099 511 627 776 (100 MiB – 1 TiB, L02 §5.12). Default 5 GiB, as the UI's `defaultStorage`, so a runaway agent cannot fill the disk unnoticed                                                                                                                                                                                                                                                                                               |
| `cache_cleared_at`                                          | INTEGER | yes  |               |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `task_limit`                                                | INTEGER | no   | 2             | concurrent runs in state `running`, 1–8; waiting states release the slot (enforced by L06, hold `agent-busy`)                                                                                                                                                                                                                                                                                                                                                                     |
| `max_steps_per_run`                                         | INTEGER | no   | 60            | 5–500 (enforced by L09 §5.12)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `max_run_minutes`                                           | INTEGER | no   | 30            | 1–240; the effective wall-time limit of a run is the minimum of this, the automation's `max_run_seconds` (L18) and L09 §5.14's cap                                                                                                                                                                                                                                                                                                                                                |
| `state`                                                     | TEXT    | no   | `'active'`    | `active` \| `paused` \| `archived` \| `deleting`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `state_before_archive`                                      | TEXT    | yes  |               | `active` \| `paused`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `origin`                                                    | TEXT    | no   | `'created'`   | `created` \| `duplicated` \| `template` \| `starter` \| `imported`                                                                                                                                                                                                                                                                                                                                                                                                                |
| `origin_ref`                                                | TEXT    | yes  |               | source agent, template or import id                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `sort_key`                                                  | INTEGER | no   |               | team order; new agents get max+1                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `rev`                                                       | INTEGER | no   | 1             |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `created_at` / `updated_at`                                 | INTEGER | no   |               |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Indexes: `ux_agents_name_key` (partial), `ix_agents_state_sort (state, sort_key)`.

**Covered columns and their defaults** (the `COVERED_ROWS` entry `agents` of L03 §5.14, kind
`default`, key `id`; L03 §5.14 lifecycle). `perm_mac` covers `perm_mode` (`ask`),
`perm_send`, `perm_spend`, `perm_delete`, `perm_publish` (0), `perm_audience` (`only-me`),
`external_memory` (`off`), `external_knowledge` (0), `external_runtime_acks` (`[]`),
`fallback_allow_crossing` (0) bound to `fallback_model_id`, and the file scope the row grants.
The signed `output_dir` is an absolute path. Before vault setup, while locked, or after a failed
signature the effective default is `<OS home>/Koda/agents/recovered-<SHA-256 of agent ID>`.
It is independent of editable names and settings. The data directory itself is forbidden by §5.5.
Files stay where they were and the user can select the original directory again after review.
Choosing a different output folder requires an unlocked vault. The same rule applies to
restoring a removed extra while a locked overlay is active. The other covered scope columns are
`restrict_to_output_dir` (1; 1 is the narrower) and `extra_dirs` (`[]`), the agent's
`agent_extra_dirs` rows as one derived value `[{ path, access }]` ordered by path (narrower: the
folders in both, each with the lesser access). An extra folder added or an access raised, or the
restriction lifted, while the vault is locked fails `vault.locked`; removing a folder while locked
goes to the overlay. A database signed before this rule changed the canonical bytes fails its
agents' MACs once (development databases only; L03 §5.14 legacy note). Rules (R74,
core4#1, #2; L03 §5.14 owns the mechanism):

- **Never signed as found.** The insert transaction captures the covered bytes of a new agent.
  The signer checks them again in its own transaction. Editing a covered field of an existing
  agent requires that its previous signature still verifies when the write lock is held. At unlock, a row whose `perm_mac` is `unsigned`, or whose MAC fails,
  has every covered column set to the
  narrower of its found value and the default above, and is then signed at a new version; the reset
  is reported (`row_mac.invalid`, inbox `integrity_failed`, L25) and written to the audit log. A row
  is never blessed with the values it was found with.
- **Freshness.** The MAC covers the row's version (`ver`, embedded in `perm_mac`, L03 §5.14 "MAC");
  a row whose version is lower than the one recorded in `guardrail_state.row_versions` fails, so
  copying back an older valid row (a wider mode the user later lowered) does not verify.
- **Writes while locked.** Every write of a covered column goes through this module's commands,
  which advance the guardrail epoch and recompute the MAC in the same transaction: the command first
  awaits `vault.prepareCovered(changes)` and then signs inside its `db.write` with
  `vault.rowMac(…, tx, ticket)` (L03 §3.1, §5.14 write protocol; a stale ticket fails `db.conflict`
  and the command's retry succeeds). While the vault
  is not unlocked a widening write fails `vault.locked` and changes nothing; a narrowing (lowering
  the mode, turning a flag off) never touches the row: it is written to L03's overlay
  `guardrail_narrowings`, applies at once and is merged and signed at the first cache build while
  unlocked; an agent created at the defaults is inserted `unsigned` and signed at unlock with a
  `debug` report only (L03 §5.14 item 1). Deleting an agent while a signed delete is not possible (vault
  not unlocked, or main does not answer the anchor call) writes L03's revocation overlay (`col =
'*'`, `value = "revoked"`, L03 §5.14 item 1) and never fails `vault.locked`; removing an
  `external_runtime_acks` entry is a narrowing and takes the overlay path above. A create (`agents.create`, `onboarding.createTeam`,
  `agents.importCommit`) or an `agents.duplicate` whose covered columns would be above the defaults
  (a duplicate of a `full-access` agent, a desktop form with widened permissions) fails
  `vault.locked` while the vault is not unlocked and writes nothing; at the defaults it proceeds as
  above. Import and onboarding always write the defaults, so only `agents.create` and
  `agents.duplicate` can meet this case.
- Seeded rows are written at the defaults and rows of a data import (`storage.import`) at the narrower of the archive's value
  and the default (L02 §5.10), both `unsigned` under the sealing step, so the first unlock's reset
  (L03's reset case) changes nothing a user chose.

The agent's Limits section uses `guardrails.setBudget` to edit its `agent-day` row in L09's
budget table (L09 §5.13, R3, work#2). The agent row holds no budget field.
Agents carry no environment variables; if they ever do, they are plain values only (L03 §5.5).

**`agent_instruction_versions`** — `agent_id` TEXT FK→agents ON DELETE CASCADE, `version` INTEGER,
`text` TEXT (20–50 000 chars), `author` TEXT (`user` \| `import` \| `template`), `created_at`
INTEGER. PK (`agent_id`,`version`). The newest 50 versions are kept; the first version is always
kept. There is no `agent` author: no tool changes an agent's instructions (L08 §5.10, §7).

**Tool grants** are not stored here: `integration_grants` (L16 §2) holds `access` and `ask_first`
per (integration, agent) and is the source of `Agent.tools` (`requiresApproval` = `ask_first`).
L10 writes it through L16's port inside its own transactions (create, update, duplicate, import,
starter team). What a grant allows is L09's.

R792. Reserve the new agent id before preparing integration changes. Use one
anchor reservation for all changes in the writer, including a permission patch
or a duplicated agent-day budget. Recheck the source grant and its specific
account links before duplicating. The copy cannot inherit access to an unrelated
default account or replace the agent of a single-agent bridge. Missing rows are
off, including grants requested in an imported package.

R1270. Inject the live integration policy into the agent service. The same
grant port supplies validation, edits, views and transfers. A restored package
cannot borrow a grant or account link from its source. Before the deletion
cascade removes signed rows, collect affected integration IDs for the change
feed. Recovery repeats the same transaction after an interrupted delete.

R2210. Creating, editing or copying an agent updates the integration detail and
the agent's tools together, without an extra agent revision. Each changed
integration invalidates its detail and the tool inventory. Deleting an agent
retires even an explicitly disabled grant. Both transports expose these
effects through the same public reads and change topics.

**`agent_extra_dirs`** — `agent_id` FK CASCADE, `path` TEXT (absolute, realpath at save), `access`
(`read`\|`write`), `added_at`. PK (`agent_id`,`path`). Max 20 per agent.

**Storage counters** live in L02's `agent_storage_usage` (`agent_id` PK, one `*_bytes` column per
category, `status`, `recounted_at`, L02 §5.12); this document defines what each category counts
(§5.7) and computes `status` (`ok`/`near`/`full`) from the counters and the limit (§4.4).

**`agent_activity`** (projection of domain events, §5.6) — `id` TEXT PK (`evt_` of the source
event; `<evt_>:<stepId>` for tool rows), `agent_id` FK CASCADE, `at` INTEGER, `kind` TEXT (`message`\|`task`\|`routine`\|`memory`\|
`error`\|`tool`), `key` TEXT, `params` TEXT JSON, `ref_type` TEXT NULL, `ref_id` TEXT NULL.
Index `(agent_id, at DESC)`. Retention: newest 500 per agent and 90 days.

**`agent_templates`** — `id` `tpl_<ulid>`, `name` (1–48), `name_key` UNIQUE among non-deleted
(partial unique index), `role`, `description` (default `''`), mascot columns as in `agents`,
`provider_id` NULL, `model_id` NULL, `effort` (`EffortLevel`, default `'medium'`), `instructions`,
`tools` TEXT JSON (`AgentToolGrant[]`, default `'[]'`), `library_skills` TEXT JSON (names, default
`'[]'`), `saved_at`, `deleted_at` NULL; every other column NOT NULL. **`agent_template_skills`** —
`template_id` FK CASCADE, `name`, `title`, `description` (default `''`), `instructions`, `files`
TEXT JSON (`{path, blobId, sizeBytes}`, default `'[]'`), `tools` JSON (default `'[]'`),
`provenance` JSON (nullable, stores author, taint, script trust and extra frontmatter). Missing
provenance grants no trust. PK
(`template_id`, `name`). Template skills hold a snapshot so "Use" works after the source agent is gone; their blobs
hold a `template_skill` reference (L14 §2).

**`agent_drafts`** — `id` `drf_<ulid>`, `client_id` TEXT (device or window), `step` TEXT, `form` TEXT
JSON (`CreationForm`), `updated_at`. One open draft per client (UNIQUE index on `client_id`);
expire after 7 days. The stored `client_id` is the caller's principal (`local-desktop` or
`device:<id>`), not the per-window client id of L01 §3.1: that id changes on every reload, and the
Create page resumes the open draft on entry (§9).

**`onboarding_created_agents`** — `onboarding_run` TEXT (the `onboarding.createTeam` idempotency
key), `starter_id` TEXT, `agent_id` TEXT FK→agents ON DELETE CASCADE. PK (`onboarding_run`,
`starter_id`). Lets a repeated `createTeam` in the same onboarding run archive starters the user
deselected (§5.10).

**`agent_imports`** — `id` `imp_<ulid>`, `client_id` TEXT, `job_id` TEXT NULL, `staging_dir` TEXT, `manifest` TEXT JSON, `review` TEXT JSON,
`state` (`staged`\|`committed`\|`discarded`\|`expired`), `created_at`, `expires_at` (+1 h).

The one-hour deadline applies to open reviews. Before the routine tables existed (M7), a committed row
retained only `{agentId, routines}` in its manifest, with each routine `enabled: false` and
`pausedReason: 'import'`. The client binding, job, path and review text are cleared. Only portable
trigger fields survive. No scheduler reads these rows. Duplicating an agent copies these definitions
disabled. Deletion removes them in the final transaction. L18 adopts them with fresh ids and
requires local review before activation (R277). The automations module does it in
the transaction of the import, and at its start for what an earlier version left, because a migration
is SQL only (ADR 0004) and cannot parse a schedule or take an id.
It parses each committed manifest with Zod and the cron parser and inserts paused `rtn_` rows (L18
§5.15 "Adopted imports"). It then deletes the manifest it consumed, so a second start finds nothing.
A trigger it cannot use stays in the import report. From then on import and duplicate write routine
rows directly (R4120).

The Core keeps a private copy of each review and the prepared writes for its verified skills.
List reviews in ascending creation time and id, for the same local client only. The optional
job id limits an archive import to its own reviews. Opening a review cannot change the
staged values. A different client, an expired deadline, a modified review row or a second
commit fails with `import.expired`. The hourly sweep and boot expire abandoned reviews.
The importer's prepared references and its workspace reservation end with the review.

**`agent_tombstones`** — `id` (former `agt_`), `name`, `mascot` JSON, `deleted_at`. Kept forever so
channel messages, ledger rows and events can still name a deleted agent.

## 3. Contract

Principal rules per L00 §4.2. "remote-with-approval" means a paired device may call it and the call
waits for a `remote_call` approval answerable at `local-desktop`, or on the device itself only with
the per-device biometric opt-in (R30, L09, L24).

### 3.1 Queries

M4 adds local-only `agents.importReviews({ jobId?, cursor?, limit? })`. It returns a page of staged
`ImportReview` entries (default 20, at most 100), filtered by the authenticated client, expiration
time and optional import job. Order by creation time then import ID. A job snapshot never contains
review material. `fromArchive` is strictly an internal storage call. Supplying that property over
RPC fails with `import.invalid` before staging, even if accompanied by a valid grant (R244–245).

| Name                         | Input                                                                   | Output                                                  | Principal      | Errors            |
| ---------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------- | -------------- | ----------------- |
| `agents.list`                | `{ state?: 'active'\|'archived' = 'active', cursor?, limit≤200 = 200 }` | page of `AgentSummary`                                  | remote-allowed | —                 |
| `agents.get`                 | `{ id }`                                                                | `Agent`                                                 | remote-allowed | `agent.not_found` |
| `agents.activity`            | `{ id, cursor?, limit≤100 = 50 }`                                       | page of `AgentActivity`                                 | remote-allowed | `agent.not_found` |
| `agents.instructionVersions` | `{ id }`                                                                | `{ version, author, createdAt, text }[]`                | remote-allowed | `agent.not_found` |
| `agents.storage`             | `{ id, recount?: boolean }`                                             | `AgentStorage`                                          | remote-allowed | `agent.not_found` |
| `agents.templates`           | `{}`                                                                    | `AgentTemplate[]` newest first (≤200)                   | remote-allowed | —                 |
| `agents.validate`            | `{ step: CreationStep \| 'all', form: CreationForm, ignoreId? }`        | `{ errors: StepErrors }`                                | remote-allowed | —                 |
| `agents.draft`               | `{}`                                                                    | `{ id, step, form } \| null` (this client's open draft) | remote-allowed | —                 |
| `onboarding.starterTeam`     | `{}`                                                                    | `StarterAgent[]`                                        | local-only     | —                 |

`AgentSummary` = `Agent` without `memory`, `knowledge`, `skills`, `routines`, `artifacts`,
`recentActivity`, `instructions`, plus `counts: { memory, knowledge, skills, routines, artifacts }`.
Grid, sidebar, mentions and pickers use it.

### 3.2 Commands

| Name                                               | Input                                                                                                                                                                                                                                                                                                                                                                                                                                    | Output                                             | Principal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Errors                                                                                                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents.saveDraft`                                 | `{ id?, step, form }`                                                                                                                                                                                                                                                                                                                                                                                                                    | `{ id }`                                           | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `agent.invalid` (shape only)                                                                                                                      |
| `agents.discardDraft`                              | `{ id }`                                                                                                                                                                                                                                                                                                                                                                                                                                 | ok                                                 | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | —                                                                                                                                                 |
| `agents.create`                                    | `{ form, draftId?, saveAsTemplate?: { name } }`, idempotencyKey                                                                                                                                                                                                                                                                                                                                                                          | `Agent`                                            | remote-with-approval                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `agent.invalid`, `agent.name_taken`, `agent.limit_reached`, `template.name_taken`, `vault.locked` (§2)                                            |
| `agents.update`                                    | `{ id, rev, patch: AgentPatch }`                                                                                                                                                                                                                                                                                                                                                                                                         | `Agent`                                            | remote-allowed; `accessFor` (L01 §3.2): **local-only** when the patch widens access (raises `permissions.mode`, turns a `can*` flag on, widens `audience`, widens a tool grant or clears its ask-first; L09 §3.2), and when it moves a fallback whose `fallbackAllowCrossing` is on to a model across a crossing boundary from the stored fallback (the consent was given for that model; L04 §5.9, §7) unless the same patch turns the consent off; remote-with-approval when it touches `extraDirs`, `restrictToOutputDir`, `outputDir`, `browserProfile` or limits, or when it changes `providerId`, `modelId` or `credentialId` so that going from the agent's current model and credential to the new ones is a _crossing_ hop by L04 §5.9 (another connection, or from a subscription or local source to a billed one; L04 §7) | `agent.not_found`, `db.conflict`, `agent.invalid`, `agent.name_taken`, `storage.invalid_dir`, `folder.untrusted`, `rpc.forbidden`, `vault.locked` |
| `agents.restoreInstructions`                       | `{ id, version }`                                                                                                                                                                                                                                                                                                                                                                                                                        | `Agent`                                            | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `agent.not_found`, `agent.version_not_found`                                                                                                      |
| `agents.duplicate`                                 | `{ id, name? }`                                                                                                                                                                                                                                                                                                                                                                                                                          | `Agent`                                            | remote-with-approval                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `agent.not_found`, `agent.limit_reached`, `vault.locked` (§2)                                                                                     |
| `agents.pause` / `agents.resume`                   | `{ id }`                                                                                                                                                                                                                                                                                                                                                                                                                                 | `Agent`                                            | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `agent.not_found`, `agent.invalid_transition`                                                                                                     |
| `agents.archive`                                   | `{ id, cancelRuns?: boolean }`                                                                                                                                                                                                                                                                                                                                                                                                           | `Agent`                                            | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `agent.busy` (active runs and no `cancelRuns`), `agent.is_lead` (§5.11)                                                                           |
| `agents.unarchive`                                 | `{ id }`                                                                                                                                                                                                                                                                                                                                                                                                                                 | `Agent`                                            | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `agent.limit_reached`, `agent.invalid_transition`                                                                                                 |
| `agents.delete`                                    | `{ id, confirmName }`                                                                                                                                                                                                                                                                                                                                                                                                                    | ok                                                 | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `agent.confirm_mismatch`, `agent.not_found`, `agent.is_lead` (§5.11)                                                                              |
| `agents.reorder`                                   | `{ ids: ID[] }` (exactly the non-archived agents, in the new order; anything else is `agent.invalid`)                                                                                                                                                                                                                                                                                                                                    | ok                                                 | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `agent.invalid`                                                                                                                                   |
| `agents.saveTemplate`                              | `{ source: { agentId } \| { form }, name }`                                                                                                                                                                                                                                                                                                                                                                                              | `AgentTemplate`                                    | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `template.limit_reached`, `template.name_taken`                                                                                                   |
| `agents.renameTemplate`                            | `{ id, name }`                                                                                                                                                                                                                                                                                                                                                                                                                           | `AgentTemplate`                                    | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `template.not_found`, `template.name_taken`                                                                                                       |
| `agents.deleteTemplate` / `agents.restoreTemplate` | `{ id }`                                                                                                                                                                                                                                                                                                                                                                                                                                 | ok                                                 | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `template.not_found`, `template.limit_reached` (restore)                                                                                          |
| `agents.export`                                    | `{ id, include: { memory: boolean = false, knowledgeFiles: boolean = false } }`                                                                                                                                                                                                                                                                                                                                                          | `{ path }` (folder written via main's save dialog) | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `export.cancelled`, `export.write_failed`                                                                                                         |
| `agents.importStage`                               | `{ grant }`: a path grant (L03 §5.8) for the folder or `.zip` the user picked (the Core opens main's dialog with `os.pickFolder`/`os.pickFiles` and mints the grant itself) or dropped; a plain path is not accepted. Or `{ fromArchive: { path, agentId, include: { memory, knowledgeFiles, conversations } } }`, accepted only through the internal port L02's `storage.importAgents` calls (§5.9); over RPC it fails `import.invalid` | `ImportReview`                                     | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `import.invalid`, `import.unsafe_path`, `import.too_large`, `import.version_unsupported`, `path.grant_invalid`                                    |
| `agents.importCommit`                              | `{ importId, name, acceptSkills: string[], trustScripts: string[], acceptMemory: 'all'·'none'·string[], pinMemory: string[] }` (memory ids are the staged entries' indexes)                                                                                                                                                                                                                                                              | `Agent`                                            | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `import.expired`, `agent.name_taken`, `agent.limit_reached`                                                                                       |
| `agents.importDiscard`                             | `{ importId }`                                                                                                                                                                                                                                                                                                                                                                                                                           | ok                                                 | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | —                                                                                                                                                 |
| `onboarding.createTeam`                            | `{ starters: { id, name, role }[] (1–6, distinct ids), providerId?, modelId? }`, `idempotencyKey` required (the onboarding run id, §5.10)                                                                                                                                                                                                                                                                                                | `Agent[]`                                          | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `agent.invalid`, `agent.name_taken`, `agent.busy`                                                                                                 |

Error codes defined here beyond the `agent.*` and `template.*` codes of the table: `storage.invalid_dir`
(not retryable): an `outputDir` or `extraDirs` path fails §5.5's checks (`agents.update`; L13
`knowledge.addFolder` uses it for its folder).

`AgentPatch` is a partial of the editable fields of the view (`name`, `role`, `description`,
`mascot`, `providerId`, `modelId`, `credentialId`, `effort`, `fallbackModelId`, `fallbackAllowCrossing`, `temperature`,
`maxOutputTokens`, `autoCompact`, `instructions`, `memoryEnabled`, `knowledgeAutoInject`, `tools`, `externalRuntimeAcks` (§5.5.1),
`disabledSkills`, `permissions` (including `browserProfile`),
`storage.{limitBytes,outputDir,restrictToOutputDir,extraDirs}`, `limits.{taskLimit,maxSteps,
maxRunMinutes}`). The daily budget is not part of the patch; the Limits section writes it with L09's
budget command. A patch is applied in one transaction; `instructions` creates a new version only if
the text changed; `disabledSkills` is forwarded to L12 inside the same transaction. A principal that
is not `local-desktop` sending a widening patch (turning `fallbackAllowCrossing` on counts as
widening, L04 §3, and so does raising `externalMemory` above `off`, turning `externalKnowledge` on or adding
to `externalRuntimeAcks`) gets `rpc.forbidden` and nothing is written.

An update advances the agent revision once, including when the patch changes several
library choices. Changes to the same list through the skill library advance the affected
agent revisions in the library transaction (L12 §5.9). A stale form must reload after
`db.conflict` before it can replace the list (R519).

### 3.3 Streams

| Name          | Input             | Items                                                                              | Principal      |
| ------------- | ----------------- | ---------------------------------------------------------------------------------- | -------------- |
| `agents.live` | `{ after?: seq }` | `{ seq, agentId, mood, activity: MessageRef \| null, workingCount, contextUsage }` | remote-allowed |

Emitted only on change, coalesced to at most one item per agent per 250 ms. On subscribe the Core
sends the current state of every non-archived agent first. The run-derived fields are read from
L06's `runs.liveFacts`. Feeds `shared/agents/live-store`.

M3 as built (`core/agents/live`): `after` is accepted and ignored (the stream keeps no history, the
first items are always the current state). A remote principal receives `activity` without params
(conversation titles and tool targets stay on this computer, as on `status.watch`); streams are
capped as L22 §5.7 caps `status.watch` (16, 8 per principal, 4 reserved for this computer;
`agents.too_many_subscribers`; adv-m3 #12). `contextUsage` is L07's `ContextUsage` entity of the
chosen session, `null` when L07 holds none for it (honest unknown; not a 0 ratio). Nothing runs
while no stream is open: the feed and `usage.recorded` handlers and the §5.6.1 mood timers
(`Clock.setTimer`) exist only between the first subscriber and the last. A failed run with no inbox
item (the producers are L25's, package A) counts as unread, so `error` lasts its 10 minutes.
`agent.activity.task` (task runs) arrives with L17; until then a task run reads `replying` or
`thinking`.

### 3.4 Domain events

L18 §2.6 is the single catalogue of persisted events (work#23). Names below are the catalogue's.

| Event                                              | Persisted     | Payload                 | Consumers                                         |
| -------------------------------------------------- | ------------- | ----------------------- | ------------------------------------------------- |
| `agent.created` / `agent.updated` (`fields[]`)     | yes           | `{ agentId }`           | `search` (L25), change feed                       |
| `agent.deleted`                                    | yes           | `{ agentId }`           | `search`, `triggers` (L18), L19 membership        |
| `agent.paused` / `agent.resumed`                   | yes           | `{ agentId }`           | L06 (`agent-paused` hold), L18 (skip occurrences) |
| `agent.archived` / `agent.unarchived`              | yes           | `{ agentId }`           | `search` (hide/show), L18                         |
| `agent.storage_status_changed` (`from`, `to`)      | yes           | `{ agentId, from, to }` | `inbox` (L25 storage kinds, R27)                  |
| `agent.output_dir_unavailable`                     | yes           | `{ agentId }`           | `inbox` (L25, R27)                                |
| `agent.instructions_changed` (`version`, `author`) | yes           | `{ agentId, version }`  | `search`, `activity`                              |
| `agent.imported`                                   | no (bus only) | ids                     | change feed                                       |

Change-feed topics: `agents`, `agent:<id>`, `templates`. Other modules read agents through `AgentDirectory` (get with the agent's own permission mode, list, lead, active ids, tombstone, the first agent created and every output folder; L06, L25, L26). Cascades to other modules (§5.4) and the
copy on duplicate (§5.3) are port calls made by this module, not event subscriptions.

Consumed: `run.started`, `run.completed`, `run.failed`, `run.cancelled`, `run.waiting`,
`run.resumed`, `run.held`, `approval.requested`, `approval.resolved`, `approval.expired` (L06/L09)
for mood, activity and counts; `task.status_changed` (L17); `automation.run_finished` for routines
(L18); `memory.written` (L11); `skill.created`/`skill.revised` with `author = agent` (L12) for the
activity feed. Tool rows of the activity feed are not events: §5.6.4 reads them from the run's session log.

### 3.5 Ports offered

`SearchSource.document('agent', agentId)` (L25 §2.1) returns `{ title: name, body: description +
the first 2 KB of the current instructions, keywords: role and its translated role key, hidden:
archived, updatedAt }`, or `null` once the agent is deleted.

## 4. State machines

### 4.1 Agent lifecycle

| From \ Event | `pause` (user) | `resume` (user) | `archive` (user) | `unarchive` (user)     | `delete` (user, local) | cascade done (system)          |
| ------------ | -------------- | --------------- | ---------------- | ---------------------- | ---------------------- | ------------------------------ |
| `active`     | `paused`       | —               | `archived`       | —                      | `deleting`             | —                              |
| `paused`     | —              | `active`        | `archived`       | —                      | `deleting`             | —                              |
| `archived`   | —              | —               | —                | `state_before_archive` | `deleting`             | —                              |
| `deleting`   | —              | —               | —                | —                      | —                      | row removed, tombstone written |

"—" returns `agent.invalid_transition`. Effects:

- **paused**: no new run starts for the agent; runs queued or requested while paused (messages,
  delegation, task assignment) are held with reason `agent-paused` (L06) and start on resume. Runs
  already `running` finish. Routines and automations targeting the agent keep their schedule, but
  an occurrence that falls while the agent is paused creates no run: L18 records it as
  `skipped (agent-paused)` (L18 §4.2, work#4), so nothing piles up for replay on resume. An
  automation installed on a host gets desired state `paused` (agent paused) through L24b's
  reconcile (R78, L18 §5.13.4): the host stops firing it as soon as it reconciles, and resume sets
  it back. Mood `sleeping`.
- **archived**: requires zero active runs, or `cancelRuns: true`, which cancels them (L06 cancel).
  For archive, active means every non-terminal state from L06 §4.1, including queued, held,
  paused and interrupted work. Cancellation, including pending decisions, and the agent state
  commit in one transaction (ADR 0016). Refused with `agent.is_lead` for the workspace lead
  while another non-archived agent exists (§5.11). **No run of any kind starts for an archived agent** (work3#8); every path that would
  start one refuses with `agent.archived`: sending to its DM (L06), task start, assignment and lead
  routing (L17 §4.3), channel routing, assignment, mention and `delegate` (L19 §5.1), and
  automations and routines, which are paused with reason `agent-archived` and restored on unarchive
  to the state they had before (L18 §4.1); installed on a host, they get desired state `paused`
  (`agent-archived`) through the reconcile, which the host applies at its next link, and unarchive
  restores the desired state they had (R78; nothing is uninstalled, so nothing needs re-installing).
  Archived agents disappear from the grid, sidebar,
  pickers and mentions. Data is untouched. Archived agents do not count toward the 200 limit.
- **deleting**: see §5.4. The state is set first, in its own transaction, so a crash resumes the
  cascade at boot.

### 4.2 Creation draft

The creation page re-reads its private draft on entry after any earlier draft writes from
that window settle. A cached null, a previously saved version or a consumed draft cannot
answer the request. Draft writes publish no shared feed entry. The UI saves a changed form
after one second of inactivity and only identifies that revision as saved once acknowledged.
An untouched page never replaces the draft. Creation includes the latest acknowledged draft id,
even if a save was in flight at the time the user submitted.

| From \ Event | `saveDraft` | `create` ok | `discardDraft` | 7 days idle (system) |
| ------------ | ----------- | ----------- | -------------- | -------------------- |
| none         | `open`      | —           | —              | —                    |
| `open`       | `open`      | removed     | removed        | removed              |

### 4.3 Import

| From \ Event | `importCommit`                    | `importDiscard` | 1 h elapsed (system)            |
| ------------ | --------------------------------- | --------------- | ------------------------------- |
| `staged`     | `committed` (staging dir removed) | `discarded`     | `expired` (staging dir removed) |

### 4.4 Storage status

Computed after every usage change: `ok` (< 80 % of limit or unlimited) → `near` (≥ 80 %) → `full`
(≥ 100 %), and back down by the same thresholds. Every transition emits
`agent.storage_status_changed`; L25 maps an upward one to its storage inbox kinds (R27): the
quota warning on reaching `near` (at most once per day) and the quota-exceeded item on reaching
`full` (once per crossing). L25 owns the kind names and coalescing.

## 5. Rules and limits

### 5.1 Validation (shared by renderer and Core)

Validation functions move from `features/agents/lib/creation.ts` into
`src/contracts/entities/agent-validation.ts` so the renderer and `agents.validate` run the same code. The Core re-validates every write.

| Field        | Rule                                                                                                             | Error key                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| name         | trimmed 1–32; unique case- and accent-insensitive among non-deleting agents                                      | `nameRequired`, `nameLong`, `nameTaken`        |
| role         | trimmed 1–40                                                                                                     | `roleRequired`, `roleLong`                     |
| description  | ≤ 280                                                                                                            | `descriptionLong`                              |
| model        | `modelId` exists in an enabled profile of a connected provider (create); may be null only via onboarding "later" | `modelRequired`, `modelUnavailable`            |
| fallback     | null, or an enabled model different from the primary                                                             | `fallbackSame`, `modelUnavailable`             |
| instructions | trimmed 20–50 000 chars                                                                                          | `instructionsShort`, `instructionsLong`        |
| mascot       | enums closed; seed `[a-z0-9-]{1,64}`                                                                             | `mascotInvalid`                                |
| tools        | each `integrationId` exists in the catalog (L16); at most one row per integration                                | `toolUnknown`                                  |
| outputDir    | §5.5                                                                                                             | `dirInvalid`, `dirForbidden`, `dirNotWritable` |
| limits       | ranges in §2                                                                                                     | `limitRange`                                   |

Workspace limits: 200 non-archived agents, 1 000 agents including archived.

### 5.2 Create

A file in `form.knowledge` may carry the same `readImages`, `ocrModelId` and
`transcribeMedia` options as `knowledge.addFiles` (R490). Creation with a model reader,
a named OCR model or transcription is local-only, including for a device with management
scope. Other creations retain the remote approval policy. The Core validates the reader
against the newly inserted agent inside the transaction. A failure rolls back both the
agent and its file claims.

One transaction: insert the agent, instruction version 1 (`author: user` or `template`), tool
grants, own skills (L12 `skills.createMany` port, scope `agent`), `disabledSkills`, knowledge items
from the form (L13 queues their ingestion after commit), the storage usage row, the output
folder (created with `mkdir -p`, mode 0700 on POSIX), and optionally the template. The default
output folder is `~/Koda/agents/<slug>`; when the slug folder is, is inside, or is an ancestor of
a folder owned by another agent (its `output_dir` or an extra folder of it; names are unique but
slugs are not: "Data Bot" and "Data-Bot"), or exists and is non-empty, `-2`, `-3`… is appended until neither holds (picked inside the write transaction, with the name, so concurrent creates, duplicates and `createTeam` calls never share a name or folder). The draft is removed. An `idempotencyKey` replay
returns the first result.

Knowledge items are validated before the write. The owner binds the prepared items, consumes
uploads and queues ingestion in the creation transaction. A failed bind leaves the draft and
uploads available. The Core releases preparation resources after either outcome.

Defaults for fields the form does not carry: mode from the Settings `permissionMode` (L26, default
`ask`), every `can*` flag false and audience `only-me` (L09 §5.5); `browserProfile` `own`; limits as
§2; the agent-day budget row is L09's default (L09 §5.13); `memoryEnabled` 1;
`knowledgeAutoInject` 1; `storage_limit_bytes` 5 GiB (R8).

An agent that makes another one (L19 §3.5) caps its mode with the effective mode of its run.
A create from a principal other than `local-desktop` stores these defaults whatever the form says
about permissions and stores every tool grant `off`, because widening is local-only (§3.2); the
user widens them on the desktop.

Audience `only-me` does not stop the user from putting the agent in a channel: L09 owns the
audience table and L19 states that channel membership added by the user is the consent for
`channel_assign` (work#6). L10 only sets the default.

### 5.3 Duplicate

Copies identity (name `"<name> copy"`, then `copy 2`… until unique; mascot with a fresh seed
`<seed>-<base36 now>` truncated to 64), brain, the current instructions only (as version 1,
`author: user`), tool grants, permissions, limits, `disabledSkills`, own skills (new rows, files
share blobs; each copy keeps the source version's `scripts_trusted`, `author` and `tainted`, and a
duplicate made by a principal other than `local-desktop` leaves every copy's scripts untrusted, L12
§4.2), knowledge items (L13's copy port, called in the same operation: new rows that reuse
chunks and embeddings by content hash, L13 §5.3), routines (copied **disabled**, each with its author and limits, R4327), storage settings
with a new default output folder. The agent's own agent-day budget row is copied by L09's
`Budgets.copyAgentDay` port (L09 §3.2, ADR 0015) in the same transaction. When locked,
a permitted copy uses only the effective daily limit, capped at the compiled default and
including any tighter overlay. Unlock signs the resulting unsigned row under L03 §5.14.
The new agent starts without memory, artifacts, activity, conversations, tasks or budget state.
`origin = 'duplicated'`.

### 5.4 Delete cascade

Order (each step idempotent, resumed at boot while `state = 'deleting'`):

| #   | Target                                                                                   | Action                                                                                                                                                                                                                  |
| --- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Runs of the agent                                                                        | cancel (L06); pending approvals answered `deny` with reason `agent-deleted` (L09)                                                                                                                                       |
| 2   | Routines                                                                                 | delete (L18)                                                                                                                                                                                                            |
| 3   | Automations whose target is the agent                                                    | paused with reason `agent-missing`, inbox item (L18 §4.1); one installed on a host gets desired state `removed` (`uninstall_owed` until the host confirms, R78; L18 §4.4, L24b §4.8)                                    |
| 4   | Tasks assigned to the agent                                                              | unassigned; status unchanged (L17)                                                                                                                                                                                      |
| 5   | Budget rows of the agent (L09)                                                           | deleted by the `budgets.agent_id` FK cascade (L09 §2.3)                                                                                                                                                                 |
| 6   | DM conversations (only member)                                                           | deleted with their sessions and events (L06)                                                                                                                                                                            |
| 7   | Channel membership                                                                       | removed; past messages keep `agentId`, rendered from `agent_tombstones`                                                                                                                                                 |
| 8   | Memory (agent scope)                                                                     | hard delete (L11 §5.8)                                                                                                                                                                                                  |
| 9   | Knowledge items                                                                          | delete with chunks and vectors (L13 §5.9)                                                                                                                                                                               |
| 10  | Own skills                                                                               | delete; skill blob refs released (L12)                                                                                                                                                                                  |
| 11  | Artifacts                                                                                | rows and versions deleted; files on disk moved to the OS trash (L14 §5.10)                                                                                                                                              |
| 12  | Output folder                                                                            | if it is the default `~/Koda/agents/<slug>` and now contains only empty dirs, moved to the OS trash; a custom folder is left in place. M1: left in place (the HostBridge has no trash call yet, §6 "Trash unavailable") |
| 13  | Cache dir `cache/agents/<id>/` (data dir, L02 §5.1)                                      | removed                                                                                                                                                                                                                 |
| 14  | `integration_grants` (L16), account memberships, extra dirs, drafts, activity, usage row | CASCADE / L16 port                                                                                                                                                                                                      |
| 15  | Ledger rows (L21), domain events                                                         | kept; they reference the id, resolved through `agent_tombstones`                                                                                                                                                        |
| 16  | Templates saved from the agent                                                           | kept (independent copies)                                                                                                                                                                                               |
| 17  | Agent row                                                                                | deleted; tombstone written; `agent.deleted` emitted                                                                                                                                                                     |

Before the final transaction, remove the agent’s scoped MCP servers through L15, including at recovery. A failed removal keeps the deleting row for retry (R2190).

The final transaction retires the signed versions of the agent and every budget and guardrail
rule removed by its foreign-key cascade. When signing is unavailable it marks each key as an
expected deletion for the next unlock (L03 §5.14 item 1). This prevents the integrity repair
from restoring rows of an agent the user removed.

The confirm string is compared after trim, case-sensitive, to the stored name. Deleting the
workspace lead is refused with `agent.is_lead` while another non-archived agent exists (§5.11).

### 5.5 Output folder and extra folders

A path is accepted when, after `~` expansion and `realpath` of its nearest existing ancestor: it is
absolute; not a filesystem root, not the home directory or an ancestor of it; neither inside nor an
ancestor of a path on the denylist (owned by L09 §5.9; it covers the data dir, the blob store,
`~/.ssh`, OS credential stores and CLI config dirs; so `~/.config` and `~/Library` are refused);
not inside another agent's output folder and not an ancestor of one; not `<workspace>/agents` or an
ancestor of it (so the workspace folder `~/Koda` and `~/Koda/agents` are refused even for the only
agent); writable (probe file create/delete). Until L09 (M3) serves the
denylist, M1 checks the data dir and, under the home directory, `.ssh`, `.gnupg`, `.aws`,
`.azure`, `.kube`, `.docker`, `.config/gcloud`, `.config/gh`, `.claude`, `.codex` and
`Library/Keychains`. On macOS and Windows paths compare case-folded. A refused path fails `storage.invalid_dir` with `params.reason` set to the
§5.1 key (`dirInvalid`, `dirForbidden`, `dirNotWritable`) and `params.field`. A path
outside the workspace folder `~/Koda` must also be a trusted folder (L03 §5.13); otherwise the
update fails `folder.untrusted` with `params.field`, `params.path` (the path on the disk) and
`params.files` (the configuration files found there, L03 §5.13), and the editor opens the trust
dialog: "Trust and save" trusts that path and saves again (R5557). Changing the output folder
does not move existing files; tracked artifacts keep their paths, because moving user files
silently can break links the user made. Extra folders follow the same rules; `read` folders need
only be readable. A run whose instruction comes from outside (L09 §5.6.1) sees neither: its only
file root is `<outputDir>/external/<cnv_id>/`, so files the owner wants it to share with outside
senders are put there (core5#5, L14 §5.6). The dialog that sets audience `anyone` says so (key
`agents.audience_anyone_folder`, §5.5.1).

#### 5.5.1 The `audience = anyone` dialog

A review link (`?dialog=audience`, R3262) selects Permissions. For an agent whose
audience is still public, it opens the current runtime review only on the local
desktop when its policy is available and the model and credential are saved.
Closing returns to Permissions without changing the draft. The link grants
nothing and does not replay the refused external event.

L09 §5.6.1 owns what an external-instruction run may do and when it is accepted; L05 §5.9 owns the
per-runtime matrix; this section owns the dialog. It opens at `local-desktop` when the user sets
audience `anyone` (a widening patch, local-only, §3.2), and again when an `anyone` agent is moved to
another model whose runtime or execution target is not covered (below); the agent editor's
Permissions section shows parts 1–4 read-only while `audience = anyone`. It shows:

1. the folder note `agents.audience_anyone_folder` (§5.5);
2. the skills note `agents.audience_anyone_skills`: such runs see only the agent's own skills; to
   let them use a library skill, copy it to the agent (`skills.copy`, L12 §3.3);
3. the memory and knowledge opt-ins with their statements (`agents.external_memory_risk`,
   `agents.external_knowledge_risk`, §2);
4. **runtime rows.** The dialog reads `guardrails.enforcement { agentId, hostId? }.external` (L09 §3.2; the "external" letters of L05 §5.9) for
   the agent's runtime on each execution target its external runs use (`local`, and each host
   where a bridge or automation of the agent is installed). For every target where one of the rows
   `approval`, `scope` or `denylist` has letter `A` or `N` (a CLI runtime whose reads Koda does not
   mediate: for example `codex` "N for reads", an ACP agent outside client `fs/*`, any runtime with
   mediation `none`), it lists those rows with their existing sentences
   (`runtime.guarantee.<key>.<letter>`), omits the line "It never sees your memory, knowledge or
   files" (L09 §9 item 4), and shows the statement `agents.external_runtime_scope_risk { runtime,
target }` with a checkbox. "Allow anyone" is enabled only when every listed target's box is
   ticked; it writes, in one patch, `audience = 'anyone'` and one `external_runtime_acks` entry per
   listed target: `{ runtime, targetKey, rows }` with exactly the rows listed. "Cancel" writes
   nothing. For the native runtime (every row `M`) part 4 is empty and nothing is acknowledged.

**Coverage.** An entry of `external_runtime_acks` covers an external-instruction run when its
`runtime` and `targetKey` equal the run's, and for every one of those three rows that is `A` or `N`
for the run's session the entry holds the same key with a letter at least as weak, by L05 §2.5's
order (`M = O < A < N`). L09 §5.6.1 accepts an external event on a runtime whose rows are not all
`M`/`O` only when an entry covers it; otherwise the event is not run, is recorded as for `only-me`
(L18 drop reason `audience`: `skip_reason` of an automation run, §4.2 there, or a `bridge_drops`
count, §5.14 rule 2 there), and one inbox item (L25 §5.2, variant `external-runtime`, coalesced per
agent, runtime and target) names the agent, the runtime and the target, with "Review" opening this
dialog. The letters are recomputed at every external event (L05 §5.16).
These entries and L05 §5.15's `full-access` acknowledgements are separate: neither ever counts for
the other.
So a model switch, a new host or a runtime update that weakens a row never runs a stranger's
message under rows the owner did not see. Entries are added only at `local-desktop`
(`externalRuntimeAcks` in the patch is widening, §3.2); removing one, or the whole list, is a
narrowing. `importCommit` stores `[]` (§5.9) and L02's `import.sanitize` resets the column to `[]`
(its default, §2).

### 5.6 Derived view fields

| `Agent` field                                                                                                                                    | Source                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`, `name`, `role`, `description`, `mascot`, `providerId`, `modelId`, `effort`, `instructions` (current version), `memoryEnabled`, `createdAt` | `agents` row (+ instruction version)                                                                                                                                                                                                                                              |
| `tools`                                                                                                                                          | `integration_grants` (L16), one entry per catalogue integration the agent has a row for                                                                                                                                                                                           |
| `permissions`                                                                                                                                    | `perm_*` columns and `browser_profile`                                                                                                                                                                                                                                            |
| `memory`                                                                                                                                         | L11 preview: pinned entries then newest, at most 50 (agent and workspace scope)                                                                                                                                                                                                   |
| `knowledge`                                                                                                                                      | L13: all items of the agent (≤ 200)                                                                                                                                                                                                                                               |
| `skills`                                                                                                                                         | L12: the agent's own skills (≤ 100)                                                                                                                                                                                                                                               |
| `disabledSkills`                                                                                                                                 | L12 `agent_disabled_skills`                                                                                                                                                                                                                                                       |
| `routines`                                                                                                                                       | L18: the agent's routines (≤ 20, L18 §2.1)                                                                                                                                                                                                                                        |
| `artifacts`                                                                                                                                      | L14 preview: newest 60 present artifacts; full list via `artifacts.list`                                                                                                                                                                                                          |
| `storage`                                                                                                                                        | `agents` storage columns + `agent_storage_usage` (L02) + `agent_extra_dirs` (§5.7)                                                                                                                                                                                                |
| `mood`                                                                                                                                           | §5.6.1                                                                                                                                                                                                                                                                            |
| `activity`                                                                                                                                       | §5.6.2                                                                                                                                                                                                                                                                            |
| `workingCount`                                                                                                                                   | count of the agent's runs in `running`, `waiting_approval` or `waiting_input` (L06), across all sessions; queued, held and paused runs are excluded                                                                                                                               |
| `contextUsage`                                                                                                                                   | `usedTokens / limitTokens` (0–1, 3 decimals) of one session: the agent's session with the most recent active run, else its most recently updated session; `null` (unknown, never 0) when it has none or the session has no snapshot. Numbers from L07's `ContextUsage` projection |
| `recentActivity`                                                                                                                                 | newest 20 rows of `agent_activity`                                                                                                                                                                                                                                                |
| `stats`                                                                                                                                          | §5.6.3                                                                                                                                                                                                                                                                            |

#### 5.6.1 Mood

Evaluated on every relevant run/approval event for the agent; first matching row wins.

| #   | Condition                                                                             | Mood       |
| --- | ------------------------------------------------------------------------------------- | ---------- |
| 1   | `state` is `paused`                                                                   | `sleeping` |
| 2   | any run of the agent is `waiting_approval` or `waiting_input`                         | `waiting`  |
| 3   | any run has an open model step streaming visible text                                 | `speaking` |
| 4   | any run has an open tool step                                                         | `working`  |
| 5   | any run is `running` (model step without visible text: reasoning or first-token wait) | `thinking` |
| 6   | the agent has non-terminal runs and every one is `held` or `paused`                   | `sleeping` |
| 7   | a run of the agent ended `failed` < 10 min ago and its inbox item is unread           | `error`    |
| 8   | a run of the agent ended `completed` < 8 s ago                                        | `success`  |
| 9   | otherwise                                                                             | `idle`     |

Rows 7 and 8 expire by timer (the Core schedules one re-evaluation through `kernel/clock`). The
8 s `success` window replaces the chat store's 2.4 s settle. The renderer's `ActivitySimulator` is
removed from the desktop build and lives only in the mock Core.

#### 5.6.2 Activity line

`activity` becomes a message reference `{ key, params }` (L00 §4.5), taken from the run chosen by
the same priority as mood: `agent.activity.waiting` `{ title }` (approval or form title, else that of the conversation),
`agent.activity.replying` `{ conversation }`, `agent.activity.tool` `{ tool }` (tool display name,
L08), `agent.activity.thinking` `{ conversation }`, `agent.activity.task` `{ key, title }` when the
run belongs to a task (overrides `replying`/`thinking`). Null when idle. A conversation without a
name leaves its parameter empty, and the text goes without it ("Thinking", R5784).

#### 5.6.3 Stats (last 7 local days, including today, in the user's time zone)

Until a report is available the four overview figures use the unknown value and no trend
is drawn. Team totals require a report for every agent included in the sum. An observed zero
remains zero. The routines shortcut stays navigable without advertising a count until routines
have a source. Home panels distinguish an unavailable feed from an empty list.

Tokens and money come from `usage.agentStats` alone (work#43, R4506): L21 §5.9.10 owns
`tokensThisWeek`, `billedThisWeekUsd`, `equivalentThisWeekUsd`, `costPartial` and `tokensByDay` and
reads `usage_hourly`. `agents.get` carries only the two figures that are not in the ledger, in `stats`
(R4507):

| Field       | Query                                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `messages`  | count of messages the agent wrote (L06 `messages`): its replies, also stopped or failed ones, and what it wrote into other chats. A copy in a fork, an earlier version of an answer and an imported history do not count |
| `tasksDone` | count of **distinct tasks** whose latest transition into a done-category state inside the window had this agent as assignee (L17 `task_events`); a task moved to done twice counts once                                  |

A task's assignee at a moment comes from its history, so a later reassignment moves no figure
(R4230).

Both are read with each `agents.get`, from an index over the author and the time and from the task
history. No cache can go stale.

#### 5.6.4 Activity projection

The `activity` consumer is durable (L18 §2.5), so it reads only persisted catalogue events. As built
(`core/agents/live/activity.ts`): its cursor is the `events.seq` it last processed, kept in
`kernel_meta` (`consumer.activity.cursor`) and advanced in the transaction that inserts the rows; it
runs at boot and after every change-feed append (a stored event and its feed row commit together).
M7 moves that position to `event_cursors` (L18 §2.5, R4104). A missing row replays the stored
events, and rows already there are not inserted twice. M3 writes the run rows (`run.completed` with
an assistant message, `run.failed`, the send/publish/spend/delete tool rows of ended runs). M4 adds
active agent memory and agent-authored skills. An activity row stores the memory ID only. The title
is resolved at read time and the entry disappears when the note is hidden or removed. A skill entry
names the writing tool. M7 adds the routines: a row that an agent wrote or changed
one, and one for each finished run with the status of the run as `outcome`. A move of a task
is a row of the agent that has it, whoever moved it; `status` is the name that the team gave to the
state, empty for a built-in one, whose id is in `state` (R5595). Codes stay codes in the row: the
client has the words for an outcome, a built-in state and an error in both languages.

| Event                                                                                                                                                                                                             | `kind`    | key                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------ |
| `run.completed` whose run produced an assistant message                                                                                                                                                           | `message` | `agent.feed.replied` `{ conversation }`          |
| `task.status_changed` (assignee)                                                                                                                                                                                  | `task`    | `agent.feed.task_moved` `{ key, status, state }` |
| `automation.run_finished` of a routine of the agent                                                                                                                                                               | `routine` | `agent.feed.routine_ran` `{ routine, outcome }`  |
| `automation.created`, `automation.updated` with `author = agent` (L18 §5.15)                                                                                                                                      | `routine` | `agent.feed.routine_written` `{ routine }`       |
| `memory.written`                                                                                                                                                                                                  | `memory`  | `agent.feed.remembered` `{ title }`              |
| `run.failed`                                                                                                                                                                                                      | `error`   | `agent.feed.run_failed` `{ conversation, code }` |
| `run.completed`·`failed`·`cancelled`: each `tool.finished` session event of that run whose classes include `send`, `publish`, `spend` or `delete` (read through L06's `SessionEventsRead.toolFinished`, L06 §3.1) | `tool`    | `agent.feed.tool` `{ tool }`                     |
| `skill.created`, `skill.revised` with `author = agent`                                                                                                                                                            | `tool`    | `agent.feed.tool` `{ tool }`                     |

### 5.7 Storage accounting

Agent summaries use the accounting projection. The byte total and status remain unknown until
measured. A folder change invalidates that measurement in the same write. A limit change
recomputes the status. Counts include active agent memory, knowledge items outside deletion and
artifacts present on disk.

| Category    | What is counted                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `artifacts` | current file sizes of tracked artifacts + their version blobs (L14) + untracked files in the output folder + blobs of attachments received through the agent's bridge conversations (L14 §5.11), released when the conversation is deleted |
| `knowledge` | blobs of uploaded files referenced by the agent's items (full size per referencing agent) + chunk text + vectors (`dims × 4` bytes per chunk)                                                                                              |
| `memory`    | UTF-8 bytes of the agent's memory rows and revisions + vectors                                                                                                                                                                             |
| `cache`     | bytes in `cache/agents/<id>/` of the data dir (tool output spill files, artifact preview renders, web fetch cache, repo clones for knowledge, shell logs)                                                                                  |

Untracked files in the output folder are counted under `artifacts`, and so are inbound bridge
attachments (L14 §5.11 "counted on the bound agent's quota"); the full recount includes both. Counters are updated in the
transaction that changes the underlying data (L02 §5.12). A full recount (`storage.recount`, L02)
runs in a worker daily, at boot when the last recount is older than 24 h, and on `agents.storage { recount:
true }` (the Storage section passes it when `recounted_at` is older than 10 min). Recount corrects
drift and writes `recounted_at`. The worker reads a batch of agents. Before publishing an
agent’s result on the single writer, compare the effective folder and its usage revision again.
A concurrent reservation, folder change or committed delta requires a fresh measurement.
An outstanding reservation or repeated changes leave the previous measurement intact and return
`db.busy`. Keep the measured folder identity in memory. Confirm the folder on first use
after restart and when changed by a permission overlay. Hide old-path totals until the new
measurement is ready. Boot queues a check for every unconfirmed agent even when its
persisted counters are recent. A positive reservation requires confirmation of the effective
folder in this process. Knowledge backfill awaits that check before inference and verifies
quota again in the writer. Zero growth and removals remain possible throughout (R462).
The `agent-storage` projection rebuild uses this same path (R270).

The read-only worker walks regular files without following links. The walk includes both
tracked and untracked files, so it never adds a tracked file's cached size a second time.
Charge each retained version with a blob and each inbound attachment ordinal on a bridge
user message to its conversation's lead agent. Use the blob's byte count. A knowledge upload
counts once per distinct blob per agent. Text costs the UTF-8 length of the chunk text or
the memory title and content, including revisions. Workspace memories are excluded.
An agent's local shell ring files under `jobs/` also count as cache. Resolve the path only
from the job ID, never from an imported path or the cumulative bytes written by the shell.
L08 owns ring retention. A failed scan keeps the previous measurement (R270).

**Enforcement when `full`:** file tools (L08), artifact writes (L14) and ingestion (L13) call L02's
port `storage.assertQuota(agentId, bytes)` before writing. Writes that add bytes to the output
folder (`create_artifact`, file write tools targeting it, CLI-runtime writes detected after a step)
fail with tool error
`storage.quota_exceeded` (L02 §5.12), which the model sees; the run continues. Adding knowledge
fails with the same code. Memory writes are not blocked (bounded by L11 limits). The cache evicts
least-recently-used files down to 80 % of its share instead of failing. The share is the
non-negative remainder after artifacts, knowledge and memory. Evict by oldest access time,
skipping held paths and files linked elsewhere. Ring retention stays with L08. An unlimited
agent has no eviction target. Lowering the limit below
usage is allowed and sets `full`. A limit edit recomputes status in the same transaction.
The two agent feed topics, updated counters and any threshold event commit or roll back with
the owner. An unmeasured row exposes null usage and status until its first recount (R270).

A queued automatic eviction can run before the boot recount. Refresh the agent's
current usage before trimming, then verify the measurement still applies to its
effective output folder. A failed measurement or pending reservation must leave
the files intact. Explicit cache clearing remains independent of the limit (R513).

**Clear cache** is L02's `storage.clearCache { agentId }`; for an agent it deletes everything in
the agent's cache dir except files held open by an active run (L06 `RunRegistry.pathsHeldOpen`), sets
`cache_cleared_at`, deducts the actual bytes removed and enqueues a reconciliation.
It returns `freedBytes`. The UI then refetches `agents.storage`.

### 5.8 Templates

Max 200 templates; names 1–48, unique case-insensitive; a taken name on save gets ` 2`, ` 3`…
(as `uniqueTemplateName`). `saveTemplate` from an agent stores identity, brain, instructions, tool
grants, the names of enabled library skills that are not built-in and a snapshot of the agent's own
skills. Saving a template alongside creation captures that new agent's resolved files and
provenance in the same transaction. A non-desktop principal cannot confer script trust by
duplicating, saving or applying a template. Restoring a template reuses the same file references.
They are released in the transaction that purges the template. Applying a template is client-side (`applyTemplate`) and the resulting form goes through
`agents.create` with `origin = 'template'`. Delete sets `deleted_at`; `restoreTemplate` clears it
within 24 h (`template.limit_reached` when 200 live templates already exist); each use of the templates takes the older tombstones and releases their blob refs.

### 5.9 Export and import

Provider slugs of up to 200 characters may expand into L04 model IDs of up to 256
characters. The primary and fallback must both fit the agent view after resolution.
Validate both when staging and validate the resulting agent before committing the
import or consuming its review. The same qualified IDs work in agent forms and team
creation (R464).

Register agent import before the job runner starts (R387). Expire previous-boot
reviews and sweep current reviews hourly. Both export and replacement databases
shed temporary upload and review ownership before they can become active.

**Export folder** `<slug>.koda-agent/`:

The save dialog receives the slug and extension as its suggested name. The returned
path retains the selected parent and the platform's native separator (R347).

```
agent.json            { "kodaAgent": 1, "exportedAt", "agent": {identity, mascot, brain, instructions,
                        tools:[{integrationId, access, requiresApproval}], permissions, limits,
                        disabledSkills:[names], librarySkills:[names], routines:[{name, instruction,
                        trigger}], knowledge:[{kind, origin, name, location?, source?}], memory?:[…]} }
skills/<name>/SKILL.md (+ files)     the agent's own skills, Agent Skills format (L12 §5.1)
knowledge/<file>                     only when include.knowledgeFiles
```

`identity` contains the name, role and description. `brain` carries model and fallback slugs,
effort, sampling temperature, output cap, compaction policy, memory use and knowledge injection.
The model slug excludes the connection prefix and can contain further colons. The review also lists
any request to cross a connection boundary. No connection identifier, credential or runtime
acknowledgement grants authority to an imported agent. Read the portable fields through an
allowlist both when emitting the document and after decoding a package. Sanitize decoded
strings so JSON escapes cannot hide a secret (R277).

`location` is written only for links (the URL), remote `git` clone URLs and connectors (the tool's
home URL); for origins `upload`, `local-folder` and a `git` item whose location is a local path it
is omitted (name only), so no local path leaves the machine (criterion 20).

Never exported: secrets, account ids, output folder path, extra folders, conversations (except in
a package built from an archive, below), artifacts, activity, stats, workspace-scope memory. `include.memory` exports agent-scope entries only; the UI
warns that memory and instructions may contain pasted secrets.

A local export uses main's save dialog and creates the selected folder exclusively. Append
`.koda-agent` if absent. Refuse an existing destination and any path in the data directory.
Verify file digests and sanitize the portable package before writing it. A cancelled dialog
returns `export.cancelled`. A failed export removes only its own checked directory (R277).

**Import** is two-phase. `importStage` copies the source into a fresh staging dir
`tmp/imports/<imp>/` in the data dir (L02 §5.1; `tmp/` is emptied at boot, which also expires
staged imports) applying, for a folder or a zip:

- every entry path is relative, NFC, without `..`, drive letters, NUL or a leading `/`; after
  joining, `realpath` stays inside the staging root; symlinks, hard links, devices and FIFOs are
  rejected (`import.unsafe_path`);
- ≤ 500 entries, ≤ 200 MB total, ≤ 50 MB per file, zip compression ratio ≤ 100 per entry, case-
  insensitive duplicate names rejected (`import.too_large` / `import.invalid`);
- `agent.json` ≤ 1 MB, parsed by the Zod schema; unknown fields dropped; `kodaAgent` must be 1;
- each `skills/*` folder is validated by L12 §5.7.

Storage validates the full package listing before returning file bytes to the importer.
The skill and agent limits apply to directories as well as files for the entry count.
Each disk file stays on one checked descriptor. ZIP entries must also match their local
name, decoded size and CRC, without padding the compressed size. Script mode bits are
review metadata only. The importer stages only these checked bytes in a private directory
and applies the format-specific manifest checks above (R270).

`ImportReview` lists: identity, model (mapped to a connected model with the same id, else
`modelUnavailable`), instructions (full text), each requested tool grant, permissions (including
the requested `external_memory`, `external_knowledge` and `fallback_allow_crossing`), skills with
their files (every file listed, text files with their full source text, binaries with size and
sha256, L12 §5.7) and script flags, routines with their prompts, knowledge entries (each with
"Treated as untrusted until you turn it off", below), **each memory entry with its kind, title and
full text and whether the file asked to pin it** (work4#18, core4#13), and warnings. The
`trustScripts` box of a skill is enabled only after that skill's files were listed this way (L12
§5.7); the skill's instructions are shown as source text, never rendered.

Show sanitized skill text, mark redacted scripts ineligible for trust and verify the
reviewed hashes again at commit. An explicit skill approval applies only to the named,
accepted skills. A changed staged file invalidates the review. The original folder is never
reopened. Recheck the connected model choice at commit. A name conflict or a failed
participant rolls back every new owner and leaves the verified review available for retry.
A new name needs a new explicit commit on that review.

Resolve exported library opt-outs against the destination by exact skill name (R520).
Warn about each missing name during review. Import the matching opt-outs without
requiring the destination to install other libraries. Compare the reviewed mapping
of names to active library IDs again in the commit transaction. If a requested
name appears, disappears or changes identity, reject the stale selection with
`import.invalid` before creating an agent. Unrelated library changes do not affect
the review. Direct edits still reject unknown names (L12 §5.9).

**From an archive** (`fromArchive`; L02 §5.10 "Add agents"). L02's `storage.importAgents` calls
`importStage` inside the Core once per chosen agent, after `storage.inspectImport` has validated the
archive. The Core opens the archive's database read-only from the staging copy and writes that
agent's package into `tmp/imports/<imp>/` in the export format above, plus, when
`include.conversations`, `conversations/<n>.json` (one per conversation the agent is a member of:
its sessions and messages with blob refs, no `session_events`, no approvals, no runs). The written
package then goes through every check of a folder import (paths, counts, Zod schemas, L12 §5.7);
only the 200 MB total and 50 MB per-file caps are replaced by the archive's own caps (L02 §5.10),
because the bytes come from an archive already within them. `ImportReview` adds the conversation
count and their total size (`conversationBytes`, zero for empty archive history). A knowledge
entry may identify its `origin`. A routine may show the portable fields of its `trigger`,
without credentials, account binding or `payloadIsRequest`. None of those fields enables a
routine (R307). The package remains untrusted and subject to the clamps below. Publish all chosen agents'
reviews in one transaction after every selected package has passed validation. On failure,
release all temporary owners and directories created for this batch. At M4 the archive's
`lead_agent_id` identifies membership. When L19 adds channel membership, include those
additional memberships in the selection.

Stream each archive conversation into its private JSON file (R460). Check each session,
message, source owner and byte charge as it arrives. Include the other package files and
each distinct history blob in the archive allowance. Stop on the first overflow before
reading the next record. Reserve the workspace bytes before writing each batch. Yield
between batches so other clients can keep reading during staging. Keep the message
bodies on disk during review. Verify the tree again at commit and replay only the
reviewed records from checked descriptors. A changed file invalidates its review even
if it changes during the commit. Release staged files, the private index and reservations
on failure of staging, discard, expiration, shutdown or successful commit.
See [ADR 0045](../../adr/0045-archive-history-staging.md).

A later record can change after the initial verification and after an earlier message
has acquired its attachment. Roll back the whole agent transaction, including knowledge
jobs, quota, history and attachment ownership, before discarding that changed review
(R500). Clear its client binding, review payload and temporary files and references.
The failed attempt must leave no searchable messages. A fresh review can use the same
agent name. Once staged, a valid commit needs no access to the original archive.
On restart the copied messages and untrusted knowledge must remain searchable with
their new IDs, and the measured storage must agree with a full recount.

After replaying the last conversation, recheck the staged root, the parent paths
and each reviewed file's identity, link count, size and change stamp before
committing. A later callback may have changed an earlier file after its descriptor
closed. On a mismatch roll back and discard the review. Use the existing verified
metadata without rereading the archive or retaining message bodies (R514).

Check the new agent’s allocation after binding the reviewed content and before
committing. The target folder is new and empty. Include every category already
charged in this transaction and reject excess with `storage.quota_exceeded`.
A quota or duplicate rejection leaves the unchanged review available for retry or
discard, without committing any new agent, item, job or owner (R512).

On `importCommit` the history is written first, in short transactions of about 3 ms (R5503). Its
conversations have no agent and a time of deletion meanwhile, so nothing shows or finds them. The
commit transaction creates the agent and publishes them all. An error removes them, and so does the
next start after a cut; the review stays for a retry. Each conversation is inserted as L06's
`Conversations.importHistory` says (L06 §3.2): new `cnv_`/`ses_`/`msg_` IDs, remapped references,
`origin = 'import'`, archived, **read-only history** (no run, approval or agent input is created or
resumed; sending in it fails `conversation.read_only`, forking it works). Before the call L10 copies
the referenced blobs into the content-addressed blob store (`blb_<sha256>`, L02 §5.6), so a blob the
workspace already holds is not duplicated and the message blocks keep valid refs.
During review, a temporary `export` reference with owner `agent-import:<import id>:<ordinal>`
prevents collection of the copied bytes. This hold never permits a read on desktop, through
the local media scheme, or from another device. Any independent visible owner of the same
digest continues to authorize its own use (R277).

Each archived message file and structured media reference must match a source owner.
A digest anywhere else in the archive is insufficient. Copied attachments and generated
media use the L14 owner kinds. Only inbound bridge attachment ordinals count toward
the agent's attachment quota. A displayed image does not incur a second charge (R331).

`importCommit` applies these clamps regardless of the file: permission mode `ask`, every `can*`
flag false, audience `only-me`, `external_memory` `off`, `external_knowledge` 0,
`fallback_allow_crossing` 0, `external_runtime_acks` `[]` (all with `perm_mac` `unsigned`, reset and signed at the next
unlock, §2), `browserProfile` `own`, every tool grant `off` (the review shows the requested level
so the user can turn it on afterwards), routines paused with reason `import` (lifted only at
`local-desktop` after the editor shows the prompt, L18 §4.1), skill scripts disabled except those
named in `trustScripts`, instructions version 1 with `author: import`, the agent-day budget at
L09's default (a budget is never read from the file).

**Imported memory** (work4#18, core4#13; L11 §5.11 owns the entry rule). Every entry is stored with
`source = 'import'`, `tainted = 1`, `pinned = 0`. Entries listed in `acceptMemory` (`'all'` is
"Accept all", one click at `local-desktop`) become `active` with `reviewed_at` set, because the
review showed their full text; the others are stored `pending` and wait in the Memory page's
review queue (L11 §4.1), out of pinned context and recall. A pin the file asked for is applied
only to an accepted entry named in `pinMemory`, with R67's pin statement shown in the review; a
pin is never read from the file.

**Imported knowledge** (agents-data #1, #13). The package is untrusted input, and the user did not
add its files from their own disk, so R11's "the user vouched for it" does not hold:

- Links and the files of `knowledge/<file>` (when the package has them) are created as items and
  queued for ingestion, every one with `force_taint = 1` (L13's existing "Treat as untrusted"
  switch, L13 §7). Their chunks taint any run that receives them (L09 §5.15). Turning the switch
  off is `local-only` (L13 §3.2) and is the user's vouching. This holds for a folder, a zip and
  `fromArchive`.
- Entries of origin `local-folder`, an `upload` without its file in the package, and a `git` item
  with a local path are never ingested from the package (they carry no `location`, above): the
  review lists them by name with "Add folder…" / "Add file…", which opens L13's own add flow
  (`knowledge.addFolder`, `knowledge.addFiles`, with the user's own picker and path grant), so only
  a path the user picks is indexed.
- Connected-source entries are listed with a Connect button each, which opens L13's source picker
  for that brand once its account is connected (L13 §5.1); they are created only from that picker.

### 5.10 Onboarding starter team

`onboarding.starterTeam` returns the bundled list (`src/core/agents/seeds/starters.ts`): 6 entries
(`lead`, `builder`, `reviewer`, `ci`, `researcher`, `analyst`), the first three preselected by the
UI. `createTeam` receives the names and roles already translated by the renderer and creates each
agent with: description, instructions and skill seeds from the bundled seed in the user's language
(`en` or `pt-BR`, L26), tool grants all `off`, the chosen model (or `ModelDefaults.chat`, L04), or no
model when no provider is connected. Name clashes get ` 2`. The call is idempotent per onboarding
run (the `idempotencyKey`, required: a call without it fails `rpc.invalid_input`) and records each created agent in `onboarding_created_agents`. A repeated
call in the same run with a different selection creates the newly selected starters, keeps those
still selected, and archives (never deletes) agents it created earlier in that run whose starter
was deselected. If a deselected agent still has non-terminal work, the entire selection fails with
`agent.busy`. A selection change cannot cancel runs. Each created agent gets a DM conversation (L06 `conversations.create`), and the
result lists them in starter order so the onboarding landing opens the first one's DM. An agent
without a model shows `modelStatus: 'missing'` and sending to it returns `agent.no_model`.

### 5.11 Workspace lead

The workspace lead is the agent that answers "Let Nova decide" routing (L17 `'lead'` assignment)
and "Ask Nova instead" (L25) (work#24).

| Aspect           | Rule                                                                                                                                                                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage          | setting `workspace.leadAgentId` (L26 owns the key; scope workspace; value `agt_…` or null), written through L26's `setLeadAgentId(tx, …)` port inside the agents transaction                                                                                                      |
| Default          | set when the first agent is created: the starter `lead` if `createTeam` created it, else that first agent; while null, the next agent created or unarchived becomes the lead                                                                                                      |
| Changing         | Settings → Agents picks any non-archived agent (`settings.set`, local-desktop or device); any other id, or `null` (also by `settings.reset`) while a non-archived agent exists, is `settings.invalid_value`; archive and delete also clear a stored lead that names no live agent |
| Archive / delete | refused with `agent.is_lead` while another non-archived agent exists (the user picks another lead first); archiving or deleting the last non-archived agent sets the setting to null in the same transaction                                                                      |
| Paused lead      | routing runs are held `agent-paused` like any run (§4.1); the `'lead'` option stays offered and the picker shows that the lead is paused                                                                                                                                          |
| None             | the `'lead'` assignment option is shown disabled with "Choose a lead in Settings → Agents" (L17) and the search "Ask" link opens New chat (L25); a `'lead'` request arriving anyway fails `agent.no_lead`                                                                         |

### 5.12 Agents on hosts (R59, R62, R70)

An agent has no home machine: each conversation, task, worktree or automation picks its target
(this computer or a host, L24b), and the agent's definition travels with each host run in the run
bundle (L24b §5.15: snapshot of identity, instructions, model chain, permissions, limits, skills,
tools). Any agent may run on any connected host; what it can do there follows from the host, not
from a list on the agent:

| Agent field                      | On a host run                                                                                                                                                                              |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| model, fallback, credential      | the chain L04 §5.9 "Host runs" builds; a `cli` agent needs that CLI signed in on the host (R59, L05)                                                                                       |
| permissions, limits, budget      | the same values; L09 applies them on the host from the bundle (L24b §5.17, §5.33.7 for autonomous runs)                                                                                    |
| `output_dir`, `agent_extra_dirs` | desktop paths, not used on the host; the run's working root is the host path of its target (L24b §5.15 `workspace`); artifacts it writes there are registered as host artifacts (L14 §5.6) |
| memory, knowledge, skills        | through home services or the copies a bundle or installed automation carries (L11, L13, L12; L24b §5.19)                                                                                   |
| `task_limit`, `max_run_minutes`  | counted across this computer and every host: a host run holds a slot of the agent (L06)                                                                                                    |

An edit of the agent bumps the `rev` of every automation installed on a host that uses it, so the
host receives the new snapshot (L18 §5.13.2). Pausing or archiving the agent sets those installs'
desired state to `paused` and deleting it sets it to `removed` (§5.4 step 3); each travels through
L24b's reconcile (R78, L18 §5.13.4) and is owed to an unreachable host, shown as "Pause will reach
<host> at the next link" with "Take over now" (L18 §5.13.6). Host runs in progress keep the
snapshot they started with.

## 6. Failure and recovery

| Failure                                          | Behaviour                                                                                                                                                                             | User sees                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `rev` mismatch on update                         | `db.conflict`, nothing written                                                                                                                                                        | editor reloads the agent and keeps the draft diff; toast |
| Crash during delete cascade                      | resumed at boot from `state = 'deleting'` (not in safe mode, L01 §5.3: boot recovery waits for a normal start); one failing cascade is logged and retried next boot, the others go on | agent stays hidden; cascade completes                    |
| Crash during create                              | single transaction; output folder created after commit and retried at boot if missing (when its parent exists)                                                                        | nothing or the whole agent                               |
| Output folder missing or unwritable later        | `storage.dir_unavailable` on writes and when a run opens the folder; folder recreated if the parent exists (`~/Koda` always, R4724); `agent.output_dir_unavailable` once per episode  | Storage section shows the error state; inbox item (L25)  |
| Model deleted, disabled or provider disconnected | `modelStatus: 'missing' \| 'provider-disconnected'` (a model the user disabled reads `missing`); runs fail fast with `model.unavailable` (L04 §6) unless a fallback is set (L04 §5.9) | warning on card and editor Model section                 |
| Recount worker fails                             | counters kept; retried next cycle; logged                                                                                                                                             | stale numbers with "counted <time>"                      |
| Import staging hits a limit                      | stage removed, error code                                                                                                                                                             | dialog error with the code's message                     |
| Trash unavailable (Linux without trash)          | files left in place; reported                                                                                                                                                         | toast with "Reveal folder"                               |

## 7. Security

- Imports are untrusted (finding 15): path-traversal and bomb checks (§5.9), clamped permissions
  and opt-ins, grants off, routines paused `import`, scripts disabled until trusted, instructions
  and every memory entry shown in full; imported memory is tainted, unpinned and out of context
  until the user accepts it, and a pin is applied only by the user (§5.9); imported knowledge is
  stored "Treat as untrusted" (`force_taint = 1`), and local paths in a package are never indexed
  (§5.9). Import sources arrive as path grants, never as plain paths (§3.2).
- Runs whose instruction comes from outside run on a CLI runtime whose reads Koda does not mediate
  only after the owner saw those rows and accepted them for that runtime and target (§5.5.1).
- No tool changes an agent's instructions (L08 §5.10, L09 §5.15): they are written only by the
  user's commands (`agents.update`, `agents.restoreInstructions`), a template or an import. The
  Instructions history shows the author.
- Permission-widening patches are local-only; other sensitive patches from remote principals need
  a `remote_call` approval (§3.2, R30). The `perm_*` columns carry a MAC verified at load (L09,
  core#28): tamper evidence against a process that writes `koda.db` directly. Where it holds, its
  lifecycle (seeding, import, restore, vault reset) and its residual on Windows and Linux, where a
  process of the same user can compute it, are L03 §5.14's (core3#7). A row found unsigned or
  with a bad or stale MAC is reset to the defaults, never signed as found, and covered writes are
  refused while the vault is locked (R74, §2).
- Folder choices are validated against the denylist and by realpath (finding 14); the check is
  repeated at use time by the `Workspace` port (L08), so a later symlink swap is caught.
- Delete is `local-only` and requires the exact name.
- Exports contain no secrets; the UI warns about pasted secrets in instructions and memory (finding 33).

## 8. Performance

| Operation             | Budget (p95, 200 agents)  | Technique                                                          |
| --------------------- | ------------------------- | ------------------------------------------------------------------ |
| `agents.list`         | 30 ms                     | one query + one statement per kind of fact (R5686); no collections |
| `agents.get`          | 60 ms                     | parallel port reads; previews capped                               |
| `agents.live` fan-out | ≤ 1 item / agent / 250 ms | coalesced in memory from run events                                |
| `stats`               | 50 ms                     | two indexed reads on the writer connection                         |
| Recount               | off the Core thread       | worker with `fs.stat` walk, yields every 500 entries               |
| Delete cascade        | ≤ 5 s for 10 000 rows     | batched deletes of 500 rows per transaction                        |

## 9. UI mapping

Use the same eligibility check when displaying an audience option and
when acting on it. Keep narrowing available when widening is blocked.

Apply the external audience, memory, knowledge and runtime rows in one
agent edit. Require a saved model and account before widening, then reopen
review for an existing public agent if that target is uncovered. Cancelling
leaves external events subject to the existing limits. The M6 editor
reviews the local target. Host attachments are introduced in M10.

The web harness stages knowledge and owned skills under the new agent identity before publishing any rows or consuming uploads. A failed validation leaves no partial agent or claim (R379).

The storage section uses the measured breakdown, supports recount and reports freed bytes from cache cleanup. Agent summaries use counts even when the corresponding collection is omitted. Reattach pending files when resuming a creation draft (R362).

The agent grid accepts files and folders via picker grants. The review dialog is shared with archive restores. Users choose the memories to activate and which active entries to pin. Exporting memory and knowledge files requires opting in (R360).

| Screen / store                                           | Fed by                                                                                                                                            | UI change required                                                                                                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents-store` (`created`, `saved`, `removed`, `paused`) | `agents.list/get/create/update/delete/pause` with optimistic update and rollback (L30)                                                            | store becomes a cache of Core results; `paused` derived from `state`                                                                                                                                      |
| `draft-store` (`AgentDraft` extras)                      | `fallbackModelId`, `temperature`, `maxOutputTokens`, `autoCompact` become real `Agent` fields                                                     | `temperature` is `number \| null` ("Default"); `toDraft` defaults removed                                                                                                                                 |
| `templates-store`                                        | `agents.templates` + template commands                                                                                                            | `remove` → `deleteTemplate`, `restore` → `restoreTemplate`                                                                                                                                                |
| Create page                                              | `agents.saveDraft` every 1 s of idle, `agents.create`; the rules of §5.1 run in the page                                                          | resume an open draft on entry; "Start over" asks, then calls `agents.discardDraft` (R5602)                                                                                                                |
| Editor header Pause, Duplicate, Save as template         | commands above                                                                                                                                    | —                                                                                                                                                                                                         |
| Instructions version dropdown                            | `agents.instructionVersions`, read when it opens                                                                                                  | shows version, author and time; a choice fills the editor and what the person was writing stays in the list (R5596)                                                                                       |
| Model section                                            | fallback, credential, temperature, max tokens, compact toggle (`auto`/`off`)                                                                      | fallback shows L04's "may be billed / may send to <provider>" flag when the hop crosses that boundary                                                                                                     |
| Limits section                                           | `limits` patch: runs at once, steps and minutes of a run, saved with the save bar; daily budget via L09's budget command and `guardrails.budgets` | the budget field reads and writes L09's `agent-day` row and is saved by itself; without its own row the agent shows the one for every agent, and can go back to it; a paired device reads it only (R5634) |
| Permissions section                                      | `permissions` patch, `browserProfile`, `guardrails.enforcement` (L09)                                                                             | widening controls disabled on remote devices (local-only); the `audience = anyone` dialog of §5.5.1                                                                                                       |
| Overview section                                         | `stats`, `usage.agentStats` (L21), `agents.activity` in pages of 10                                                                               | `summary` becomes `{ key, params }`; cost labels as L21 §9 defines                                                                                                                                        |
| Settings → Agents                                        | archived agents, workspace lead picker (§5.11)                                                                                                    | new lead picker                                                                                                                                                                                           |
| Storage section                                          | `storage`, `agents.storage { recount }`, `storage.clearCache` (L02)                                                                               | —                                                                                                                                                                                                         |
| Danger zone                                              | `memory.clear` (L11), `archive`, `delete`. `agent.busy` on `archive` is a second question; its yes sends `cancelRuns` (R5637)                     | —                                                                                                                                                                                                         |
| `live-store`, avatars                                    | `agents.live`                                                                                                                                     | `activity` rendered from a message ref                                                                                                                                                                    |
| Agents grid                                              | `agents.list` (`AgentSummary`)                                                                                                                    | add a `modelStatus` warning on cards; new "Archived" filter not required (archived listed in Settings → Agents, L26)                                                                                      |
| Agent menu                                               | `agents.export`, `agents.importStage/Commit`                                                                                                      | new: "Export…" in `⋯`; "Import agent" in the grid header menu with a review dialog                                                                                                                        |
| `/welcome` step 1                                        | `onboarding.starterTeam`, `onboarding.createTeam`                                                                                                 | —                                                                                                                                                                                                         |

## 10. Acceptance criteria

All criteria run in the `node` Vitest project on `linux-ci` unless tagged otherwise (core#42).

1. Creating two agents whose names differ only by case or accents fails the second with `agent.name_taken`.
2. `agents.validate` and the renderer's copy of the rules (the mock Core's `validateForm`) return identical errors for one literal fixture table of 40 forms (`test/fixtures/agent-validation-table.ts`, Zod-free, run by both tests). The create page's `validateStep` is a quick per-step UI subset; `agents.create` re-checks and its answer wins.
3. A create replayed with the same `idempotencyKey` returns the same agent and inserts one row.
4. `agents.update` with a stale `rev` returns `db.conflict` and leaves the row unchanged.
5. Changing instructions creates version n+1; once more than 51 versions exist (version 1 plus the newest 50), writing the next one (the 52nd) prunes the oldest except version 1.
6. Duplicating copies own skills, knowledge (no new embedding calls on the fake embedder), routines disabled, the agent-day budget row, and no memory or artifacts.
7. A paused agent's new DM run is held with reason `agent-paused` and starts on resume; a routine occurrence due while it is paused creates no run and is recorded `skipped (agent-paused)`, and resuming creates no catch-up run.
8. Archiving with an active run and no `cancelRuns` returns `agent.busy`; with it, the run ends `cancelled`, enabled routines and automations targeting the agent are paused `agent-archived`, and sending to its DM returns `agent.archived`; unarchive re-enables exactly those, leaving a routine the user had paused paused.
9. Killing the Core mid-delete and rebooting completes the cascade; the DM is gone, channel messages still render the agent name from the tombstone, ledger rows remain, automations targeting it are paused with `agent-missing`.
10. Delete with a wrong `confirmName` returns `agent.confirm_mismatch`; from a `device:` principal it is refused.
11. Mood follows the §5.6.1 table for each scripted fake-provider run phase, including `sleeping` when every non-terminal run is held, `success` expiring after 8 s (fake clock) and `error` after the inbox item is read.
12. `workingCount` counts running and waiting runs and excludes queued and held runs.
13. `stats.tasksDone` over a seeded task history counts a task moved to done, reopened and moved to done again once, and does not count a task whose latest done transition had another assignee; `usage.agentStats` gives the ledger fields for the same agent (R4124, R4507).
14. Storage counters equal a full recount after a scripted sequence of artifact, knowledge and memory writes and two inbound bridge attachments to the agent's bridge conversation (counted under `artifacts`); deleting that conversation releases them, and the counters still equal a recount.
15. At 100 % of the limit a `create_artifact` call returns `storage.quota_exceeded` to the model and the run completes; exactly one `agent.storage_status_changed` to `full` is emitted per crossing.
16. Clear cache removes cache files except those held by an active run and sets `lastCleanedAt`.
17. An output folder inside the data dir, `~/.ssh` or another agent's folder is rejected, and so is `~/Koda/agents` (an ancestor of another agent's folder); one outside `~/Koda` that is not trusted returns `folder.untrusted`, and succeeds after `folders.trust`. Creating "Data Bot" and then "Data-Bot" (same slug) gives the second the folder `~/Koda/agents/data-bot-2` even when the first's folder is empty.
18. Import of a zip with `../evil`, an absolute path, a symlink or a 1 000:1 entry is rejected with the listed codes and leaves no files outside staging.
19. A committed import has mode `ask`, all grants `off`, `external_memory` `off`, `external_knowledge` 0, `fallback_allow_crossing` 0, `browserProfile` `own`, routines paused with reason `import` (`setEnabled` from a device fails; enabling at `local-desktop` works), untrusted scripts disabled and the default agent-day budget, whatever `agent.json` said; `external_runtime_acks` is `[]`. Knowledge: an imported `knowledge/faq.md` and an imported link are stored with `force_taint = 1`, and a run that receives a chunk of the file is `tainted`; a `local-folder` entry is listed in the review and creates no item. Memory: an `agent.json` with three entries, two marked pinned, committed with `acceptMemory = [0]` and `pinMemory = []` stores entry 0 `active`, unpinned, `source = 'import'`, `tainted = 1`, `reviewed_at` set, and entries 1 and 2 `pending`; no imported entry appears in a run's pinned context, and none is recalled before it is accepted; with `pinMemory = [0]` entry 0 is pinned.
20. Export then import round-trips identity, brain, instructions, own skills and routines; the export contains no secret, account id, path or budget: an agent with an uploaded file, a local folder and a local-path repo exports those three knowledge entries without `location`.
21. `onboarding.createTeam` with no provider creates agents with `modelStatus: 'missing'` and one DM each; sending to one returns `agent.no_model`; calling it again in the same onboarding run with one starter deselected archives that agent and creates nothing twice.
22. A deleted template can be restored within 24 h and is purged after.
23. From a `device:` principal, an `agents.update` that raises the mode, turns on a `can*` flag, widens audience or widens a grant returns `rpc.forbidden` and writes nothing; a patch that narrows them succeeds; an `agents.create` from a device whose form asks for `full-access` and grants stores the defaults and grants `off`.
24. `agents.update` has no budget field; setting the daily budget from the Limits section writes L09's `agent_day` row for the agent and nothing in `agents`.
25. The first agent created becomes `workspace.leadAgentId` (the `lead` starter when onboarding creates it); archiving or deleting the lead returns `agent.is_lead` while another non-archived agent exists; removing the last agent sets the setting to null.
26. Changing `perm_mode` directly in the database without a valid `perm_mac` is detected at the next load and handled as L09 defines for failed guardrail rows. A row edited to `perm_mode = 'full-access'`, `perm_send = 1`, `perm_mac = 'unsigned'` boots as `ask`/0, signed, with one audit row (R74); copying back an older validly signed row with a lower version than `guardrail_state.row_versions` records fails verification; `agents.update` raising `perm_mode` while the vault is locked returns `vault.locked` and writes nothing, while lowering it writes a `guardrail_narrowings` row (the agent row untouched), applies at once and is merged into the signed row at unlock (L03 §5.14 item 1).
27. After a Core restart the `activity` consumer resumes from its cursor: events persisted while it was stopped appear once in `agent_activity`.
28. `agents.importStage({ fromArchive })` for an archive agent with two conversations and `include.conversations` stages a package that passes the folder-import checks, and `importCommit` yields an agent clamped as in criterion 19 and two archived `origin = 'import'` conversations with new `cnv_`/`ses_`/`msg_` IDs, closed sessions and no run, approval or input, on which `sessions.send` fails `conversation.read_only`; a package path with `..` written into the archive's data is rejected with `import.unsafe_path`.
29. Agents with host installs (R78, work4#4): pausing an agent whose automation is installed on an unreachable fake host sets the install's desired state `paused`; after the host links and reconciles it fires no run; resuming sets it back to `installed`. Archiving does the same with reason `agent-archived` and unarchive restores it; deleting sets `removed`.
30. While the vault is locked, `agents.duplicate` of a `full-access` agent and an `agents.create` at `local-desktop` whose form sets `canSend` each return `vault.locked` and insert nothing; an `agents.create` at the defaults succeeds and is inserted `unsigned`. While locked, `agents.delete` succeeds and writes a `revoked` overlay row for the agent (no `vault.locked`), and the decision cache treats the agent's covered row as absent; at the next unlock the overlay is merged. While unlocked, an `agents.update` raising the mode signs through `vault.prepareCovered` and `vault.rowMac`, and a ticket made stale by a concurrent covered write fails the first attempt with `db.conflict`.
31. From a `device:` principal, `agents.update` changing `credentialId` from a `cli` credential to an `api-key` credential, or `modelId` to a model of another connection, waits for a `remote_call` approval and writes nothing when it is denied; a model change within the same connection and source applies at once. Until L04 (M2) can classify a hop, every change of `providerId`, `modelId` or `credentialId` counts as crossing (fails closed: a device's model change needs approval, which M1 cannot grant); a patch that repeats the stored values is no change.
32. `agents.importStage({ path })` over RPC returns `rpc.invalid_input` (a plain path is not accepted), `{ grant }` with a grant minted for another client returns `path.grant_invalid`, and `{ fromArchive }` over RPC returns `import.invalid`; a grant minted from `os.pickFolder` stages the folder.
33. `audience = anyone` dialog (§5.5.1): for an agent on a fake `codex` adapter whose `local` column has `scope` and `denylist` `N`, `guardrails.enforcement` returns those rows and the dialog lists them without the line "It never sees your memory, knowledge or files"; `agents.update({ audience: 'anyone' })` without an `externalRuntimeAcks` entry for (`codex`, `local`) leaves external events not run (recorded, one inbox item); with the entry written at `local-desktop` an external event runs; the same patch from a device returns `rpc.forbidden`; switching the agent to a native model needs no entry; a `.koda-agent` import stores `[]`.
34. No tool changes instructions: every `agent_instruction_versions` row written by a scripted run that calls every L08 tool has author `user`, `import` or `template`, and the tool catalogue has no instruction-writing tool.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L02 §11 (`import.sanitize` uses this document's column names, L02 §5.10;
`agents.importStage` accepts `fromArchive`, §3.2 and §5.9 here), L03 §11 (covered columns and their
defaults, §2), L06 (`Conversations.importHistory`, L06 §3.2), L01 (`accessFor` is defined in L01 §3.2 and declared for `agents.update` in §3.2
here), L07 and L09 (external-instruction runs get memory and knowledge per `external_memory` and
`external_knowledge`, L07 §5.1, L09 §5.6.1).

Round 6 requests answered by their owners: L03 §5.14 defines reset-at-unlock, per-row version
freshness (the version embedded in `perm_mac`, R84) and `vault.locked` for covered writes (R74);
L02 §5.10's `import.sanitize` keeps this document's covered-column list; Add agents
(`storage.importAgents`) imports memory through L11 §5.11, and Replace keeps the archive's memory as
it is; L09 §5.15 lists unreviewed tainted memory entries as a taint source.

### Contracts (coordinator, at the owning milestone)

- `Agent.permissions.externalMemory`, `Agent.permissions.externalKnowledge`; message keys
  `agents.external_knowledge_risk` (L13 §3.3) and `agents.external_memory_risk` in both languages:
  "People who message this agent from outside Koda can make it repeat these notes. Choose only what
  you'd show them."; `agents.audience_anyone_folder` (the `audience = anyone` dialog, §5.5, L09
  §5.6.1): "People who message this agent from outside Koda only see files in
  {folder}/external/<conversation>/. Move or copy a file there to share it.";
  `agents.audience_anyone_skills` (§5.5.1): "They only see this agent's own skills. To let them use
  a library skill, copy it to this agent."; `agents.external_runtime_scope_risk { runtime, target }`
  (§5.5.1): "On {runtime} ({target}), Koda can't enforce the limits listed above. Someone who
  messages this agent could make it read files outside its folder."
- Review 06: column `external_runtime_acks` and `Agent.permissions.externalRuntimeAcks`
  (`AgentPatch.externalRuntimeAcks`, widening when an entry is added); `agents.importStage` input
  `{ grant }` instead of `{ path }`, error `path.grant_invalid`; `vault.locked` on `agents.create`
  and `agents.duplicate`; `accessFor` on `agents.update` for crossing model or credential changes
  (§3.2); `agent_instruction_versions` without `agent` author, `run_id`, `tainted`; export
  `knowledge[].origin` and optional `location` (§5.9).
- Views (R18): `Agent.activity` and `AgentActivity.summary` become message refs; `AgentSummary`
  type; `Agent` gains `fallbackModelId`, `fallbackAllowCrossing`, `credentialId`,
  `temperature: number | null`, `maxOutputTokens`, `autoCompact`, `knowledgeAutoInject`, `limits`
  (without a budget), `permissions.browserProfile`, `modelStatus`, `rev`, `counts`.
- `agents.importStage` input union with `fromArchive` (§3.2); `ImportReview` conversation count and
  size (§5.9); `accessFor` on `agents.update` in the contract metadata (L01 §3.2).
- `ImportReview.memory` (each entry with text and requested pin) and `importCommit` fields
  `acceptMemory`, `pinMemory` (§5.9); error code `vault.locked` on `agents.update` (§2).
