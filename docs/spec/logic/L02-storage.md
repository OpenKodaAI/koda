# L02 — Storage: directories, database, blobs, migrations, backup

Milestone: M0 (driver, migrations runner, kernel tables) and M1 (blobs, backups, export/import,
delete everything). Depends on: L00, L01.

## 1. Purpose and scope

This document specifies where Koda keeps data and how: the directory layout per OS, the SQLite
database and its connection model, the **index of every table in the app** (owners are
authoritative for columns, R20), full schemas of the kernel tables, migrations, full-text and
vector tables, the content-addressed blob store, retention, backup and restore, export/import,
"delete everything", integrity checks and disk quotas.

It does not cover: what each module stores beyond the key columns listed here (the owning document
is authoritative for the rest of its columns), the vault's cryptography (L03), session-event
retention and message deletion (L06), embedding spaces and model choice (L11), usage ledger
semantics (L21).

Screens served: Settings → Privacy & data ("Store conversations locally (path, size)", "Export all
data", "Delete all data"), Agent editor → Storage (usage breakdown, limit, "Clear cache"), the
the inbox items of a low disk, and the native dialogs for migration and damaged-database states.

## 2. Data model

### 2.1 Conventions

- One database file `koda.db`. All tables are `STRICT`. Primary keys are `TEXT` prefixed ULIDs
  (L00 §4.1) unless stated; time is `INTEGER` UTC ms; money is `INTEGER` micro-USD; booleans are
  `INTEGER` 0/1 with `CHECK (x IN (0,1))`; JSON is `TEXT` with `CHECK (json_valid(x))`.
- An owner may declare a table `WITHOUT ROWID` (for example L06's `session_events`) or use
  generated stored columns (L21); both are supported by the driver (§5.2).
- A table that an FTS5 external-content table or a `vec0` table indexes must have an explicit
  `INTEGER PRIMARY KEY` column (a rowid alias), and the index keys on that column. An implicit rowid
  is never used as a key, because `VACUUM` and `VACUUM INTO` (backups, exports) may renumber it
  (work#14). Static test over the schema.
- Every mutable entity table has `created_at`, `updated_at` and an integer version column (`rev`,
  or `version` where the owner named it so) incremented on every update; clients send it back as
  `expectedRev` and a mismatch fails with `db.conflict`.
- Soft delete uses `archived_at INTEGER NULL` where the UI can restore; otherwise rows are deleted.
- Foreign keys are declared and enforced (`foreign_keys=ON`); cross-module references use
  `ON DELETE` rules stated by the owner.
- Each table belongs to exactly one owning document/module; only that module's migrations touch it.
- Column lists describe the final shape. A column that references a later milestone's table is
  added by that milestone (R98); the columns the M1 schema leaves out are listed in §5.4, "Columns
  deferred to their owning milestone".

### 2.2 Kernel tables (full columns, owned here unless noted)

**`kernel_meta`** — key/value facts about this data directory.

| Column     | Type    | Null | Default | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------- | ------- | ---- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| key        | TEXT    | no   | —       | PK. `instance.id`, `data.epoch`, `boot.lastShutdown`, `boot.count`, `boot.lastCrashAt`, `boot.stable`, `schema.head`, `created.appVersion`, `backup.lastAt`, `recount.lastAt`, `guardrail.anchor`, `vault.unlockAttempts` (L03 §5.1), `import.lastReport` (§5.10), `settings.firstRunLocale`, `settings.systemLocale`, `settings.legacyReview`, `settings.legacyImportedAt` (L26 §3, §5.1), `search.cursor`, `search.kinds` (L25), `guardrail.legacySealDone` (L03 §5.14, R104), `engine.bootId` (L06 §2.6), `automations.clockMark` (L18 §5.3), `task-runs.replacedAt` (L17 §4.3), `remote.tailnet` (L24 §5.1.1) |
| value      | TEXT    | no   | —       | JSON                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| updated_at | INTEGER | no   | —       |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

`instance.id` (a bare ULID without prefix, L00 §4.1) identifies the data directory and changes
only on "delete everything": a restore or an import keeps the replaced database's value (§4.4 step
8), so an archive or a backup from another machine never brings its source's id. `data.epoch`
(ULID) identifies the timeline of the data: it is minted on create and again whenever the database
is replaced by a restore or an import (§5.8, §5.10). `system.hello` returns both (L01 §3.3).
`guardrail.anchor` (Windows, Linux and headless Cores only) is L03 §5.14's sealed anchor of the
guardrail epoch; on macOS the anchor lives in the Keychain instead. It is excluded from exports.
Creating a fresh database, a restore and an import write it in their sealing step (L03 §5.14
"Sealing step": `{ epoch: 0, reset: <data.epoch>, stateHash }`); on macOS through
`vault.anchorWrite`, and a failed anchor write aborts a restore or an import (§4.4).

**`schema_migrations`**

| Column      | Type    | Null | Default | Notes                                |
| ----------- | ------- | ---- | ------- | ------------------------------------ |
| id          | TEXT    | no   | —       | PK, `YYYYMMDDHHmmss_<module>_<slug>` |
| checksum    | TEXT    | no   | —       | sha256 of the migration's id and SQL |
| applied_at  | INTEGER | no   | —       |                                      |
| app_version | TEXT    | no   | —       | binary that applied it               |
| duration_ms | INTEGER | no   | —       |                                      |

**`settings`** and **`device_settings`** — storage for setting values; the registry of keys,
schemas, defaults and the full column list are L26's (L26 §2, R26). A key without a row has its
registry default; rows are written only when the value differs from the default. `device_settings`
rows of a device are deleted when the device is revoked.

**`events`** — persisted domain events (audit, inbox, triggers, activity). The event catalogue and
consumer cursors are L18's (L18 §2.4–2.6); the table is a kernel table because every module writes
it.

| Column                                                    | Type    | Null | Default | Notes                                                                               |
| --------------------------------------------------------- | ------- | ---- | ------- | ----------------------------------------------------------------------------------- |
| seq                                                       | INTEGER | no   | —       | PK AUTOINCREMENT, global order                                                      |
| id                                                        | TEXT    | no   | —       | `evt_` ULID, UNIQUE                                                                 |
| name                                                      | TEXT    | no   | —       | `<entity>.<past-tense>`                                                             |
| v                                                         | INTEGER | no   | 1       | payload version; the owner upcasts older versions on read                           |
| at                                                        | INTEGER | no   | —       |                                                                                     |
| principal                                                 | TEXT    | no   | —       | L00 §4.2                                                                            |
| agent_id, conversation_id, task_id, automation_id, run_id | TEXT    | yes  | —       | denormalised refs for indexes                                                       |
| entity_kind, entity_id                                    | TEXT    | yes  | —       | for events about other entities (`secret`, `device`, `vault`, `repo`…)              |
| causation_id                                              | TEXT    | yes  | —       | event that caused this one                                                          |
| chain_depth                                               | INTEGER | no   | 0       | automation chain depth (L18 §5.12)                                                  |
| audit                                                     | INTEGER | no   | 0       | 1 for audit events (L03 §5.12)                                                      |
| payload                                                   | TEXT    | no   | `'{}'`  | JSON ≤ 16 KiB, redacted (L03 §5.6); message keys, never prose                       |
| origin                                                    | TEXT    | yes  | —       | null = this Core; `host:<hst_id>` for events mirrored from a host (L18 §2.4, §5.13) |

Indexes: `(name, seq)`, `(agent_id, seq)`, `(task_id, seq)`, `(entity_kind, entity_id, seq)`,
`(at)`, `(audit, at) WHERE audit = 1`.

**`change_feed`** (owner L01)

| Column     | Type    | Null | Default | Notes                                                              |
| ---------- | ------- | ---- | ------- | ------------------------------------------------------------------ |
| change_seq | INTEGER | no   | —       | PK AUTOINCREMENT                                                   |
| topic      | TEXT    | no   | —       | stored collection name (L01 §5.8)                                  |
| entity_id  | TEXT    | yes  | —       | entity id, or the scope of a scoped topic; null = whole collection |
| op         | TEXT    | no   | —       | `upsert \| delete \| invalidate`                                   |
| at         | INTEGER | no   | —       |                                                                    |

Index `(at)` for pruning.

**`idempotency_keys`** (owner L01)

| Column     | Type    | Null | Default | Notes                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ------- | ---- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| key        | TEXT    | no   | —       | PK part                                                                                                                                                                                                                                                                                                                                                                     |
| principal  | TEXT    | no   | —       | PK part                                                                                                                                                                                                                                                                                                                                                                     |
| procedure  | TEXT    | no   | —       |                                                                                                                                                                                                                                                                                                                                                                             |
| input_hash | TEXT    | no   | —       | HMAC-SHA256 of the canonical input under a 32-byte key drawn at boot and held in memory only; a row of an earlier boot (`created_at` before this boot started) is not pruned at boot: it is matched on `(key, principal, procedure)` alone and returns its stored result, its `input_hash` not compared; it expires by the normal TTL (§5.7; L01 §5.10; storage-secrets #1) |
| result     | TEXT    | no   | —       | JSON `CommandResult`                                                                                                                                                                                                                                                                                                                                                        |
| created_at | INTEGER | no   | —       | index for pruning                                                                                                                                                                                                                                                                                                                                                           |

A procedure tagged `sensitive` (L01 §3.2) never has a row here: no result, no input hash; a key
sent with it is ignored (L03 §3 lists them and why each is safe to repeat). So no secret value, no
passphrase and no hash of either is ever stored in this table or in a backup of it.

**`jobs`** — durable background work queue (ingestion, GC, backups, sync, exports). Runs have their
own queue (L06); scheduler fires are rows here (L18).

| Column                                | Type    | Null      | Default    | Notes                                                                |
| ------------------------------------- | ------- | --------- | ---------- | -------------------------------------------------------------------- |
| id                                    | TEXT    | no        | —          | PK `job_` ULID                                                       |
| kind                                  | TEXT    | no        | —          | `blobs.gc`, `blobs.reconcile`, `storage.backup`, `knowledge.ingest`… |
| payload                               | TEXT    | no        | `'{}'`     | JSON                                                                 |
| status                                | TEXT    | no        | `'queued'` | `queued \| leased \| done \| failed \| dead \| cancelled`            |
| priority                              | INTEGER | no        | 0          | higher first                                                         |
| run_at                                | INTEGER | no        | —          | not before                                                           |
| attempts                              | INTEGER | no        | 0          |                                                                      |
| max_attempts                          | INTEGER | no        | 5          | 1–20                                                                 |
| progress                              | TEXT    | yes       | —          | JSON `{ done, total, phase }`                                        |
| dedup_key                             | TEXT    | yes       | —          | UNIQUE among non-terminal rows (partial index)                       |
| portable                              | INTEGER | no        | 0          | 1 = kept in exports (§5.10)                                          |
| last_error                            | TEXT    | yes       | —          | JSON `KodaError`                                                     |
| created_at / updated_at / finished_at | INTEGER | no/no/yes | —          |                                                                      |

Indexes: `(status, run_at, priority)`, unique `(dedup_key) WHERE status IN ('queued','leased')`.
`leased` means "taken by a worker of this process". There are no lease timeouts or heartbeats: the
Core is the only process that runs jobs, and at boot every `leased` row returns to `queued` with
`attempts + 1` (core#43). Retry backoff: `min(2^attempts × 1 s, 1 h)` ± 20 % jitter; after
`max_attempts` → `dead`.

A handler can supply a synchronous readiness check for its job kind (R543).
Evaluate readiness before opening the lease transaction. Select the highest-priority
due job among ready kinds in the existing order. An ineligible row remains queued
with its payload, schedule, attempt count and cancellation rights unchanged. On a
normal boot an unlock wakes the runner. Safe mode retains manual dispatch.

Named mutual exclusion inside the Core (per compaction, per account sync, per blob hash) uses
in-memory mutexes from `kernel/mutex`; there is no `locks` table (core#43). The data-dir lock is a
file (L01 §4.3).

**`blobs`** — columns shared with L14 (L14 §2 uses the same table; L02 owns the store mechanics).

| Column         | Type    | Null | Default | Notes                                                                                 |
| -------------- | ------- | ---- | ------- | ------------------------------------------------------------------------------------- |
| id             | TEXT    | no   | —       | PK `blb_<sha256 hex>` (contract `BlobIdSchema`)                                       |
| size_bytes     | INTEGER | no   | —       |                                                                                       |
| mime           | TEXT    | no   | —       | sniffed (L14 §5.2)                                                                    |
| zero_ref_since | INTEGER | yes  | —       | set by trigger when the last `blob_refs` row is deleted; cleared when one is inserted |
| status         | TEXT    | no   | `'ok'`  | `ok \| corrupt \| missing` (§5.9)                                                     |
| verified_at    | INTEGER | yes  | —       | last hash verification                                                                |
| created_at     | INTEGER | no   | —       |                                                                                       |

Index `(zero_ref_since) WHERE zero_ref_since IS NOT NULL`. The reference set is the truth; a
reference count is a query (`SELECT count(*) FROM blob_refs WHERE blob_id = ?`).

**`blob_refs`**

| Column     | Type    | Null | Default | Notes                                                                            |
| ---------- | ------- | ---- | ------- | -------------------------------------------------------------------------------- |
| blob_id    | TEXT    | no   | —       | FK `blobs(id)` ON DELETE RESTRICT                                                |
| owner_kind | TEXT    | no   | —       | registered in `src/contracts/blob-owners.ts` by the owning document (list below) |
| owner_id   | TEXT    | no   | —       |                                                                                  |
| created_at | INTEGER | no   | —       |                                                                                  |

PK `(blob_id, owner_kind, owner_id)`; index `(owner_kind, owner_id)`. Owners insert and delete refs
in the same transaction as the owning row; the `blobs.reconcile` job (L14, §5.6) repairs drift.
Registered `owner_kind` values: `upload`, `attachment`, `derivative`, `artifact_version`, `artifact_download`,
`knowledge_item`, `template_skill`, `audio_block`, `image_block` (L14); `skill_file` (L12); `tool_result` (L08); `link_preview` (L03);
`file_preimage`, `session_event` (L06); `compaction_summary`, `turn_context` (L07); `avatar` (L16,
L26); `mcp_lock` (L15, internal only, R731), `terminal_scrollback` (L20); `automation_payload` (L18); `computer_frame` (L23 §5.10, the id of the computer session); `export` (§5.10). A document adding
a value adds it here in the same change.

A requested link preview owns its local image blobs for 24 hours after the latest use.
The owner id is a digest of the page URL and optional message id. Garbage collection expires
only those cache references, then applies the usual zero-reference grace period. Tool-generated
previews keep the normal tool-result ownership.

**`secrets`** (behaviour in L03 §5.1–5.4)

| Column                  | Type    | Null | Default | Notes                                                                                                                                                                                                               |
| ----------------------- | ------- | ---- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id                      | TEXT    | no   | —       | PK `sec_` ULID; referenced as `secret://sec_…`                                                                                                                                                                      |
| kind                    | TEXT    | no   | —       | `api-key \| oauth-token \| oauth-refresh \| password \| login \| ssh-key \| ssh-passphrase \| env \| webhook-secret \| link-token \| token \| generic`                                                              |
| label                   | TEXT    | no   | —       | shown name, e.g. "Anthropic key"                                                                                                                                                                                    |
| owner_kind              | TEXT    | yes  | —       | `provider \| account \| mcp \| host \| automation \| agent \| remote \| workspace \| computer`                                                                                                                      |
| owner_id                | TEXT    | yes  | —       |                                                                                                                                                                                                                     |
| hint                    | TEXT    | yes  | —       | L03 §5.3; only for `api-key`/`env`; null otherwise                                                                                                                                                                  |
| allowed_origins         | TEXT    | yes  | —       | JSON array of origins the value may be sent to (L03 §5.4); required for agent-requested and `login` secrets                                                                                                         |
| requested_by_agent      | TEXT    | yes  | —       | `agt_` id when an agent requested it through `request_secret`; only that agent's runs may use the ref (L03 §5.4)                                                                                                    |
| key_id                  | TEXT    | no   | —       | FK `vault_keys(id)`                                                                                                                                                                                                 |
| nonce                   | BLOB    | no   | —       | 12 bytes                                                                                                                                                                                                            |
| ciphertext              | BLOB    | no   | —       | AES-256-GCM output incl. 16-byte tag                                                                                                                                                                                |
| revealable              | INTEGER | no   | 0       | L03 §5.3                                                                                                                                                                                                            |
| allow_on_hosts          | INTEGER | no   | 0       | `login` only: the value may be sent to a host browser for one fill (L03 §5.3 "Allow on hosts"); local-only switch                                                                                                   |
| status                  | TEXT    | no   | `'ok'`  | `ok \| unreadable \| orphaned`: `unreadable` = the row's AEAD failed under its own key (L03 §5.1); `orphaned` = a vault reset deleted the value (`ciphertext` zero-length, `key_id` moved to the new key, L03 §5.2) |
| expires_at              | INTEGER | yes  | —       | OAuth tokens                                                                                                                                                                                                        |
| last_used_at            | INTEGER | yes  | —       |                                                                                                                                                                                                                     |
| created_at / updated_at | INTEGER | no   | —       |                                                                                                                                                                                                                     |
| rev                     | INTEGER | no   | 1       |                                                                                                                                                                                                                     |

Index `(owner_kind, owner_id)`.

**`vault_keys`**

| Column               | Type    | Null | Default    | Notes                                                          |
| -------------------- | ------- | ---- | ---------- | -------------------------------------------------------------- |
| id                   | TEXT    | no   | —          | PK `vk_` ULID                                                  |
| status               | TEXT    | no   | `'active'` | `active \| retired`; exactly one active (partial unique index) |
| wrap_method          | TEXT    | no   | —          | `safe-storage \| passphrase-scrypt` (L03 §5.1)                 |
| wrapped_key          | BLOB    | no   | —          | the data key sealed by the wrap method                         |
| kdf_params           | TEXT    | yes  | —          | JSON `{ N, r, p, salt }` for passphrase                        |
| recovery_wrapped_key | BLOB    | yes  | —          | optional second wrap by recovery passphrase (L03 §5.2)         |
| recovery_kdf_params  | TEXT    | yes  | —          |                                                                |
| check_value          | BLOB    | no   | —          | AEAD of a constant; verifies an unwrap                         |
| created_at           | INTEGER | no   | —          |                                                                |
| retired_at           | INTEGER | yes  | —          |                                                                |

### 2.3 Table index (whole app)

An index only (R20): the owner column names the L-doc whose §2 is authoritative for every column.
"Key columns" lists the primary key and the columns other modules rely on. A document that adds,
renames or drops a table updates this index in the same change (static test, §10).

| Table                                                                                                                                                                                                                                                                                                            | Owner                                                     | Purpose                                                                                                  | Key columns                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| kernel_meta, schema_migrations, events, jobs, blobs, blob_refs                                                                                                                                                                                                                                                   | L02 (event catalogue L18, blob owners L14)                | kernel                                                                                                   | §2.2                                                                                                                   |
| settings, device_settings                                                                                                                                                                                                                                                                                        | L26 (kernel tables)                                       | setting values                                                                                           | `key` / `principal`+`key`                                                                                              |
| change_feed, idempotency_keys                                                                                                                                                                                                                                                                                    | L01                                                       | kernel                                                                                                   | §2.2                                                                                                                   |
| secrets, vault_keys                                                                                                                                                                                                                                                                                              | L03 (columns in §2.2 here)                                | vault                                                                                                    | §2.2                                                                                                                   |
| trusted_folders, media_allowlist, secure_forms, guardrail_narrowings                                                                                                                                                                                                                                             | L03                                                       | folder trust; image hosts; pending secret requests; narrowings made while locked                         | `path` / `host` / `id` `sfm_` / `id`                                                                                   |
| provider_connections, provider_credentials, models, catalogue_snapshots, model_overrides, price_rules, usage_windows, usage_window_history, plan_periods, model_defaults                                                                                                                                         | L04                                                       | providers and models                                                                                     | `id` `prv_` / `id`, `connection_id`, `secret_id`, `config_dir` / …                                                     |
| runtime_authorizations                                                                                                                                                                                                                                                                                           | L05                                                       | MAC-covered digest for each reviewed CLI launch choice (R2366)                                           | `id`                                                                                                                   |
| runtime_installs, acp_agents, runtime_sessions, runtime_disclosures, runtime_full_access_acks                                                                                                                                                                                                                    | L05                                                       | CLIs; per-session runtime state                                                                          | `kind` / `id` `acp_` / `session_id`+`agent_id` (core#22) / per L05                                                     |
| conversations, sessions, runs, steps, session_events                                                                                                                                                                                                                                                             | L06                                                       | conversations, runtime contexts, turns, the log                                                          | `id` `cnv_` / `id` `ses_` / `id` `run_` / `id` `stp_` / `session_id`+`seq`                                             |
| engine_external_deliveries                                                                                                                                                                                                                                                                                       | L06                                                       | accepted external delivery receipts                                                                      | `thread_key`+`delivery_id`                                                                                             |
| messages, message_reactions, projections                                                                                                                                                                                                                                                                         | L06 (projections)                                         | transcript                                                                                               | `id` `msg_`, `conversation_id`, `ord` / `message_id`+`emoji`+`actor` / `name` (projector version marker)               |
| processes, checkpoints, file_preimages                                                                                                                                                                                                                                                                           | L06                                                       | child processes; rewind points                                                                           | `id` `prc_`, `boot_id` / `id` `chk_` / `checkpoint_id`+`path`                                                          |
| conversation_members                                                                                                                                                                                                                                                                                             | L19                                                       | agents in a conversation                                                                                 | `conversation_id`+`agent_id`                                                                                           |
| channel_requests, workers                                                                                                                                                                                                                                                                                        | L19                                                       | channel routing and worker runs                                                                          | `id` / `run_id`                                                                                                        |
| compactions, context_prunes, context_snapshots, context_sent_results, message_token_estimates, section_token_cache, token_calibration                                                                                                                                                                            | L07                                                       | compaction records and token caches                                                                      | `id` `cmp_` / `session_id` / …                                                                                         |
| tool_definitions, tool_definitions_fts, tool_calls, shell_jobs, session_tools, agent_inputs                                                                                                                                                                                                                      | L08                                                       | tools, calls, background shell jobs                                                                      | `name` / FTS5 copy of `name`, `description` / `step_id` / `id` `shj_` / `session_id`+`tool_name`                       |
| tool_call_sealed_args                                                                                                                                                                                                                                                                                            | L08                                                       | sealed original arguments for exact replay of redacted calls                                             | `step_id` (FK to `tool_calls`, cascade on delete)                                                                      |
| approval_retry_waits                                                                                                                                                                                                                                                                                             | L09                                                       | one-turn retry waits lost on restart                                                                     | `run_id`                                                                                                               |
| sandbox_commands, sandbox_instruction_files                                                                                                                                                                                                                                                                      | L09                                                       | pending command scans and quarantined instruction versions                                               | `id` / `command_id` + `path`                                                                                           |
| chat_mode_grants, guardrail_rules, approvals, guardrail_decisions, session_taint, run_urls, tainted_files, guardrail_first_use, guardrail_recipients, egress_hosts, budgets, budget_state, run_budget_extensions, guardrail_state, unsandboxed_targets                                                           | L09 (R3: the only budget table)                           | rules, approvals, taint, egress, budgets, kill switch                                                    | `id` `rul_` / `id` `apr_`, `kind`, `run_id` (nullable), `answerable_by` / … / `id` `bud_`                              |
| agents, agent_instruction_versions, agent_extra_dirs, agent_storage_usage, agent_activity, agent_templates, agent_template_skills, agent_drafts, agent_imports, agent_tombstones, onboarding_created_agents                                                                                                      | L10 (`agent_storage_usage`, `agent_activity` projections) | agents                                                                                                   | `id` `agt_`, `storage_limit_bytes` / …                                                                                 |
| memories, memory_revisions, memories_fts, embedding_spaces, vec_memory_&lt;ems&gt;, vec_chunks_&lt;ems&gt;                                                                                                                                                                                                       | L11 (R9: embedding spaces)                                | memory; embedding spaces and their vector tables                                                         | `seq` INTEGER PK, `id` `mem_` / … / `id` `ems_` / `rowid` = `memories.seq` / `rowid` = chunk id                        |
| skills, skill_versions, agent_disabled_skills, skill_materializations, skill_writes, skill_external_edits, skills_fts                                                                                                                                                                                            | L12                                                       | skills                                                                                                   | `id` `skl_` / `skill_id`+`version` / …                                                                                 |
| knowledge_items, knowledge_docs, knowledge_chunks, knowledge_chunks_fts, embedding_cache                                                                                                                                                                                                                         | L13                                                       | knowledge sources, documents, chunks                                                                     | `id` `kno_`, `source_brand`, `source_account_id` / … / chunk `id` INTEGER PK                                           |
| tool_result_images                                                                                                                                                                                                                                                                                               | L08                                                       | Ordered image derivatives of tool results                                                                | `step_id` + `ord`                                                                                                      |
| native_tool_files                                                                                                                                                                                                                                                                                                | L08                                                       | Private file results of native tool calls                                                                | `step_id` + `blob_id`                                                                                                  |
| cli_attachment_copies                                                                                                                                                                                                                                                                                            | L14                                                       | local receipts for temporary CLI copies, excluded from backups and exports                               | `dir`                                                                                                                  |
| artifact_untracked                                                                                                                                                                                                                                                                                               | L14                                                       | fingerprints of files evicted from tracking                                                              | `agent_id` + `path_hash`                                                                                               |
| blob_derivatives, uploads_pending, message_attachments, artifacts, artifact_versions                                                                                                                                                                                                                             | L14                                                       | derivatives, uploads, attachments, artifacts                                                             | `source_blob_id`+`kind`+`params` / `id` `upl_` / `message_id`+`ord` / `id` `art_` / …                                  |
| mcp_runtimes, mcp_runtime_failures                                                                                                                                                                                                                                                                               | L15                                                       | installed managed runtimes and rejected archive pins                                                     | `kind` / `kind`+`sha256`                                                                                               |
| mcp_servers, mcp_tools, mcp_oauth_clients, mcp_oauth_grants, mcp_registry_cache, mcp_elicitations                                                                                                                                                                                                                | L15                                                       | MCP servers, tools, OAuth, registry, elicitations                                                        | `id` `mcp_` / `server_id`+`name` / `id` `oac_` / `id` `ogr_` / … / `id` `eli_`                                         |
| integration_accounts, integration_account_agents, integration_grants, integration_scope_policy, integration_activity, integration_host_grants                                                                                                                                                                    | L16                                                       | accounts and agent access                                                                                | `id` `acc_` / … / `id` `iac_` / `id` `ihg_`                                                                            |
| integration_postgres                                                                                                                                                                                                                                                                                             | L16 (R2348)                                               | signed transport decision and nullable privilege probe                                                   | `account_id`                                                                                                           |
| integration_connection_details                                                                                                                                                                                                                                                                                   | L16 (R737)                                                | connection method and field bindings, deleted with the account                                           | `account_id`                                                                                                           |
| tasks, task_labels, task_subtasks, task_links, task_events, task_runs, task_conversations, task_link_suggestions, task_key_counter, task_sync_outbox, task_source_links, task_development, workflow_states, workflow_labels, workflow_rules, task_field_holds                                                    | L17 (`task_development` projection)                       | tasks and workflow                                                                                       | `id` `tsk_`, `key_n` / `task_id` / …                                                                                   |
| automations, automation_runs, webhook_deliveries, event_polls, event_subscriptions, event_items, event_keys, event_cursors, bridge_pairings, bridge_codes, bridge_chats, automation_handled_keys, bridge_drops, bridge_chat_buffer, bridge_settings, bridge_replies, bridge_inbox, bridge_cursors, vendor_writes | L18                                                       | automations, routines, triggers, event intake, chat bridge                                               | `id` `aut_`/`rtn_` / `id` `arn_` / … / `id` `evs_` / … / `consumer`                                                    |
| repos, worktrees, git_profiles, review_notes, issue_links, pipeline_explanations, forge_objects, forge_sync, koda_pulls, terminals                                                                                                                                                                               | L20                                                       | code                                                                                                     | `id` `rep_` / `id` `wtr_` / `id` `gpr_` / `id` `rvn_` / … / `id` `pxp_` / … / `id` `trm_`                              |
| usage_events, usage_cumulative, usage_hourly, usage_alert_rules, usage_alert_state, usage_projection_state                                                                                                                                                                                                       | L21 (`usage_hourly` projection)                           | ledger and alerts                                                                                        | `id` `use_`, `purpose`, `run_id`, `host_id` / …                                                                        |
| sync_jobs                                                                                                                                                                                                                                                                                                        | L22                                                       | what `StatusSnapshot.sync` summarises                                                                    | `id`, `kind`, `target_id`                                                                                              |
| browser_profiles, computer_sessions                                                                                                                                                                                                                                                                              | L23                                                       | browser profiles; computer-use sessions                                                                  | `id` `bpr_` / `id` `cus_`                                                                                              |
| remote_devices, remote_pairings, remote_push_subscriptions, remote_blocks                                                                                                                                                                                                                                        | L24                                                       | paired devices, pairing, push, lockouts                                                                  | `id` `dev_`, `public_key`, `scopes`, `state`, `expires_at` / `id` `pai_` / …                                           |
| hosts, host_forwards, host_sync, host_runs, host_approvals, host_installs, host_vault_index, host_delegations, host_home_calls                                                                                                                                                                                   | L24b                                                      | SSH hosts, forwards, remote-core sync, dispatch outbox, autonomy installs, host vault index, delegations | `id` `hst_` / `id` `pfw_` / `host_id` / `run_id` / `automation_id` / `host_id`+`ref` / `call_id` / `host_id`+`call_id` |
| link_state, link_tombstones, link_dedupe, link_installs, link_templates, link_automation_runs, install_tombstones, host_vault, autonomy_state, deferred_home_calls, host_oauth_grants, worker_results, link_runs, link_sessions                                                                                  | L24b (host Core database only, §2.7)                      | host side of the link, installs, host vault, autonomy, deferred home calls                               | see L24b §2.7                                                                                                          |
| mirror_blobs                                                                                                                                                                                                                                                                                                     | L24b (desktop, §2.7)                                      | files of mirrored messages whose bytes are still on the host                                             | `message_id`+`blob_id`                                                                                                 |
| search_docs, search_fts, inbox_items, notification_log, search_titles_tri, needs_you                                                                                                                                                                                                                             | L25                                                       | unified search; inbox; notifications sent                                                                | `rowid` INTEGER PK / `id` `inb_`, `kind` / `inbox_item_id`+`target`                                                    |
| profile                                                                                                                                                                                                                                                                                                          | L26                                                       | the local user                                                                                           | `id` = `usr_local`                                                                                                     |

Round 8 (review 06) schema additions, authoritative in their owner's §2 (listed here so the
static test of §10 and the M-milestone migrations find them): table `vendor_writes` (L18 §2.3, PK
`(source, account_id, vendor_id)`, 30 days); columns `agents.external_runtime_acks` (L10 §2, a
covered column, L03 §5.14), `file_preimages.after_sha256` (L06 §2.6), `egress_hosts.source` (L09
§2.4), `media_allowlist.path_prefix` (L03 §2), `mcp_servers.oauth_allowed_origins_json`,
`mcp_servers.url_ref` and the `{ ref }` entries of `mcp_servers.args_json` (L15 §2.1),
`mcp_tools.rejected_hash` (L15 §2.2), `integration_host_grants.integration_id`,
`integration_host_grants.account_label` and `integration_host_grants.account_id` made nullable with
`ON DELETE SET NULL` (L16 §2.2), `event_subscriptions.last_throttled_at` and
`automations.last_fingerprint` (L18 §2), `channel_requests.followup_run_id` and
`channel_requests.followup_round` (L19 §2), `repos.git_config_hash` and `worktrees.origin_pull_head`
(L20 §2), `host_sync.remote_data_dir_id`, `host_runs.grants_run_id` and `host_runs.bundle_sha256` (L24b
§2), and `kernel_meta` keys `import.lastReport` and `vault.unlockAttempts` (§2.2).

Retired names that must not appear in any schema or document: `locks` (core#43), `budget_limits` (R3: the table is `budgets`),
`runtime_threads` (core#22), `conversation_reads` (core#41; the read marker is L06's
`conversations.last_read_ord`), `knowledge_jobs` (jobs live in `jobs`), `vec_<space_id>` (R9).

Files that are not tables but are owned data: the integration catalogue
(`resources/catalogue/integrations.json`, L16), the plan catalogue (L21), CLI config homes
(`runtimes/`, L05), browser profiles (L23), MCP package directories and logs (L15). Skills live only
in the database and blobs (R12); files are materialised per session by L12.

### 2.4 Projections

Tables marked _projection_, all `*_fts` tables and all `vec_*` tables can be rebuilt from their
sources by their owners; `storage.rebuildProjections` (§3) asks each owner to do so, whatever the
order of the names: the search index and the vectors come last, because they read what the others
write. The messages are built again one session in each transaction. For the vectors the owner starts
to look for the ones that are missing; the job does not wait for the model (R5600).

## 3. Contract

| Name                         | Kind                     | Input                                                                                                                                                      | Output                                                                                                                                                                                                                                                                                                  | Access                         | Errors                                                                                                                 |
| ---------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `storage.stats`              | query                    | `{}`                                                                                                                                                       | `{ dataDir, dbBytes, walBytes, blobsBytes, blobCount, backupsBytes, logsBytes, cacheBytes, browserProfilesBytes, mcpBytes, runtimeBytes, workspaceBytes, freeDiskBytes (null when the volume cannot be measured), diskState: 'ok'\|'low'\|'full'\|'critical' }`; L26 `app.storageStats` is a view of it | local-only                     | —                                                                                                                      |
| `storage.listBackups`        | query                    | `{}`                                                                                                                                                       | `{ items: { id, kind: 'pre-migrate'\|'pre-update'\|'daily'\|'manual'\|'pre-restore'\|'pre-import'\|'rolled-back', bytes, schemaHead, appVersion, createdAt }[] }`; `id` is an opaque token minted by the Core, never a path                                                                             | local-only                     | —                                                                                                                      |
| `storage.backup`             | command                  | `{}`                                                                                                                                                       | `{ jobId }` (kind `manual`)                                                                                                                                                                                                                                                                             | local-only                     | `storage.disk_full`                                                                                                    |
| `storage.restore`            | command                  | `{ backupId, confirm: 'restore' }`                                                                                                                         | `{ ok: true }`, then the Core restarts; after restart `storage.lastImportReport` (`source = 'restore'`) lists the permissions and devices reset (§5.8)                                                                                                                                                  | local-only, native confirm     | `db.newer_than_app`, `db.corrupt`                                                                                      |
| `storage.deleteBackup`       | command                  | `{ id }` (any kind, including `pre-restore`, `pre-import` and `rolled-back` copies)                                                                        | `{ ok: true, freedBytes }`                                                                                                                                                                                                                                                                              | local-only, native confirm     | `rpc.not_found`                                                                                                        |
| `storage.export`             | command                  | `{ destination: PathGrant or { pick: true }, includeWorkspaceFiles: boolean = false }` (the grant is minted from the save dialog, `os.pickSave`, L03 §5.8) | `{ jobId }`                                                                                                                                                                                                                                                                                             | local-only, native confirm     | `storage.disk_full`, `storage.invalid_destination`, `path.grant_invalid`                                               |
| `storage.inspectImport`      | command                  | `{ archive: PathGrant }` (minted from `os.pickFiles`, L03 §5.8)                                                                                            | `{ archiveId, manifest, warnings, agents: { id, name, sessions: number }[] }`; `manifest` is the manifest summary (without its entry list, plus `entryCount`, `totalBytes`); `warnings` are message keys; `archiveId` is bound to the calling client and valid 30 min                                   | local-only                     | `export.invalid_archive`, `import.newer_than_app`, `import.schema_mismatch`, `path.grant_invalid`                      |
| `storage.import`             | command                  | `{ archiveId, confirm: 'replace' }`                                                                                                                        | `{ jobId }`, then the Core restarts; after restart `storage.lastImportReport` lists what was disabled                                                                                                                                                                                                   | local-only, native confirm     | `export.invalid_archive`, `import.newer_than_app`, `import.schema_mismatch`, `storage.disk_full`, `path.grant_invalid` |
| `storage.importAgents`       | command                  | `{ archiveId, agentIds: string[], include: { memory: boolean = false, knowledgeFiles: boolean = false, conversations: boolean = false } }`                 | `{ jobId }`; each agent then appears as an L10 import review (`imp_…`) the user commits or discards                                                                                                                                                                                                     | local-only                     | `export.invalid_archive`, `import.newer_than_app`, `import.schema_mismatch`, `storage.disk_full`, `path.grant_invalid` |
| `storage.lastImportReport`   | query                    | `{}`                                                                                                                                                       | `{ source: 'import' \| 'restore', importedAt, disabled: { kind, id, labelKey }[], endpoints: { connectionId, baseUrl }[], devicesRevoked: number } \| null` (read from `kernel_meta` `import.lastReport`, §5.10)                                                                                        | local-only                     | —                                                                                                                      |
| `storage.wipe`               | command                  | `{ confirm: 'delete-all', alsoWorkspaceFiles: boolean = false }`                                                                                           | `{ results: { step, target, ok, errorKey?, integrationId?, revokeUrl? }[] }` (≤ 256 rows), then the Core restarts (§5.11)                                                                                                                                                                               | local-only, native confirm     | —                                                                                                                      |
| `storage.checkIntegrity`     | command                  | `{ full: boolean = false }`                                                                                                                                | `{ jobId }`                                                                                                                                                                                                                                                                                             | local-only                     | —                                                                                                                      |
| `storage.rebuildProjections` | command                  | `{ which: ('fts'\|'vectors'\|'messages'\|'inbox'\|'usage'\|'development'\|'agent-storage')[] }`                                                            | `{ jobId }`                                                                                                                                                                                                                                                                                             | local-only                     | —                                                                                                                      |
| `storage.recount`            | command                  | `{ agentId? }`                                                                                                                                             | `{ jobId }` (L10 §5.7 categories)                                                                                                                                                                                                                                                                       | remote-allowed, scope `manage` | —                                                                                                                      |
| `storage.clearCache`         | command                  | `{ agentId? }`                                                                                                                                             | `{ freedBytes }` (L10 §5.7 semantics)                                                                                                                                                                                                                                                                   | remote-allowed, scope `manage` | —                                                                                                                      |
| `jobs.watch`                 | stream                   | `{ jobId, streamId? }`                                                                                                                                     | `snapshot` frames of `{ status, progress, error? }`, then `end` with reason `completed` (L01 §3.4)                                                                                                                                                                                                      | remote-allowed, scope `read`   | `rpc.not_found`                                                                                                        |
| `blobs.resolve`              | HostBridge (main → Core) | `{ id }`                                                                                                                                                   | `{ path, mime, size }` or not-found                                                                                                                                                                                                                                                                     | internal                       | —                                                                                                                      |

`storage.export`, `storage.import`, `storage.wipe` and `storage.restore` require `local-desktop`, a
typed confirmation value, and a native confirmation dialog (`storage.deleteBackup` the native
dialog only) shown by main through the main bridge
`os.confirm` (L01 §3.6, L03 §3), so neither a stray call nor a compromised renderer can run them.
These five declare `nativeConfirm` (L01 §3.2) and, with `storage.inspectImport` (which reads and
hashes a possibly large archive), have the 600 000 ms user-wait `timeoutMs`.
Blob URLs for clients come from L14's `blobs.url`; desktop URLs are `koda-blob://<id>` (§5.6).

Internal ports offered to other modules: `db.write(fn)`, `db.writeDurable(fn)`,
`db.writeBatches(rows, opts)` (§5.3); `storage.assertQuota(agentId, bytes)` (§5.12);
`blobs.put(stream, owner)` / `blobs.open(id)` (§5.6, used through L14).

Domain events: `storage.migrated { from, to, ms }`, `storage.backup_created { kind, bytes }`,
`storage.integrity_failed { check, detailKey }` (inbox), `storage.disk_low { freeBytes }` (inbox),
`storage.disk_recovered { freeBytes }`,
`storage.backup_failed` (inbox), `storage.exported { bytes, includeWorkspaceFiles }` (audit), `storage.imported { disabledCount }`
(audit, inbox), `storage.restored { resetCount, devicesRevoked }` (audit), `storage.backup_deleted
{ id, kind }` (audit), `storage.wiped { results }` (audit, written into the new
database; at most 256 rows, truncated to fit the 16 KiB event payload limit of §2.2: failed rows
are kept first, and when rows are left out the last row is `{ step: 'truncated', target: '<number
of rows left out>', ok: true }`).

L10 §3.4 owns the domain events `agent.storage_status_changed` and `agent.output_dir_unavailable`
(L18 §2.6, R27). A quota warning is an inbox projection of an upward storage status change.
A refused write carries the corresponding error code (§3.1). The M3 agent store persists the
limit and output directory, writes enforce them since M4, and the inbox tells both events since M7
(L25 §5.2).

Topics: `settings` (storage settings), `agents` / `agent:<id>` (storage breakdown changes).

### 3.1 Error codes defined here

| Code                          | Retryable | Meaning                                                                                                            |
| ----------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------ |
| `db.newer_than_app`           | no        | the DB has a migration this binary does not know (`params.appVersion`)                                             |
| `db.migration_tampered`       | no        | an applied migration's checksum differs                                                                            |
| `db.migration_failed`         | no        | a migration threw or the FK check failed                                                                           |
| `db.sqlite_too_old`           | no        | the SQLite library is older than 3.45 (§5.2; `params.version`)                                                     |
| `db.conflict`                 | no        | `expectedRev` mismatch                                                                                             |
| `db.corrupt`                  | no        | integrity check failed or `SQLITE_CORRUPT`                                                                         |
| `db.readonly`                 | yes       | disk state `critical` (§5.12)                                                                                      |
| `db.busy`                     | yes       | a foreign process held the write lock for more than `busy_timeout` (§5.2)                                          |
| `storage.disk_full`           | yes       | disk state `full` or `SQLITE_FULL`                                                                                 |
| `storage.workspace_full`      | no        | workspace quota reached (§5.12)                                                                                    |
| `storage.invalid_destination` | no        | export destination inside the data dir or not writable                                                             |
| `storage.blob_missing`        | no        | blob file absent                                                                                                   |
| `storage.blob_corrupt`        | no        | blob hash mismatch                                                                                                 |
| `storage.quota_exceeded`      | no        | a write would exceed this agent's storage limit (§5.12, M4)                                                        |
| `storage.dir_unavailable`     | yes       | a folder is unavailable for a write (L10 §6, M4); it can come back, as a disk does (R5459)                         |
| `storage.busy`                | no        | another restore, import or wipe runs, or a committed swap waits for the restart (§4.4)                             |
| `export.invalid_archive`      | no        | archive failed a §5.10 check (first problems in `params`)                                                          |
| `import.newer_than_app`       | no        | archive schema head unknown to this binary                                                                         |
| `import.schema_mismatch`      | no        | archive `sqlite_schema` differs from this binary's schema at that head                                             |
| `data.replaced`               | no        | a run was cancelled because the database was restored or imported (§4.4 sealing); reason code on `runs.error_code` |

At M4, `storage.assertQuota` must throw `storage.quota_exceeded` with
`{ agentId, usedBytes, limitBytes }` (L10 §5.7). L25 §5.2 maps the corresponding status transition
to the inbox.

## 4. State machines

### 4.1 Blob

All transitions that touch the file or the row of one hash run under that hash's in-process mutex
(§5.6). A ref is inserted without that mutex (a plain row write in its owner's transaction), so
GC's row delete checks the refs again in its own statement: a ref inserted after the file was
unlinked keeps the row, set `missing` (repaired by the next write of the same bytes), and GC
never yields between the unlink and that delete outside crash injection.

| State                    | Event                                                                                                    | Next                                                                                                           | Trigger          |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------- |
| (none)                   | write completes and first ref inserted, one transaction                                                  | ok, referenced                                                                                                 | owner module     |
| ok, referenced           | last ref deleted                                                                                         | ok, `zero_ref_since = now` (trigger)                                                                           | owner module     |
| ok, `zero_ref_since` set | new ref inserted                                                                                         | ok, referenced (`zero_ref_since = null`)                                                                       | owner module     |
| ok, `zero_ref_since` set | GC and `now − zero_ref_since ≥ 24 h` and not protected (§5.8)                                            | deleted (file unlinked, then row deleted)                                                                      | `blobs.gc` job   |
| ok, referenced           | its last ref, an `artifact_version` ref, is released by L14's version pruning (20-version or 500 MB cap) | deleted in the same job run, without the 24 h grace and without the backup protection of §5.8 (agents-data #6) | L14 artifact job |
| ok                       | verification hash mismatch                                                                               | corrupt                                                                                                        | integrity job    |
| ok                       | file absent on read                                                                                      | missing                                                                                                        | reader           |
| corrupt / missing        | same content written again                                                                               | ok (the writer replaces the file by rename)                                                                    | any writer       |
| row present, no file     | GC finds it with zero refs (crash between unlink and delete)                                             | deleted (row)                                                                                                  | `blobs.gc` job   |

### 4.2 Database health

| State     | Event                                  | Next                                                    |
| --------- | -------------------------------------- | ------------------------------------------------------- |
| healthy   | `quick_check`/`integrity_check` ≠ `ok` | damaged                                                 |
| healthy   | free disk < 100 MiB                    | read-only                                               |
| read-only | free disk ≥ 200 MiB                    | healthy                                                 |
| damaged   | backup restored                        | healthy                                                 |
| damaged   | user dismisses                         | damaged (writes continue; the weekly check tells again) |

### 4.3 Migration run

| State      | Event                                | Next                                                   |
| ---------- | ------------------------------------ | ------------------------------------------------------ |
| checking   | DB has unknown migration id          | refused (`db.newer_than_app`)                          |
| checking   | applied checksum differs             | refused (`db.migration_tampered`)                      |
| checking   | none pending                         | done                                                   |
| checking   | pending, free disk insufficient      | refused (`storage.disk_full`)                          |
| checking   | pending                              | backing-up                                             |
| backing-up | `VACUUM INTO` ok                     | migrating                                              |
| migrating  | migration N ok, more pending         | migrating                                              |
| migrating  | all ok, `foreign_key_check` empty    | done                                                   |
| migrating  | a migration throws or FK check fails | failed (that migration rolled back; earlier ones kept) |

### 4.4 Database replacement (restore and import)

| State      | Event                                                                                                                                                                                                                                                                                                                       | Next                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| requested  | Core drained, WAL checkpointed (`TRUNCATE`), DB closed                                                                                                                                                                                                                                                                      | staging                                                            |
| staging    | current DB copied to `backups/manual/pre-<restore\|import>-<ts>.db` and fsynced                                                                                                                                                                                                                                             | preparing                                                          |
| preparing  | source copied to `koda.db.next`, fsynced, `integrity_check` ok; for an import, the archive's blobs added through the §5.6 write path (bytes re-hashed; an entry whose hash is not its id rejects the archive) and its workspace files copied only where the target does not exist, all before the swap (storage-secrets #9) | sanitizing (import) / sealing (restore)                            |
| sanitizing | `import.sanitize` (§5.10) committed in `koda.db.next`, with the import report written in the same transaction to its `kernel_meta` key `import.lastReport`                                                                                                                                                                  | sealing                                                            |
| sealing    | the sealing step below committed in `koda.db.next` and a new `data.epoch` written, fsynced                                                                                                                                                                                                                                  | swapping                                                           |
| swapping   | `koda.db-wal`, `koda.db-shm` deleted; `koda.db.next` renamed over `koda.db`; directory fsynced                                                                                                                                                                                                                              | done → Core restarts                                               |
| any        | failure or crash before the rename                                                                                                                                                                                                                                                                                          | aborted: old `koda.db` intact; `koda.db.next` deleted at next boot |

**M1 commit marker** (P3). The running Core cannot close its shared writer connection under the
modules that hold prepared statements on it, so `requested` does not close the database: staging,
preparing, sanitizing and sealing run while it stays open (the staging copy is a `VACUUM INTO`, and
`koda.db.next` is a separate file). The commit point is then the atomic write (temp file, fsync,
rename, directory fsync) of `koda.replace.json` (`{ op: 'swap' }`) in the data dir, after which the
Core asks its host to restart (`CoreRestart`: under the desktop supervisor the Core drains and
exits to be started again, `CoreHost.restartNormally`, L01 §4.1; a headless Core logs the request
and the swap happens at its next start). `swapping` runs at the next boot before the
database is opened: with a marker, it deletes `koda.db-wal`/`-shm`, renames `koda.db.next` over
`koda.db`, fsyncs the directory and deletes the marker; without one, it deletes any
`koda.db.next`. "Before the rename" in the table above reads "before the marker" in M1.
Restore, import and wipe share `koda.db.next` and the marker, so only one runs at a time: a
restore or an import fails `storage.busy` (not retryable) while another replacement runs or while
a committed marker waits for the restart; a wipe first stops the job runner and waits for the job
in flight (an import or export finishes), then runs alone, and may supersede a committed swap.
`db.busy` stays the foreign-write-lock code of §5.2 (retryable). A restore can also be asked for
while the Core cannot run: main's failed-start dialog leaves `koda.restore-request.json`, and the
next boot stages and seals the newest usable backup and writes the marker before `swapping`
(L01 §11, `applyRestoreRequest`). Crash
points are injected through the module's `FaultPoint` (`replace.afterStaging`,
`replace.afterSealing`, `replace.afterRename`).

**Sealing** (restore and import alike; core3#8). A replaced database must not boot with live work,
or boot recovery would treat it as its own and repeat side effects the source never saw complete
(L06 §6.1). In one transaction in `koda.db.next`, before the swap:

1. every non-terminal run (`queued`, `running`, `waiting_*`, `paused`, `held`, `interrupted`)
   becomes `cancelled` with `error_code = 'data.replaced'` (L06 §3.5), with a `run.state_changed`
   event appended to its session;
2. every pending approval, agent input and secure form is cancelled at the sealing time
   (approvals use `resolution_reason = 'run_stopped'`, L09 §2.2). The report lists each stopped
   run and request. Imports already omit secure forms. Discard one-turn approval retries. Close
   pending and approval-waiting tool calls and their steps as cancelled. An in-flight tool keeps
   an unknown outcome with `data.replaced`, without opening a recovery approval on the destination.
   End unfinished sandbox scans and clear their inventories locally in the staged database.
   Retain instruction fingerprints in quarantine without carrying over approvals (L09 §5.10);
3. every `jobs` row that is not portable (leased, running, or tied to a process, worktree or host
   of the source machine) is deleted;
4. every trigger cursor is set to the sealing time, so nothing that fired before is caught up:
   `automations.last_scheduled_at` = sealing time with `next_run_at` recomputed; `event_polls`
   `watermark`, `cursor`, `etag` and `last_modified` cleared; `event_subscriptions.state` =
   `pending`; `event_keys` kept (L18 §5.2 "Restore and import"); the `triggers` row of
   `event_cursors` moved to the newest event and `kernel_meta` `intake.waiting` removed, so a stored
   event that no automation had seen starts none (R4326); its `task-runs` row removed, so the first boot
   reads how the run of each task ended and returns the tasks that waited for one (L17 §4.3, R4709);
   `kernel_meta` `task-runs.replacedAt` = the newest event, up to which no comment starts an agent
   (R4739);
   every open `automation_runs` row =
   `cancelled`; every `pending`
   `task_sync_outbox` row = `sending` with at least one attempt (not the newer of two values of one
   field), so each open push counts as a lost answer and the marker or
   the upstream value is read before any write (L17 §4.6, R4130, R4289); every `sync_jobs` row deleted
   (L22 §2.1); `automations.runs_on_host` and `host_installs` are kept and reconciled with each
   host at its next link (L24b §4.8);
5. `processes` rows are closed (`ended_at` set) so boot reaps nothing that belongs to the source;
6. guardrail rows (core5#1): a foreign restore and an import apply L03 §5.14's sealing step —
   registry reset actions (already applied by `import.sanitize` for an import), every covered row
   `unsigned`, `guardrail_state` `unsigned` with `epoch = 0` and `row_versions = {}`,
   `guardrail_narrowings` emptied — and write the anchor with the `reset` marker for the new
   `data.epoch` as the `pending` part of the current anchor (so a crash before the swap still boots
   the old database). A restore takes the same-machine branch only when one test made before the
   swap passes: the vault is `unlocked`, the current covered rows are readable and verified, and
   every covered row of the backup verifies under the current key; it then re-versions and re-signs
   **every** covered row of the backup (not only the confirmed wider ones) and advances the anchor
   (§5.8). Anything else — the vault not `unlocked` (a restore chosen from a boot-failure dialog), a
   current database that cannot be read or is newer than the binary, a backup row that fails its
   MAC, a backup whose `vault_keys` this machine cannot unwrap — takes the foreign branch above (L03 §5.14 lifecycle, storage-secrets #4).
   The foreign branch also deletes every `runtime_installs` row (L05 §2.1; detection rebuilds it),
   so no user path recorded in the backup is run. The same rule applies to export and import.
   On replacement, clear ACP trust, reset cached folder and script approvals, discard forge
   polling, detach external threads and close terminal handles. In a validated older schema
   apply the registered reset actions for its tables before publishing the replacement (R2346).
   See [ADR 0135](../../adr/0135-code-runtime-storage.md).
   If the anchor write fails, the replacement is aborted (the `any` row of the table);
7. paired devices (restore only; storage-secrets #10): the sealing transaction calls L24's
   `RemoteDevices.sealRestore` on `koda.db.next` (L24 §5.13 owns the rule): every `remote_devices`
   row of the backup that is absent from the current database, revoked there or there with another
   key or origin (R4792) is revoked
   (`state = 'revoked'`, `revoked_at` = sealing time, L24 §2.1; its key is refused at the next
   handshake, and `remote.device_revoked` with reason `restore` is emitted after the swap), with its
   `remote_push_subscriptions` deleted; when the current database cannot be read, every device of
   the backup is revoked; `remote_pairings` is emptied. The restore's native confirm states the
   count ("N devices will have to be paired again", key `remote.restore_revokes`, param `count`),
   and `storage.lastImportReport.devicesRevoked` carries it;
8. machine-local `kernel_meta` keys (storage-secrets #14): `instance.id` is set to the replaced
   database's value (when the current database cannot be read, the backup's value is kept, which
   for a same-machine backup is the same); `boot.*`, `backup.lastAt` and `recount.lastAt` are
   reset; `guardrail.anchor` is written by step 6 only, and on macOS step 6 writes the Keychain
   item named by the `instance.id` this step sets.

For a live import or foreign restore with a Keychain bridge, the covered writer reserves the
anchor before sealing (ADR 0014). The staged transaction computes the digest and closes before
the bridge receives it. An unreadable anchor, a failed write or a timeout aborts the replacement
before the marker. The import job fails without an automatic retry. Once the marker exists the
old Core refuses covered writes with `data.replaced` until restart. Headless runs and bridges
reporting `unsupported` seal the metadata anchor in the staged transaction.

The failed-start dialog consumes its request once, under the data directory lock. It keeps a
copy of the previous files and uses the foreign-restore sanitizers before opening the backup.
An existing committed swap or wipe takes precedence. On desktop the lock spans any Keychain
round trip and no client attaches until the new database opens. If the bridge fails, the old
files stay in place and the next boot does not replay the request.

Step 3's non-portable kinds are those whose `jobs.portable = 0`; L18 and L22 write no `jobs` rows
of their own. `koda.db.next` may be at any head this binary knows (a backup taken before the
migration that adds `jobs`): each sealing and sanitizing statement runs only when its table
exists there, and the migrations run at the next boot (M1, P3). A static test checks that every table and column named in steps 3–4 and 7–8 exists.

## 5. Rules and limits

### 5.1 Directories

| Purpose                                                             | macOS                                     | Windows                        | Linux                                        |
| ------------------------------------------------------------------- | ----------------------------------------- | ------------------------------ | -------------------------------------------- |
| Desktop data dir (`app.getPath('userData')`)                        | `~/Library/Application Support/Koda`      | `%APPDATA%\Koda`               | `${XDG_CONFIG_HOME:-~/.config}/Koda`         |
| Desktop data dir, unpackaged dev                                    | `…/Koda Dev`                              | `…\Koda Dev`                   | `…/Koda Dev`                                 |
| Headless data dir                                                   | `~/Library/Application Support/koda-core` | `%LOCALAPPDATA%\koda-core`     | `${XDG_DATA_HOME:-~/.local/share}/koda-core` |
| Workspace folder (user files, setting `workspaceFolder`)            | `~/Koda`                                  | `%USERPROFILE%\Koda`           | `~/Koda`                                     |
| Worktrees (setting `git.worktreePath`)                              | `~/Koda/worktrees`                        | `%USERPROFILE%\Koda\worktrees` | `~/Koda/worktrees`                           |
| Run temp root                                                       | `$TMPDIR/koda-<instance8>/`               | `%TEMP%\koda-<instance8>\`     | `${TMPDIR:-/tmp}/koda-<instance8>/`          |
| MCP root (L15 §2: packages, server data and temp, managed runtimes) | `~/Library/Application Support/Koda MCP/` | `%LOCALAPPDATA%\Koda MCP\`     | `${XDG_DATA_HOME:-~/.local/share}/koda-mcp/` |

`<instance8>` is the first 8 characters of `instance.id`. Overrides: `--data-dir` / `KODA_DATA_DIR`
(headless, unpackaged dev and test-hook builds only, L01 §5.1).

The Core takes the real name of the home folder and of the data dir once, when it starts. Either can be
behind a link, or have a short name on Windows, and that is a choice of the system or of the person. A link
at or below a folder that Koda made itself is refused as before (R5271).

The data dir is created with mode 0700 and its files 0600 on POSIX; on Windows it keeps the default
ACL of the user profile. Every directory Koda writes, with its owner, retention, the quota category
it counts against (§5.12) and what "delete everything" does with it (core#37):

| Path (under the data dir unless absolute)                                          | Owner         | Content                                                                                                                                       | Retention                                                                                                      | Quota category                     | Wipe (§5.11)                          |
| ---------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------- |
| `koda.db`, `koda.db-wal`, `koda.db-shm`                                            | L02           | database (`koda.db.next` only during §4.4)                                                                                                    | —                                                                                                              | none (reported as `dbBytes`)       | deleted, recreated                    |
| `koda.lock`, `koda.lock.json`                                                      | L01           | data-dir lock                                                                                                                                 | while running                                                                                                  | none                               | kept (held)                           |
| `background-told`                                                                  | L01           | empty: the person was told that Koda goes on without a window (L01 §5.5)                                                                      | forever                                                                                                        | none                               | kept                                  |
| `sandbox/bwrap`                                                                    | L09           | Linux: a copy of the bubblewrap of the system, made only where the system holds its own one back (L09 §5.10)                                  | until the system has another one                                                                               | none                               | kept                                  |
| `dev-attach.token`, `.koda-dev`                                                    | L01           | dev-attach token; development-dir marker                                                                                                      | token: while `--dev-attach` runs                                                                               | none                               | deleted                               |
| `blobs/sha256/<h0-1>/<h2-3>/<hex>`                                                 | L02 / L14     | content-addressed blobs                                                                                                                       | zero-ref GC (§5.6)                                                                                             | workspace                          | deleted                               |
| `blobs/.tmp/`                                                                      | L02           | in-flight blob writes                                                                                                                         | emptied at boot; reconcile removes files > 1 h                                                                 | none                               | deleted                               |
| `backups/pre-migrate/`, `daily/`, `manual/`, `pre-update-*.db`, `rolled-back-*.db` | L02           | database backups                                                                                                                              | §5.7                                                                                                           | none (reported)                    | deleted                               |
| `logs/`                                                                            | L01           | Core logs                                                                                                                                     | 14 days or 200 MiB                                                                                             | none (reported)                    | deleted except today's log, truncated |
| `crash/`                                                                           | L01           | crash summaries written by main                                                                                                               | newest 20                                                                                                      | none                               | deleted                               |
| `crash/outbox/`                                                                    | L29           | scrubbed crash envelopes waiting for the opt-in upload (R65), built by L29 §5.9.2's allow-list builder (no content, no paths outside the app) | until sent; at most 50 files, 30 days; emptied at once when the opt-in is turned off                           | none                               | deleted                               |
| `Crashpad/` (Electron crash dumps)                                                 | L29           | local crash dumps; never uploaded raw — the opt-in upload (R65) sends only the scrubbed envelope of `crash/outbox/`                           | per L29                                                                                                        | none                               | deleted                               |
| `cache/catalog/`, `cache/img/`, `cache/models/`                                    | L04, L03, L11 | regenerable caches                                                                                                                            | §5.7                                                                                                           | workspace (`cacheBytes`)           | deleted                               |
| `cache/agents/<agt_id>/`                                                           | L10           | per-agent cache: artifact previews (L14), repo clones `repos/` (L13)                                                                          | until `storage.clearCache` or agent deletion                                                                   | agent `cache` (L10 §5.7)           | deleted                               |
| `runtimes/<runtime>/<crd_id>/`                                                     | L05           | isolated CLI config homes (one name, core#37)                                                                                                 | until the credential is removed                                                                                | none                               | deleted                               |
| `browser-profiles/<bpr_id>/`                                                       | L23           | browser-use profiles                                                                                                                          | until the profile is deleted                                                                                   | workspace (`browserProfilesBytes`) | deleted                               |
| `ms-playwright/`                                                                   | L23           | Playwright's Chromium, downloaded on first use (`PLAYWRIGHT_BROWSERS_PATH`, L23 §5)                                                           | until deleted by the user (L23)                                                                                | none (reported)                    | deleted                               |
| `logs/mcp/<server_id>.log`                                                         | L15           | MCP server logs (ring of 3 × 1 MiB, redacted)                                                                                                 | until the server is removed                                                                                    | none (reported)                    | deleted                               |
| `<MCP root>/pkgs/`, `data/`, `tmp/`, `cache/uv/` (absolute, outside the data dir)  | L15           | installed npm/PyPI/binary MCP servers, their data and temp dirs, the `uv` cache                                                               | until the server is removed; `tmp/` emptied at each start                                                      | workspace                          | root deleted                          |
| `<MCP root>/runtime/<kind>-<version>/`, `runtime/python/` (absolute)               | L15           | managed Node and `uv`/Python (R66, L15 §5.17): pinned, SHA-256-checked, after consent                                                         | until `mcp.removeRuntime` or a newer pin replaces it                                                           | none (reported as `runtimeBytes`)  | root deleted                          |
| `trash/<run_id>/`                                                                  | L08           | files deleted by tools, restorable                                                                                                            | 7 days                                                                                                         | agent of the run (`trash`)         | deleted                               |
| `trash/artifacts/<art_id>/`                                                        | L14           | artifact files deleted on a headless Core, where there is no OS trash (L14 §5.10)                                                             | 30 days, then deleted by the daily retention job; restorable until then                                        | agent of the artifact (`trash`)    | deleted                               |
| `jobs/<shj_id>.log`                                                                | L08           | background shell job output ring files                                                                                                        | per L08 §2.3 (deleted with the job row)                                                                        | agent of the run (`cache`)         | deleted                               |
| `tmp/`                                                                             | L02           | Core scratch (exports in progress, import staging)                                                                                            | emptied at boot                                                                                                | none                               | deleted                               |
| `<run temp root>/<run_id>/` (OS temp)                                              | L08           | run temp dir, the shell's `TMPDIR` (L03 §5.5)                                                                                                 | deleted 24 h after the run ends, checked every hour; never while a process of the run is there                 | none                               | root deleted                          |
| `<run temp root>/cache/<wtr id>/`, `checkpoints/` (OS temp)                        | L09, L20      | package caches of confined commands (L09 §5.10); private indexes of Git checkpoints                                                           | caches: with the worktree, or 14 days without use; indexes: at the end of the Git call, a leftover after a day | none                               | root deleted                          |
| updater cache (outside the data dir)                                               | L29           | downloaded updates                                                                                                                            | per L29                                                                                                        | none                               | deleted                               |

The run temp root and the MCP root are outside the data dir so that the data dir stays entirely
denied to tools and sandboxes (L09 §5.9) while a sandboxed process can still use its own files; it is created 0700 and owned by the user.
The run temp root is `<OS temp>/koda-<12 hex digits>` (R5646). The digits come from the SHA-256 of `instance.id`
and the path of the data dir, so two copies of one data dir have two folders and another account
cannot make the folder first. A folder with that name that is a link or belongs to somebody else is
not used: Koda makes another one beside it. The workspace folder holds
`agents/<agent-slug>/` (agent outputs, L14) and `worktrees/` (L20). These are the user's files:
never deleted by GC, retention or "delete everything" unless the user opts in.

On a remote-core host the host Core's data dir is `~/.koda/n/<namespace>/data/` with this same
layout (L24b §2.6). The host vault's key file `vault.key` (R62, L03 §5.1.1) lives beside it, never
inside it, so a backup of the host data dir never contains the key and its `host_vault` ciphertext
is useless without that file.

### 5.2 SQLite configuration

Driver: `better-sqlite3` 13 behind the `SqliteDriver` port, with Drizzle ORM 0.45 as a typed query
builder only (ADR 0002 §3, ADR 0004;
spike S1: FTS5, `sqlite-vec`, `VACUUM INTO` and WAL pass; one N-API binary loads in Node and
Electron 45; native files in `asarUnpack`). Fallback `node:sqlite` behind the same port. Both are
synchronous; the rules below hold for either. Both support generated stored columns (SQLite ≥ 3.31)
and `WITHOUT ROWID` tables.

| PRAGMA               | Writer            | Readers                |
| -------------------- | ----------------- | ---------------------- |
| `journal_mode`       | `WAL`             | —                      |
| `synchronous`        | `NORMAL` (§5.3)   | —                      |
| `foreign_keys`       | `ON`              | `ON`                   |
| `busy_timeout`       | 2 000 ms          | 2 000 ms               |
| `temp_store`         | `MEMORY`          | `MEMORY`               |
| `cache_size`         | `-65536` (64 MiB) | `-16384` (16 MiB) each |
| `mmap_size`          | 268 435 456       | 268 435 456            |
| `wal_autocheckpoint` | 16 000 (R5518)    | —                      |
| `journal_size_limit` | 67 108 864        | —                      |
| `trusted_schema`     | `OFF`             | `OFF`                  |
| `query_only`         | —                 | `ON`                   |

The Core is the only intended writer, so in normal operation the writer never waits. The writer's
`busy_timeout` is 2 000 ms rather than 0 so that a foreign process holding the write lock (a
process started outside a sandbox, L03 §7 T15) delays a write instead of failing it at once; past
2 s the write fails with `db.busy` (core#28).

The minimum SQLite version is 3.45 (JSON functions, `STRICT`, `RETURNING`); checked when the
writer connection opens, an older library fails with `db.sqlite_too_old` (§3.1).

### 5.3 Single writer, short transactions, read workers

- The **writer connection** lives on the Core thread. All writes go through `db.write(fn)`, which
  runs `fn` synchronously inside `BEGIN IMMEDIATE … COMMIT`. `fn` must not await. Budget per
  transaction: L27 B15 (the DB stall budget); the statement timer below logs any statement over
  25 ms. The one sanctioned awaited pre-step of a write is L03's `vault.prepareCovered` (L03 §3.1,
  §5.14 write protocol; storage-secrets #3): a command that writes a covered guardrail row awaits
  it **before** calling `db.write`, and inside `fn` signs synchronously with the ticket it got; no
  other work runs inside the covered transaction, and nothing is awaited while it is open.
- **Durability.** With `synchronous=NORMAL` in WAL mode a committed transaction survives a crash of
  the Core or of the app, but the last transactions can be lost on OS crash or power loss.
  `db.writeDurable(fn)` runs one transaction with `PRAGMA synchronous=FULL` (restored to `NORMAL`
  after commit), so its commit is on disk when it returns. It is used only to record that a tool
  call whose classes are in the unknown-outcome set is about to execute (`tool.started` and its
  `tool_calls`/`steps` rows, L08 §4.1, L06 §6.2; core#8). It is exempt from B15 and has its
  own: L27 B28.
- Bulk writes (ingestion, import, rebuilds, mirroring) use `db.writeBatches(rows, { size: 500,
budgetMs: 5 })`, which commits each batch and yields with `setImmediate` between batches.
- A job whose items each say themselves that they are done uses `writeInSlices` (R5682): one
  transaction takes items until 3 ms or 500 rows are over, then other work comes in. An item is a
  savepoint, so one that throws leaves nothing and the ones before it stay. `afterCommit(fn, once)` is
  for a wake-up: a transaction runs it once, and such a job once for 8 transactions and at its end.
  `feed.appended` is one, so everybody who follows the change feed reads once for a commit (R5681).
- The writer connection may also serve point reads by primary key or a covering index that finish
  in ≤ 2 ms (most queries and every command's own reads).
- **Reader pool**: 2 worker threads by default (1 on a single-core machine), each with one read-only
  connection (`readonly`, `query_only=ON`), as L27 sizes it. A thread starts at the first read and
  closes after 60 s without one.
  - A module lists its reads in `core/<module>/reads.ts`, and `core/api/compose/reader-entry.ts`
    collects them. A read has a name, a Zod schema for its input and a function. No SQL crosses the
    thread. Each read runs in one read transaction, so all of its statements see one snapshot.
  - A message to the Core holds at most 8 MiB. A read that can return more is a stream: the thread
    reads the next page when the consumer asks for it.
  - Every read has a limit, by default 30 s from the request to its last page. Only a
    read of the whole file has none: its time depends on the disk, and the computer can sleep (R5517). When the limit
    passes or the caller cancels, the caller gets its error at once and the thread stops at its
    next check. A scan checks inside the statement with the SQL function `check_read()`, once in
    many rows. A thread that is still busy 5 s later is replaced, at most two at a time.
    `Worker.terminate()` is not used, because it waits for the running statement as well.
  - A stream that is left closes its statement and its snapshot before the thread takes another
    read, also when the page that was on its way still arrives. It is not a crash (R4670).
  - A thread that crashes fails its read with `core.internal` (retryable). The next read starts
    another. Three crashes in 1 min leave a single thread (L27 §6).
  - Reports (L21) read here from M8, and quick search with the search inside a chat (L25) from M11
    (R5495). Integrity checks, backups after the start and the copies of an export are
    background reads: one of them runs at a time, so a second thread stays free for the screens
    (R5496), and the file is not mapped while they read it (R5517). Hybrid retrieval ranks in the embedding worker (L11 §5.5), which has a connection
    of its own.
- **Statement timer.** The `SqliteDriver` times every statement; one over 25 ms is logged with its
  prepared-statement id and duration (never parameters) and fed to L27's `perf.slow` ring.
- WAL checkpoints: a reader thread runs `wal_checkpoint(PASSIVE)` at most every 5 s while something is
  written and the log has 4 MB; a commit does it itself only at 16 000 pages (R5518);
  `TRUNCATE` at shutdown and before a database replacement (§4.4). The file goes back to 64 MiB when it
  starts again from its beginning (`journal_size_limit`, R5654).

### 5.4 Migrations

- Location `src/core/db/migrations/`, listed in `migrations/index.ts`. IDs
  `YYYYMMDDHHmmss_<module>_<slug>`. Each migration is hand-written SQL in a TypeScript module
  exporting `{ id, sql }` (ADR 0004): `drizzle-kit` cannot emit `STRICT` tables, so nothing is
  generated. Drizzle is a typed query builder over a schema each module declares by hand in
  `src/core/<module>/schema.ts`; a test applies every migration to an empty database and checks
  that the result matches the declared schema. There are no function (`up(tx)`) migrations. A
  migration touches only its module's tables, so migrations from parallel branches commute; the
  runner applies all unapplied IDs in ID order.
- Forward-only: no down migrations. Downgrading means restoring a backup taken by the older version
  (the pre-update backup of §5.8 is that backup; L29 §5.5 guides it).
- The binary embeds `KNOWN_MIGRATIONS: { id, checksum, schemaHash }[]`, where `schemaHash` is the
  sha256 of the normalised `sqlite_schema` after that migration (generated at build time by applying
  the migrations to an empty DB). At boot (L01 §5.2 step 4):
  M1 (P3): the hash is computed when first needed by applying the embedded migrations, one prefix at
  a time, to an in-memory database and hashing its normalised `sqlite_schema`, then cached for the
  process lifetime; the build-time table is a later step with the same values.
  1. any applied ID not in `KNOWN_MIGRATIONS` → refuse with `db.newer_than_app { appVersion }`
     (from that row's `app_version`); nothing is written;
  2. any applied ID whose checksum differs → refuse with `db.migration_tampered`;
  3. pending IDs → require free disk ≥ `db size × 1.1 + 256 MiB`, then
     `VACUUM INTO backups/pre-migrate/<ts>_<head>_<appVersion>.db`, then apply each in its own
     transaction, then `PRAGMA foreign_key_check` (any row → fail). Boot is synchronous: the
     backup and each migration hold the Core thread. So the runner reports each step as it starts
     through `MigrateOptions.onStep` (`{ phase: 'backup' }`, then `{ phase: 'migrate', index, of,
id }`), the boot maps it to `boot.progress`, and the supervisor gives a step 30 minutes instead
     of 30 seconds (R5668, L01 §4.1). A copy in a thread would keep the Core thread free for nothing:
     nothing else can run before the migrations are done.
- A data change that plain SQL cannot express, or that is expected to take more than 1 s on a
  1 GB DB, is split: a fast schema migration plus a `jobs` backfill (`dedup_key = migration id`,
  idempotent); readers handle the not-yet-backfilled state.
- Keep the newest 3 pre-migrate backups.
- CI test: migrating from every released schema head (fixtures under `src/core/db/fixtures/`, L28)
  to the current head succeeds, and the resulting schema equals a fresh install's schema.

**Columns that reference a later milestone's table (R98).** SQLite with `foreign_keys = ON` refuses
every write to a table whose foreign key names a table that does not exist. A migration therefore
never declares a `REFERENCES` column whose target table belongs to a later milestone: the column is
left out, and the owning milestone's migration adds it with
`ALTER TABLE … ADD COLUMN … REFERENCES …` (allowed on `STRICT` tables for a nullable column). The
column lists in the L-docs describe the final shape. A test opens each milestone's schema and
inserts one row into every table.

**Columns deferred to their owning milestone (R98).** The M1 migrations (header comment of each
file in `src/core/db/migrations/2026121400*`) leave out these columns and tables; the owner's
migration at the named milestone adds them (a column with `ALTER TABLE … ADD COLUMN`, plus its
index).

| Table                  | Deferred column or table                                                                                     | Owner         | Added at |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ | ------------- | -------- |
| `settings`             | `mac` (row MAC; arrives with the row MAC)                                                                    | L26 §2.1, L03 | M3       |
| `secure_forms`         | `run_id` (FK `runs(id)` ON DELETE CASCADE; until then "required when `origin = 'agent'`" is checked in code) | L03 §2        | M3       |
| `guardrail_narrowings` | whole table (with the row MAC)                                                                               | L03 §2        | M3       |
| `conversations`        | `active_session_id` (FK `sessions.id`)                                                                       | L06 §2.1      | M3       |
| `conversations`        | `external_thread_key` (unique: M3 adds the column and a unique index, since `ADD COLUMN` cannot be `UNIQUE`) | L06 §2.1      | M3       |
| `conversations`        | `worktree_id` (FK `worktrees.id`)                                                                            | L06 §2.1, L20 | M6       |
| `conversations`        | `task_id` (FK `tasks.id`)                                                                                    | L06 §2.1, L17 | M7       |
| `conversations`        | `automation_id` (FK `automations.id`)                                                                        | L06 §2.1, L18 | M7       |
| `agent_storage_usage`  | whole table                                                                                                  | L10, §5.12    | M4       |
| `agent_imports`        | whole table (agent export/import)                                                                            | L10 §2        | M4       |

The row-MAC columns that M1 does create (`trusted_folders.mac`, `agents.perm_mac`) default to
`'unsigned'` until M3. `notification_log` and `needs_you` (L25 §2.3, §2.4) and the session, run and
message tables of L06 arrive with their milestones' features (M7, M3), not under this rule. Every
`host_id` that predates M10 stays plain text without a foreign key: SQLite cannot add one without a
rebuild of 20 tables, and their history must outlive a host (R4477).

Columns that exist before their target table stay plain references: `runs.task_id`,
`runs.automation_run_id`, `worktrees.task_id`, `needs_you.task_id` and
`guardrail_rules.automation_id`. SQLite cannot add a key without rebuilding the table, so the owner
of the target clears them in the transaction that deletes the row, and a consistency test looks for
references without a target (R4115).

Storage recount includes local artifact versions only. A blob cached for a mirrored version
belongs to the host for per-agent accounting. Local disk usage still includes the file (R295).

The fourteen M6 migrations start at `20261224000000_runtimes_init` and end at
`20261224001300_native_tool_files`. The seventh preserves the existing
checkout policy on upgrade. It adds a per-checkout exemption and records
when automatic cleanup resumes. Both Git refs can remain reachable
until their checkpoint is pruned (R2360, ADR 0135).
The eighth separates system logins by machine, adds account and
installation projections, and records signed execution grants (R2366).
The transaction that records a runtime disclosure also writes the
setting and its change-feed entry. No partial acceptance survives a
rollback.
The ninth adds nullable repository comparison data for signed Git reviews.
A pre-existing grant remains valid with a null baseline (R2379).
The tenth preserves the purpose of a plan run that reviews a change or
explains a failed check. Existing runs retain a null purpose (R2389).
The eleventh adds nullable ownership proofs to CLI skill materializations
and external observations. The migration signs nothing (R3230, ADR 0158).
The twelfth establishes the channel membership table for per-agent runtime access
and records the known leaders of existing channels (R3231, ADR 0159).
The thirteenth records private CLI attachment copies in `cli_attachment_copies`.
Backups, exports and sealed replacements exclude these records, skill
materializations and external edit observations (R3233, ADR 0160).
The fourteenth binds a native file to a running step and removes the
association after a failed or uncertain outcome (R3245, ADR 0166).
The [upgrade test](../../../src/core/db/migrations/m6-schema.test.ts) compares
the tables before and after applying all fourteen migrations. It checks the
exact nineteen new names and reads SQLite's `strict` flag for each one,
including channel membership, attachment copies and native results (R3321).

The twelve M7 migrations start at `20261225000000_workflow_init` and end at
`20261225001100_run_start`. They add 35 STRICT tables, `conversations.task_id` and
`conversations.automation_id`, and `runs` gains the mode cap, slot lender, start key and ledger purpose
(L06 §2.3). Task source links come before tasks, which reference them. The
workflow migration seeds the seven built-in states and the thirteen rules. The intake migration
moves the positions of the `inbox`, `needs-you` and `activity` consumers from `kernel_meta` to
`event_cursors`. The channel migration gives a lead row to channels created before anything wrote
to the membership table. The [upgrade test](../../../src/core/db/migrations/m7-schema.test.ts)
applies all twelve to a populated workspace. Each table since M7 states whether an export keeps or
empties it in [export-tables.test.ts](../../../src/core/storage/export-tables.test.ts) (R4104, R4135).

The ten M4 migrations start at `20261222000000_storage_agents` and end at
`20261222000900_tool_result_images`. They add 25 ordinary STRICT tables plus three FTS5
indexes. Earlier checksums are unchanged. Existing and new agents receive a storage row with
null `recounted_at` until measured. Never display its unmeasured zero counters. A composite
foreign key binds each chunk to the document, knowledge item and agent that owns it. Pruned
references must point to a compaction of the same session. Estimates on paused embedding and
knowledge jobs persist their token count and nullable micro-cost. See [ADR 0028](../../adr/0028-context-indexes.md).

Keep `artifact_untracked` separate from the artifact row and version refs that eviction
deletes. Each entry stores the agent id, SHA-256 of the canonical path and a SHA-256 fingerprint
of file identity, size and modification time. Both digests are lower-case hex. Removing the
agent cascades to its markers. They never confer file access (R306,
[ADR 0037](../../adr/0037-artifact-eviction.md)).

`tool_result_images(step_id, ord, blob_id)` identifies up to five derivatives per call.
Delete the association when its call is deleted. The last occurrence releases its
`tool_result` reference unless the call still uses that blob for arguments or a result.
A missing row means no image. Do not infer a binding during upgrade or recount
(R428, [ADR 0041](../../adr/0041-tool-images.md)).

### 5.5 Full-text and vector tables

- FTS5 tables use external content with triggers on the source table, keyed on the source's
  `INTEGER PRIMARY KEY` (§2.1): `tokenize = 'unicode61 remove_diacritics 2'`, `prefix = '2 3'`.
  Message text is indexed when a message block closes, never per token delta (L06).
- `sqlite-vec` 0.1.x `vec0` virtual tables, two per embedding space (R9): `vec_memory_<ems>` keyed by
  `memories.seq` and `vec_chunks_<ems>` keyed by `knowledge_chunks.id`, each `embedding
float[<dim>] distance_metric=cosine`. Embedding spaces and their lifecycle (create in `building`,
  re-embed in a job, switch to `active` atomically, drop the old tables) are L11's. The extension is
  loaded from an absolute path inside `app.asar.unpacked` (desktop) or the package directory
  (headless), with extension loading enabled only for that call. The dylib/DLL is signed with the
  app when the signed track is on (L29).
- Every writer and vector reader checks for the pinned `sqlite-vec` 0.1.9 extension through
  the application package, then verifies the loaded version. The connection reports that capability.
  Never accept an extension name or path from settings, a workspace or SQL.
- If `sqlite-vec` fails to load, the Core starts with capability `vector=false`; no KNN query is
  made and callers fall back to FTS (L11, L13). A person sees no error, so there is no code for it (R5459).
- A workspace export carries the actual pair of indexes for each embedding space,
  including building and retired spaces. Read logical vector counts from the corresponding
  rowid maps so an export also works on a reader without native vector support. Accept
  the original and bounded knowledge block layouts. Do not load an extension or run SQL
  from the archive to discover the layout (R435, [ADR 0042](../../adr/0042-vector-archives.md)).
- Budget: KNN over 100 000 vectors of 1 536 dims ≤ 150 ms p95 on a reader worker.

### 5.6 Blob store

- **Per-hash mutex.** Writer, GC and reconcile take an in-process mutex keyed by the hash
  (`kernel/mutex`) for every step that looks at or changes the final file or the `blobs` row of that
  hash (core#19). Hashing and streaming to the temp file happen outside it.
- Write: stream into `blobs/.tmp/<ulid>` while hashing SHA-256; `fsync`; then, under the mutex: if
  the final path exists and the row is `ok`, delete the temp file; otherwise (no file, or a row in
  `corrupt`/`missing`) `rename` the temp file into `blobs/sha256/<h[0..2]>/<h[2..4]>/<h>` and set
  `status = 'ok'` (an import renames in either case: the damage of a file can be there before a check
  finds it, and the bytes of the archive have just been checked, R5750); then insert the `blobs` row (or no-op) and the `blob_refs` row in one
  transaction. M4 allows the upload owner to bind the verified blob synchronously in that
  same transaction.
  Check the caller's byte limit while streaming and any expected blob ID before the rename.
  Complete a short write using its unwritten suffix. If a nonempty write makes no progress,
  stop before publishing the file, owner or byte count.
  If binding fails, roll back the reference and owner writes together. A rowless file left after
  the rename follows the reconciliation rule below. Max blob size 4 GiB (lower for L14 uploads).
- Reference counting is derived, not stored: a blob is referenced while at least one `blob_refs`
  row points to it. Triggers on `blob_refs` set `blobs.zero_ref_since = now` when the last ref is
  deleted and clear it when a ref is inserted (§4.1).
- Read: by id through the Core; the renderer reads blobs through the `koda-blob://<id>` protocol,
  which main serves after `blobs.resolve` confirms the blob exists, is referenced
  (`zero_ref_since IS NULL`) and has `status = 'ok'` (L03 §5.9). Range requests are supported for
  media. Remote clients read through L14's `blobs.url` and L24's chunked transfer.
- GC: `blobs.gc` job every 6 h and 10 min after boot. For each candidate (zero refs for ≥ 24 h and
  not protected by a backup, §5.8), under the mutex: re-check in the same tick that there are still
  no refs, unlink the file, then delete the row. A crash between the two leaves a row without a file,
  which the next GC deletes. One exception (agents-data #6): a version blob whose only reference was
  an `artifact_version` ref released by L14's version pruning (the 20-version or 500 MB cap, L14
  §5.6) is deleted by the same job run under the mutex, without the 24 h grace and without the
  backup protection (a version restored from an older backup then does not open).
  The pruning transaction records the last-reference release on its writer connection.
  Reacquiring the blob cancels that exception, even if an ordinary reference is added and
  removed at the same clock value. Rollback or a restart cannot grant an early deletion.
- Reconcile: `blobs.reconcile` (weekly, L14) deletes files with no row only when the file is older
  than 1 h (so a write between `rename` and its transaction is never touched) **and** older than
  the oldest kept `pre-restore`, `pre-import` or `rolled-back` backup, up to the same 8 days the GC
  rule of §5.8 uses (so "undo restore" and the rolled-back copy keep their blobs; storage-secrets
  #20), temp files older than 1 h, and marks rows whose file is absent `missing`. `tmp/` and
  `blobs/.tmp/` are emptied at boot. Files an aborted import added (§4.4 `preparing`) have no row
  and are removed by the same rule.

### 5.7 Retention

| Data                         | Rule                                                                                                                                                                                                        | Job                       |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `change_feed`                | 24 h, keep newest 50 000                                                                                                                                                                                    | `feed.prune` every 10 min |
| `idempotency_keys`           | 24 h                                                                                                                                                                                                        | daily                     |
| `events` (audit = 0)         | 90 days or newest 1 000 000 rows, whichever keeps fewer, never past the slowest `event_cursors` row (L18 §2.4)                                                                                              | daily                     |
| `events` (audit = 1)         | 365 days, `host.exec` 90 days (L24b §8); exempt from the row cap                                                                                                                                            | daily                     |
| `jobs` done/cancelled        | 7 days; failed/dead 30 days                                                                                                                                                                                 | daily                     |
| `session_events`, `messages` | owned by L06 (never deleted while the conversation exists; message deletion rewrites payloads, L06)                                                                                                         | —                         |
| `usage_events`               | kept while the workspace exists (L21)                                                                                                                                                                       | —                         |
| `inbox_items`                | read 30 days, unread 90 days, at most 5,000 rows; what still waits for the user stays (L25 §2.2)                                                                                                            | daily                     |
| logs                         | 14 days or 200 MiB total, oldest first                                                                                                                                                                      | daily                     |
| crash files                  | newest 20                                                                                                                                                                                                   | at write                  |
| backups                      | pre-migrate 3; pre-update 1 (until the next successful update); daily `backup.keep` (default 7); manual (including `pre-restore`, `pre-import`) and `rolled-back` until deleted with `storage.deleteBackup` | after each backup         |
| `cache/img`                  | 24 h (L03 §5.11), at most 500 MiB, oldest first                                                                                                                                                             | on write                  |
| `cache/agents/<id>/`         | until `storage.clearCache` or agent deletion (L10)                                                                                                                                                          | —                         |
| `trash/artifacts/<art_id>/`  | 30 days                                                                                                                                                                                                     | daily                     |
| `crash/outbox/`              | until sent; 50 files, 30 days (L29 §5.9.2); emptied when the crash-upload opt-in is turned off                                                                                                              | daily; at once on opt-out |
| `trash/<run_id>/`            | 7 days (`tools.trashRetentionDays`)                                                                                                                                                                         | daily and at boot         |
| run temp dirs                | 24 h after the run ends; package caches 14 days without use                                                                                                                                                 | hourly                    |
| blobs                        | zero-ref GC (§5.6)                                                                                                                                                                                          | 6 h                       |

Backups are full copies of the database: content deleted after a backup was taken (a message, a
memory) stays in that backup until it rotates out or the user deletes it (`storage.deleteBackup`,
the Delete action of each row of the Backups list). Settings → Privacy & data says so (key
`settings.privacy.backups_keep_deleted`, core#35).

The per-profile MCP root (L15 §2) contributes its total to `mcpBytes` and
the subset under `runtime/` to `runtimeBytes`. These exclude logs, which
already contribute to `logsBytes`. Missing directories count as zero. Unavailable
or redirected roots yield unknown counts and a failed deletion result. Wipe
awaits client shutdown before revocation, and interrupted wipe derives the same
profile path at boot without trusting a path from a marker (R1312).

### 5.8 Backups and restore

- Daily backup (L26 setting `backup.auto`, default `true`; `backup.keep`, default 7, range 1–30):
  `VACUUM INTO backups/daily/<time>.db` from a reader worker using a separate read-only
  connection, at the first idle minute after 03:00 local, or at boot if the last one is older than
  26 h. After writing, daily backups beyond `backup.keep` are deleted, oldest first.
  M1 (P3): the backup runs on the Core thread (no read workers yet, §5.3); a recurring job checks
  every hour and writes the daily backup when there is none of this UTC date, because the Core
  has no local time-zone source to find 03:00. The name is the full time, `<YYYYMMDDTHHmmssSSSZ>.db`;
  an older name with a date alone counts as the time of the file (R5721). A backup that is due at a start waits 2 min, so the copy
  does not slow the start down (R5517). Blob GC, blob reconcile and the weekly check read as much, so
  they wait the same time, and the comparison of the references ends between two of its queries when
  the Core stops (R5687). Every recurring maintenance job (feed prune,
  retention, blob GC and reconcile, daily backup and agent recount) enqueues its next run when it succeeds and also
  when it ends `failed` or `dead`; a retryable failure backs off on the same row.
- A backup is the database only. Files are never in a backup or an export (§5.10): in particular
  `crash/outbox/` (R65) and the managed runtimes under `<MCP root>/runtime/` (R66, re-downloadable
  and re-verified against their pins, L15 §5.17) are excluded, as are `Crashpad/`, caches, logs and
  the MCP root as a whole. The detached copy also drops `mcp_runtimes` and
  `mcp_runtime_failures` before publication. Restore and import repeat that reset on
  staging so an older copy cannot reinstate an executable path or runtime consent.
  A failed-start forensic copy of unreadable files is retained verbatim for recovery
  and is never selected automatically (R1311).
- Backups contain `secrets` ciphertext and `vault_keys`, so restoring on the same machine and OS
  account recovers secrets; on another machine secrets are unreadable unless a recovery passphrase
  was set (L03 §5.2).
- Blobs are not copied: the store is content-addressed and append-only until GC; GC keeps blobs
  referenced by a kept backup by skipping deletion of blobs whose `zero_ref_since` is younger than
  the oldest daily backup kept, capped at 8 days (older backups may not open files for blobs
  deleted since).
- **Pre-update backup** (L29 §5.5). When migrations are pending and the database was last open in
  another version (`kernel_meta` `app.version`, or the `app_version` of the newest
  `schema_migrations` row in a database without that key), the pre-migrate backup of §5.4 is
  written instead as `backups/pre-update-<fromVersion>-<ts>.db`, forced to the disk before the first
  migration, and kept until the next successful update (one at a time). `fromVersion` is the version
  that the person had, which is not always the one that migrated last (R5450). An update that was cut
  between two of its migrations keeps the copy from before the first one and writes an ordinary
  pre-migrate backup, also when another version ends it: the hotfix of an update that failed makes no
  copy of the half-migrated database in the place of the one that the person's version can open
  (R5717). The first start of a version that has no migration to run writes no copy and
  deletes the one of the update before it: the version that the person had opens the same database, and
  "Go back" would otherwise offer data from two updates ago (R5710). Which copy an update keeps is
  decided by the version in its name, because the clock can have gone back since the update before
  (R5748). A restored or imported database has no `app.version`, so its next migration is no
  update and does not touch the copy. `storage.migrated` is written in the transaction of the last
  migration, never for a database that this start created (R5451).
  L29's guided recovery restores the copy at the start of a Core (`koda.restore-request.json` with
  `op: 'go-back'`, R5289); that restore keeps the replaced database as
  `backups/rolled-back-<version>-<ts>.db` (instead of `pre-restore-`), never deleted automatically.
  Unlike `restore-latest`, this request stays on the disk until it is carried out, so a cut at any step
  is followed by the same steps again: `<ts>` is the time of the request, and the restored database
  carries a mark of the request (`goBack.request`). The version that is left finds that mark at every
  later start and ends with exit code 76 before it opens the database, until another version starts or
  the person decides to keep it (R5452). A copy that is gone or damaged, a full disk, or a failure of
  any other step before the commit point ends the request with its error, leaves the database as it was
  and removes the `rolled-back-` copy of this request: main reads that name as "it is done" (R5747).
- Restore runs the replacement of §4.4 with the chosen backup as the source: the current database
  is kept as `backups/manual/pre-restore-<ts>.db`, the backup is staged as `koda.db.next`, a new
  `data.epoch` is sealed into it, and it is renamed over `koda.db` after the WAL and SHM files are
  deleted. A crash at any point before the rename boots the old database; after it, the new one
  (core#20). The sealing step of §4.4 runs on the backup too: a backup taken at 03:00 holds the
  runs of 03:00, and they must not run again. Migrations then run at boot if the backup is older.
  Covered guardrail rows follow L03 §5.14's lifecycle, chosen by one test made before the swap
  (§4.4 step 6; storage-secrets #4). **Same-machine branch** — the vault is `unlocked`, the current
  covered rows are readable and verified, and every covered row of the backup verifies under the
  current key: the native confirm of the restore first lists the covered rows of the backup that
  allow more than the current ones, and on Yes the sealing step re-versions and re-signs every
  covered row of the backup and advances the anchor. The confirm has the key
  `storage.confirm.restore_wider.detail` with the names of the rules, the folders and the other
  settings, or `storage.confirm.restore_kept.detail` when nothing is wider. In this branch the
  provider credentials keep their secrets, because the vault of the backup opens here. The user rows
  of `media_allowlist` and `runtime_disclosures` go in both branches: they carry no signature
  (R5528). **Foreign branch** — anything else, which
  includes every restore chosen from a boot-failure dialog (failed migration, damaged database,
  crash loop, database newer than the binary; L01 §4, §6, L29 §5.5), where the vault has not been
  opened: the registry reset actions of `import.sanitize` (§5.10) and L03's sealing step run, and
  every `runtime_installs` row is deleted (L05 §2.1; detection rebuilds it), in the sealing state (rows `unsigned`, `row_versions` sealed empty, the anchor written with the `reset`
  marker). Its native confirm says "Permissions you granted (trusted folders, Always-allow rules,
  acknowledgements) will have to be granted again" (key `storage.confirm.restore.detail`); the
  reset rows are listed in `storage.lastImportReport` with `source = 'restore'`; narrower values
  (ask rules, lower budgets and modes, a longer denylist, disabled tools) are kept and nothing is
  reported as tampering. Both branches keep the other settings and the trust in scripts of skills: a
  backup comes from the data folder of this computer, also when its signatures cannot be verified, and
  a person who repairs a damaged database expects the same folder and the same way to a phone. The
  reset of settings of §5.10 is for archives only (R5725). Either branch revokes the devices of §4.4 step 7 and states their count in
  the confirm. Because `data.epoch` changes,
  every client drops its cache, cursors and pending commands (L01 §5.4, L30 §5.5).

### 5.9 Integrity checks

| Check                                                      | When                                                                                          | Where                    | On failure                                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------- |
| `PRAGMA quick_check`                                       | after `ready` following an unclean shutdown                                                   | reader worker            | state `damaged`, inbox `storage.integrity_failed`, with a link to the backups |
| `PRAGMA integrity_check` + `foreign_key_check`             | weekly, a day after the first start at the earliest, and on `storage.checkIntegrity { full }` | reader worker            | same                                                                          |
| Text indexes: whole, and one entry for each row            | with each of the two checks above                                                             | reader worker            | made again from its rows; told as damage when it is still broken then (R5718) |
| Text of memories and passages against their index (L11 §6) | weekly, 15 min after a start at the earliest (R5514)                                          | Core, it is a write      | the same                                                                      |
| `PRAGMA quick_check` after a call that met a damaged page  | at once, at most once an hour (R5656)                                                         | reader worker            | as after an unclean shutdown                                                  |
| Blob hash sample (200 blobs, at most 512 MiB)              | weekly, after the check of the file                                                           | Core, the hash in slices | mark `corrupt`; the file does not open any more (§6)                          |
| Migration FK check                                         | after migrating                                                                               | writer                   | migration fails                                                               |

### 5.10 Export and import

- Format: a zip `Koda-<yyyy-mm-dd>.koda.zip` written with `yazl`, read with `yauzl` (streaming,
  MIT; reason: bounded memory and no native code). Entries: `manifest.json`
  (`{ format: 1, appVersion, contractVersion, schemaHead, createdAt, counts, entries: { path,
sha256, bytes }[] }`), `db/koda.db`, `blobs/…`, and `workspace/agents/<agent-slug>/…` when
  `includeWorkspaceFiles`. The writer hashes each entry from the bytes it writes and adds
  `manifest.json` last, built from those hashes, so a file that changes while the export runs
  cannot leave an archive whose manifest disagrees with its contents (readers find the manifest
  by name, not position). A blob whose bytes are not those of its name, or that the disk does not give
  back, stays out of the archive, because the import would refuse it whole. Its row becomes `corrupt`,
  the job ends `done` with the last progress `{ done: <files left out>, total, phase: 'left_out' }`,
  and the screen says how many files are not in it (R5719). A file of an agent that cannot be read
  stays out and counts in the same way. One that the agent deleted since the list was made is not
  missing, and does not count (R5749). The database has no such exception: without it the job fails.
  M1 (P3): `yazl`/`yauzl` are not in the dependency set yet, so the module carries a minimal zip
  codec of its own: the writer stores entries uncompressed (data descriptors, UTF-8 names, Unix
  modes; no ZIP64, so an archive over 4 GiB or 65 535 entries fails `export.invalid_archive`), the
  reader walks the central directory and accepts stored and deflated entries. All §5.10 checks
  apply unchanged. What an archive declares never bounds what is read: a central directory over
  64 MiB is refused before it is read, every entry stream fails `export.invalid_archive` once more
  bytes come out than the entry declares, and `manifest.json` (≤ 16 MiB declared) is held in
  memory only up to its declared size (problem `manifest_size`). With no ZIP64, the 1 000 000
  entry limit below is 65 534 in M1. An entry whose compressed bytes are damaged, or whose file cannot
  be read any more, is the same refusal with the problem `unreadable`, and never an error without a
  listener, which would end the Core (R5724).
- The exported database is built in `tmp/` in three steps (core#36): `VACUUM INTO` a copy; open the
  copy with `PRAGMA secure_delete=ON` and empty these tables: `secrets`, `vault_keys`,
  `idempotency_keys`, `change_feed`, `processes`, `remote_devices`, `remote_pairings`,
  `remote_push_subscriptions`, `remote_blocks` (it names addresses of this network, R4575),
  `bridge_pairings`, `bridge_codes` (storage-secrets #6), `bridge_replies`, `bridge_inbox`,
  `bridge_cursors` (R4304), every table that a Core fills only as the
  host of a desktop (L24b §2.7: `link_state`, `link_tombstones`, `link_dedupe`, `link_installs`,
  `link_templates`, `link_automation_runs`,
  `install_tombstones`, `deferred_home_calls`, `worker_results`, `host_vault`, `autonomy_state`,
  `host_oauth_grants`, `link_runs`, `link_sessions`, R4479),
  `secure_forms`, `device_settings`, `event_cursors` (every consumer position from M7 on, and L18
  §2.5 says where each one starts again, R4104), `notification_log` (what this machine and its
  paired devices showed, L25 §2.3, R4135), and `jobs` except `queued` rows with
  `portable = 1`, and delete the `kernel_meta` keys `guardrail.anchor`, `vault.unlockAttempts`,
  `import.lastReport` (storage-secrets #14) and `automations.clockMark` (R4738); then `VACUUM` the copy again so no freed page keeps old
  content. An export, import or restore copy also drops temporary agent and skill reviews,
  their file holds, pending uploads and per-upload transcription choices. Remove temporary
  knowledge media results and pending digests (R440) from the detached database. Pause their
  owners for local confirmation before processing again and clear their automatic sync time.
  Strip all item quote and consent metadata from detached copies too (R478). A surviving
  estimate without its fingerprint requires reevaluation before approval.
  A copied receipt cannot prove the charge or authorize another request (L13 §5.3.2). Only inactive
  routine definitions survive in committed agent imports. Old schema heads skip missing
  owners. The ZIP includes healthy blobs with a surviving reference, including internal
  versions and future owner kinds. Derivatives without a live source are excluded. An
  inline page requires the exact artifact version that owns the source, even when another
  page shares the same HTML digest (R317, R326). None of this changes the live database.
  `secret://` references stay in place and resolve to "missing" after import, so providers,
  accounts, MCP env and hosts show "needs reconnect".
- Before writing, the UI states that transcripts, memory and tool outputs may contain secrets the
  user pasted (key `settings.privacy.export_warning`); the export is not encrypted.
- In Privacy and data, Add agents opens the archive picker. All agents and optional data
  start unchecked. Wait for the staging job to finish and show one private review at a time.
  After each decision read the remaining reviews afresh from the first page for that job.
  Reopening Settings offers pending workspace reviews belonging to this window (R380).
- Import has two modes. **Replace** (`storage.import`) swaps the whole workspace. **Add agents**
  (`storage.importAgents`) brings chosen agents of the archive into the current workspace without
  touching anything else: a raw merge of two databases cannot be done safely (counters such as
  `KODA-<n>`, feed sequences, per-instance MACs and settings would conflict), so each chosen agent is
  re-exported from the archive's database in L10's agent package format (definition, skills,
  instructions, and on request its memory, knowledge files and conversations) inside `tmp/`, and
  goes through L10's `agents.importStage`/`agents.importCommit` review with new IDs. Package
  readers stop on the first chunk exceeding a member's declared size and return
  `import.too_large`. A malformed stream within the limit returns `import.invalid`. A name clash
  is resolved in that review. Conversations are copied with new `cnv_`/`ses_`/`msg_` IDs and are
  read-only history (no runs resume). The package is untrusted input there too: L10's review caps
  the agent at `ask`, leaves scripts untrusted, resets flags, grants and `audience` to the
  defaults `import.sanitize` uses (including `external_memory`, `external_knowledge` and
  `fallback_allow_crossing`), and lists what it changed. Memory entries it brings follow L11 §5.11
  (core4#13): stored `source = 'import'`, `tainted = 1`, `pinned = 0`; recalling one before it is
  reviewed (`reviewed_at` set by the review or by `memory.reviewImported`) taints the session, and
  an entry that asked to be pinned is shown in the review with its full text and a Pin switch
  (local-desktop). Only the issuing client may select distinct agent ids listed by inspection.
  Add agents runs once, using an in-memory selection bound to that job. It checks the archive
  again against the inspected manifest before reading a fresh, read-only copy. A referenced
  digest must be present in that archive and match the streamed bytes even when the receiving
  workspace already holds that digest. All selected reviews open together (R277).

  `storage.inspectImport` validates
  first, for both modes,
  writing nothing:
  - entry names: relative, no `..`, no absolute or drive paths, no backslashes, NFC, ≤ 512 bytes;
    and, since names are written on every platform, no `:`, no control character or `<>"|?*`, no
    segment ending in a dot or a space, no Windows device name (`CON`, `NUL`, `COM1`, `lpt9.txt`…);
  - entries are regular files or directories only: an entry whose external attributes mark a
    symlink, device, FIFO or socket rejects the archive;
  - ≤ 1 000 000 entries; total uncompressed ≤ min(free disk − 1 GiB, 64 GiB); any entry over 1 MiB
    with compression ratio > 100:1 is rejected;
  - every entry's SHA-256 matches the manifest; `db/koda.db` passes `integrity_check`;
  - `schemaHead` known by this binary (older is fine and migrates), else `import.newer_than_app`;
  - the normalised migration objects in `sqlite_schema` hash to the expected
    `KNOWN_MIGRATIONS[schemaHead].schemaHash`. Only then read the declared embedding space
    identifiers and dimensions. Match every remaining object against the exact vec0 declarations,
    shadow tables and autoindexes of those spaces (§5.5). Reject missing, extra or modified
    objects with `import.schema_mismatch`, even under reserved or index-like names.
    Only SQLite's own `sqlite_sequence` and `sqlite_stat1`–`4` tables are excluded (R435).
    Every connection that opens an archive's database or `koda.db.next`
    sets `trusted_schema = OFF`.

- `storage.import` then runs the replacement of §4.4 with the archive's database as the source;
  in the `sanitizing` step it runs **`import.sanitize`** in `koda.db.next` before the imported data
  ever boots (core#18), because an archive is untrusted input that could otherwise start code:
  - **guardrail rows, from L03 §5.14's `COVERED_ROWS` registry** (core4#3; the registry, not this
    list, is what the code iterates): `grant` rows deleted — `trusted_folders` (repos show
    "trust this folder" again), `allow` rows of `guardrail_rules`, user rows of
    `egress_hosts`, `runtime_full_access_acks` (L05 §2.5); `default` tables set,
    column by column, to the narrower of the archive's value and the compiled default and marked
    `unsigned` (so the first unlock signs nothing wider than a default and nothing the archive held
    narrower is lost, L03 §5.14 "Import" row); the sealing step (§4.4 step 6) then writes
    `guardrail_state` with `epoch = 0` and `row_versions = {}` and the anchor's `reset` marker —
    `row_versions` is never rebuilt from the rows as found (core5#1): `guardrail_state` (kill switch
    as found if engaged), the
    agent columns covered by `perm_mac` (L10 §2 "Covered columns and their defaults": `perm_mode`
    at most `ask`, `perm_send`, `perm_spend`, `perm_delete`, `perm_publish` = 0,
    `perm_audience = 'only-me'`, `external_memory = 'off'`, `external_knowledge = 0`,
    `external_runtime_acks = '[]'`, `fallback_allow_crossing = 0`), every `integration_grants` row (`access = 'off'`,
    `ask_first = 1`, `reply_in_place = 0`, L16 §2.2), every `guardrails.*` row of `settings` (the
    narrower of the archive's value and its L26 registry default), the `budgets` rows (seeded rows
    and per-agent rows each the narrower of found and the seeded row of their scope, so a lower
    per-agent limit is kept, core5#11), `unsandboxed_targets` (the narrower of found and the
    target's default with the acknowledgement cleared; a row equal to its default is deleted,
    core5#7), and every `tool_definitions` row (`classes_override = NULL` unless it only adds
    classes, `enabled` as the narrower of found and 1; MCP and integration `classes` are re-derived
    at re-consent or reconnect, L08 §5.3; core5#2); `ask` rows of `guardrail_rules` are kept,
    `unsigned`, and signed at the first unlock (an `ask` rule only narrows, core5#11);
  - delete every `runtime_disclosures` row (L05 §2.4: each CLI flag needs its disclosure accepted
    again) and empty the user rows of the media allow-list (L03 §5.10);
  - set `acp_agents.trusted_at = NULL` (L05);
  - set `mcp_servers.enabled = 0` and clear `consented_hash` and every `mcp_tools.approved_hash`
    (L15). Foreign restore also requires new consent. Reset installation scripts,
    automatic tool changes and confirmed OAuth origins. Drop private field bindings,
    OAuth registrations, host grants and connection details. Keep the account label
    for reconnection. A pending elicitation cannot survive replacement (R1313);
  - set `skills.scripts_trusted = 0` (L12), reported as `storage.import.skill_scripts_untrusted`. The
    skills of the release get their trust back at the next start, when their files are found equal to
    the ones of the app (R5727);
  - **settings** (R5725, R5726): a value of the archive counts only when it says how the person likes
    to work or sets a limit. Each key of L26 §5.1 has one of these rules (`IMPORT_RULES` in
    `core/settings/import-sanitizer.ts`; a key without a rule does not compile), and each value that
    was not the default is a row of the report:

    | Rule       | Keys                                                                                                                                                                                                                                                                                                                                                                                     | What an import does                                                                                                                                                        |
    | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | reset      | `diagnostics.crashUpload.*`, `remote.*`, `updates.channel`, `automations.webhookBaseUrl`, `.webhookPort`, `.relayWebhooks` and `.wakeToRun`, `computer.desktop.enabled` and `.uinputOptIn`, `git.autoCleanupWorktrees`, `labs.*`, the switches of the CLIs (each `flag` of `AGENT_CLIS`, L05 §5.3, and `runtimes.acpGeneric`), `memory.embeddingDownloadAccepted`, `voice.dictationWith` | the default: it sends, listens, wakes, controls or deletes here, names an address or an update channel, or is a yes from another computer (`storage.import.setting_reset`) |
    | here       | `workspaceFolder`, `git.worktreePath`, `git.projectsFolder`, `launchAtLogin`                                                                                                                                                                                                                                                                                                             | what this computer had, or else the default. The workspace files of the archive go to the same folder (`storage.import.setting_local`)                                     |
    | permission | `permissionMode`                                                                                                                                                                                                                                                                                                                                                                         | the narrower of the value and `ask` (`storage.import.covered_reset`)                                                                                                       |
    | covered    | `guardrails.*`                                                                                                                                                                                                                                                                                                                                                                           | as the first item of this list says                                                                                                                                        |
    | keep       | every other key                                                                                                                                                                                                                                                                                                                                                                          | taken as found. `updates.auto` and `catalogue.networkRefresh` are on by default, so an archive can only make Koda send less                                                |

    A key that this version does not know is deleted. `device_settings` is emptied (below);

  - pause every automation and routine (`enabled = 0`, `paused_reason = 'import'`, L18), reported as
    `storage.import.automation_paused`;
  - delete `agent_extra_dirs` rows outside the workspace folder (L10);
  - set `integration_accounts.allow_on_hosts = 0` and delete every `integration_host_grants` row
    (L16 §5.11);
  - set every `automations.runs_on_host = 0` and delete every `host_installs` row (L24b §2.8;
    the archive's host installs belong to the machine that made them) and every
    `event_subscriptions` row (an archive's vendor hooks belong to the machine that registered
    them, L18 §2.3), the latter reported as `storage.import.subscription_removed`;
  - pause every `task_source_links` row (reason `import`), set its `two_way = 0` and set its open
    `task_sync_outbox` rows to `dropped`. The report lists each link, so two installs never push the
    same issue (L17 §4.5, R4130), with `storage.import.task_source_paused`;
  - **hosts carry no trust** (hosts-a #8, storage-secrets #24; L24b §5.3 item 7): for every `hosts`
    row of kind `ssh`, `host_key_confirmed_at = NULL` (the fingerprint is kept only to show
    "previously trusted" in the trust dialog), `proxy_command_sha256 = NULL`,
    `transport = 'ssh2'`, `agent_forwarding = 0`, `autonomy = 'off'` with `autonomy_ack_version`
    and `autonomy_acked_at` NULL, `boot_service = 'none'`, `managed_runtimes = '{}'`,
    `core_state = 'none'`, `core_version = NULL`, a fresh `namespace`, `link_block = 'needs_user'`.
    What was measured on the host (`capabilities`, `probed_at`, `platform`, `last_seen_at`) and
    every reference to a secret go too, and so does the row of the other computer (R4638);
    delete every `host_forwards`, `host_sync`, `host_runs`, `host_approvals`, `host_vault_index`,
    `host_delegations` and `host_home_calls` row; set every mirror session `detached`
    (`namespace_reset`). Each host is reported as `storage.import.host_untrusted`;
  - **nothing runs from the archive** (storage-secrets #6): delete every `runtime_installs` row
    (L05 §2.1; detection rebuilds the table, and a user path is set again with
    `runtimes.setPath`); delete every `bridge_pairings` and `bridge_codes` row (L18 §2; the report
    says "pair again" for each bridge account, because an archive that Koda wrote carries no
    pairing to count);
  - record each changed row as `{ kind, id, labelKey }` for `storage.lastImportReport`, and every
    `provider_connections` row with a non-null `base_url` in its `endpoints` list with the URL
    (storage-secrets #24), so the report names each custom endpoint before a key is typed; the
    report is written to `kernel_meta` `import.lastReport` in the sanitizing transaction.

  **Storage's own part** (M1, P3): an archive need not be one Koda wrote, so the sanitizing
  transaction also deletes every `trusted_folders` row and the user rows of `media_allowlist`
  (until L03's registry iterates them, M3), empties again every table and `kernel_meta` key the
  export step above empties (a crafted archive can carry `vault_keys`, `secrets`,
  `idempotency_keys`, `device_settings`, `vault.unlockAttempts`, …), and deletes **every** `jobs`
  row (M1 has no portable job kind; the first one brings an allow-list of kinds whose payloads are
  re-validated). The import removes these `kernel_meta` keys and the legacy seal marker before
  the owners run their sanitizers. This preserves the new anchor written by step 6. An older
  database without the covered tables carries neither the archive's anchor nor its seal marker
  into the boot migration (R104). Each table is touched only where it exists. Each cleared
  trusted folder (`kind = 'trusted_folder'`, key `storage.import.trust_cleared`), media host (`media_host`,
  `storage.import.media_removed`), job (`job`, `storage.import.job_removed`) and each emptied
  table that held rows (`table`, `storage.import.table_emptied`) is a row of the report (at most
  10 000; `storage.imported.disabledCount` carries the full count). Independently, a
  `storage.export` job writes a file only when this process enqueued it from a redeemed path
  grant (`storage.export`); any other row fails `path.grant_invalid`.

  Each owner keeps the list of its columns in this step current (static test: every column named
  here exists; and every table carrying a `mac` or `perm_mac` column is in L03's registry, so a new
  covered table cannot be missed).

- Before the swap, in the `preparing` state of §4.4 (storage-secrets #9): blobs from the archive
  are added through the write path of §5.6 (bytes re-hashed; an entry whose SHA-256 is not its id
  rejects the archive; the union is safe because the store is content-addressed, and an aborted
  import leaves row-less files that reconcile removes), and workspace files are copied into the
  workspace folder only where the target path does not exist, never with an executable mode bit
  (POSIX mode `0644` for files, `0755` for directories; storage-secrets #6). A target counts as
  existing even as a dangling link; a file is copied only when the deepest existing parent of its
  target resolves (realpath) inside the resolved `<workspace>/agents`, checked again after the
  missing folders are made; any other is skipped and reported (`kind = 'workspace_file'`, key
  `storage.import.file_skipped`). A copy that fails midway is deleted. So a crash after the
  rename boots a database whose blobs and files are all present.
- After the swap the Core restarts and the first window shows the report of disabled items (inbox
  item `storage.imported`).

### 5.11 Delete everything

`storage.wipe` runs these steps in order (edge#32). Steps 2–6 are best-effort: each target's
outcome is recorded in `results` and shown to the user after the restart; a failure does not stop
the wipe. The command returns after step 8 and the Core restarts.

0. Commit: a marker beside the database says that a wipe began, so a cut at any later step is followed
   by the rest of it at the next start. On a full disk `tmp/`, `cache/` and `blobs/.tmp/` go first,
   to make room for it. When that is not enough the command fails with `storage.disk_full`, and
   nothing else was deleted or revoked (R5752).
1. End the work of this computer as a quit does: the scheduler, automations, bridges and task sync
   stop, a run in progress is interrupted (5 s to put its state away), and its jobs, pages, CLIs,
   terminals and MCP servers end. The remote server and the host links stay: steps 3 and 4 need
   them (R5651). An import that is at its rename goes to its end first and asks for no restart: that
   would cut the steps below (R5720).
2. First, L18 `EventsPort.removeVendorHooks()` deletes every vendor webhook Koda registered for an
   event trigger (`event_subscriptions.registration = 'koda'` with a `vendor_hook_id`, R69), 5 s per
   hook, before the grants the hook APIs need are revoked; it returns one result per subscription
   into `results`, and hooks it cannot delete (`manual` hooks, the WhatsApp webhook in the user's
   own Meta app) are reported "remove by hand at <vendor>" (L18 §5.16; storage-secrets #21). Then
   revoke every OAuth grant and device-flow token at its vendor: L15 `McpPort.revokeAll()` and L16
   `IntegrationsPort.revokeAll()`, 5 s per grant; this includes the grants authorised for hosts,
   which L16 revokes from the desktop with the stored revoke secret (L16 §5.11, edge4#11).
3. Revoke every paired device (L24 `RemoteDevices.revokeAll()`).
4. On every reachable SSH host, delete the host-side Koda data (`~/.koda/`) through L24b
   `HostsPort.wipeRemoteData()`, 10 s per host. **Unreachable hosts are owed, not forgotten**
   (R78, edge4#10): before the wipe starts, its confirmation shows the `HostOwedView` of each host
   that did not answer a connection test (L24b §3.1, §5.23): for an autonomous one its
   `host_vault_index` (which credentials were copied there, with each vendor's rotation link, L24b
   §5.33.3) and the installs that may keep firing until the host's lease ends; the host OAuth grants
   are revoked at the source in step 2. The list can be saved as a text file (no values), which is
   the only form in which it survives the wipe (L24b §5.23); an autonomous host deletes its vault on
   its own after `autonomy_orphan_days` without a desktop (L24b §5.33.8). `results` and the
   onboarding screen say "Data is still on <host>; delete `~/.koda/` there by hand".
5. Remove the login item and every OS wake timer (bridge `loginItem.remove` and
   `power.cancelAllWakes`, L01 §3.6).
6. If `alsoWorkspaceFiles`: remove the git worktrees that Koda made on this computer
   (`git worktree remove --force`, one row for each; no script of the project runs), then delete
   `<workspace>/agents/`. A worktree that the person made with Git has no `base_sha` and stays, and
   so do the branches (R5651).
7. Close the DB and readers; delete every path whose wipe column in §5.1 says "deleted", including
   backups, `Crashpad/`, `crash/outbox/`, the MCP root with its managed runtimes `runtime/` (after step 2), `browser-profiles/`, `ms-playwright/`, caches, the run temp root and the updater
   cache; truncate today's log. On macOS, delete the guardrail anchor Keychain item of the old
   `instance.id` through the bridge call `vault.anchorDelete` (L01 §3.6, L03 §5.14), its outcome in
   `results` (storage-secrets #21).
8. Create a fresh `koda.db` with a new `instance.id` and `data.epoch`; write the audit event
   `storage.wiped { results }` (truncated to fit the event payload limit as §3 says).
9. Clear `localStorage` (including `koda.boot`) in every window (L30 §2.3) and reload windows to
   onboarding. Its first page reads `storage.wiped` from the log and lists what is left to do by
   hand, each with its link: a host, an access, a webhook, a worktree (R5651).

The vault's wrapped key is inside the DB, so its deletion makes any leftover ciphertext unusable.

M1 (P3): step 7's deletion of `koda.db` and step 8 happen at the restart boot, not in the running
Core (the shared connection cannot be closed under the modules, as in §4.4). Order:

1. after the native confirm, the job runner stops and the job in flight returns (§4.4: one
   replacement at a time);
2. the marker `koda.replace.json` `{ op: 'wipe', phase: 'started' }` is written atomically: this is
   the commit point, so a crash anywhere after it still deletes the database at the next boot;
3. steps 1–7 run as above, deleting every data-dir path but `koda.db*`, the lock, the marker and
   the logs;
4. the marker is rewritten `{ op: 'wipe', phase: 'done', results }` and the command returns with
   the `database` row meaning "scheduled".

The next boot deletes `koda.db*`, creates the fresh database and emits `storage.wiped { results }`
from the marker. With a `started` marker it first finishes step 7's deletions and adds the row
`{ step: 'wipe', target: 'interrupted', ok: false, errorKey: 'storage.wipe.interrupted' }` (the
revocations of steps 2–4 that did not run are not retried: their remote grants stay until revoked
at the vendor). The marker's `op` alone decides: a wipe marker whose other fields are damaged is
still a wipe (a bad `phase` reads as `started`, a missing one — the first M1 format — as `done`;
bad result rows are dropped).

`Koda --prepare-removal --wipe-data` has no next boot: when the Core has ended and the marker says
`done`, main deletes the files that step 3 left (L01 §3.6, R5373).

Steps 2–4 and 6 run through optional participant ports; a participant that is not composed yet
records no row. Each participant keeps the per-item limits above (5 s per hook or grant, 10 s per
host); storage bounds each participant call at 60 s (a row with `errorKey = 'rpc.timeout'`) and
checks every row it returns against the `WipeStepResult` schema (a bad answer becomes one failed
row, `core.internal`). Crash injection: `wipe.afterDeletions`.

Failed integration steps may carry the integration ID and a public HTTPS
revocation link selected by the Core. Preserve those fields through the
restart marker and the strict `storage.wiped` event. No user information,
query string, fragment or private endpoint belongs in a link. The existing
row and byte limits apply (R2187, ADR 0120).

### 5.12 Disk space and quotas

| Free disk on the data-dir volume | State    | Effect                                                                                          |
| -------------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| ≥ 2 GiB                          | ok       | —                                                                                               |
| < 2 GiB                          | low      | inbox `storage.disk_low` once per day (R4724)                                                   |
| < 500 MiB                        | full     | new blobs, ingestion, backups, exports and imports fail with `storage.disk_full`; runs continue |
| < 100 MiB                        | critical | DB read-only: commands fail with `db.readonly` except the commands that stop or narrow (below)  |

Checked every 60 s while runs are active, every 10 min otherwise (the recurring job `storage.disk`,
which also writes `storage.disk_low`), and before any write > 10 MiB. After such a notice, 2.5 GiB of
free space end it: the job writes `storage.disk_recovered`, which closes the item of the inbox, and
the next time that the space gets low is news at once (R5401).
Leaving `critical` emits the event L06 uses to release runs held for `storage` (L00 §5.1).

At `critical` the exempt set is "commands that stop or narrow" (storage-secrets #17): run stop and
cancel (L06), the kill switch and every other narrowing (written to L03's overlay
`guardrail_narrowings`, L09), an approval answered `deny`, pausing an agent or an automation (L10,
L18), revocations, `vault.*`, deletes, archive, settings and `storage.*` cleanup (including
`storage.deleteBackup`). Procedures declare membership with the metadata flag
`allowedAtCriticalDisk` (L01 §3.2); `guardrails.engageKillSwitch` therefore never fails, not even
here (L03 §5.14 item 1). The members declared at M1 (`src/contracts/rpc`): the vault commands
`vault.setup`, `vault.unlock`, `vault.setRecoveryPassphrase`, `vault.rekey`, `vault.reset`;
`secrets.delete`, `secrets.cancelRequested`, `folders.untrust`; `agents.pause`, `agents.archive`,
`agents.delete`, `agents.deleteTemplate`, `agents.discardDraft`; `conversations.archive`,
`conversations.delete`; `settings.set`, `settings.reset`, `settings.setShortcut`;
`storage.deleteBackup`, `storage.clearCache`, `storage.wipe`; `streams.cancel`, `streams.ack`.
The members declared at M3 (R113, R203) include revocation of image access
(`media.removeHost`), `runs.stop`, `runs.pause`, `shellJobs.kill`,
`guardrails.engageKillSwitch`, the frozen `system.v1.stopRuns`, and the in-memory client-state
commands `status.setFocus`, `status.setVisibility`.
M4 adds `agents.importDiscard`, `uploads.cancel`, `memory.delete`, `memory.clear`, `skills.delete`,
`knowledge.remove` and `artifacts.delete`.
M7 adds `tasks.stop`, `taskSources.remove`, `workers.stop`, `workers.cancel`,
`automations.cancelRun`, `automations.setEnabled`, `automations.delete`, `routines.delete` and
`eventSubscriptions.remove`. M9 adds `computer.stop`. M10 adds `remote.disable`,
`remote.endInputGrant`, `remote.devices.revoke`, `hosts.disconnect` and `hosts.forwards.close`.
M11 adds `updates.check`, `updates.install`, `updates.goBack` and `updates.openDownloadPage`, which
work outside of the database and may be the way out of a full disk, `app.prepareRemoval`, and
`diagnostics.mark`, which only counts in memory. After M11 came `voice.removeModel`, which frees space.
Later milestones add theirs with their procedures. A deny answer to an approval is exempt by its
handler (L09 package A), since the flag is per procedure and an allow answer is not a narrowing.

For quota measurements use the effective signed output directory. Normalize the trusted
data and OS home paths at the application boundary so OS aliases share one measurement.
A link under those roots cannot redirect a managed cache or output walk. Exclude every
path held open in a live agent run from eviction. Recount vector rows from all retained
spaces on the writer after validating the worker snapshot. When the native extension is
unavailable, verify the pinned table and shadow definitions. Match occupied slots to their
row IDs, offsets, partition and vector length before charging the same bytes. With the extension,
count the live slots in the blocks of the agent and read no vector (R5513). The Core gives other
work its turn between two agents. An unreadable
index fails the recount and preserves the last measurement (R461). Expose the recount job to
management callers and publish the result only when its owner is still current (R299).
On shutdown cancel cooperatively at directory, batch and agent boundaries. Discard results and
wait for the read connection to close without interrupting native module initialization (R301).

Per-agent quota: `agents.storage_limit_bytes` (default 5 GiB per R8, `NULL` = unlimited, range
100 MiB – 1 TiB) is owned by L10. `agent_storage_usage` is updated in the same transaction as the
write that changes a category and recounted daily by `storage.recount`; the categories, the 80 %
warning and `storage.quota_exceeded { agentId, usedBytes, limitBytes }` are defined in L10 §5.7.
This document provides the port `storage.assertQuota(agentId, bytes)` that file tools (L08),
artifact writes (L14) and ingestion (L13) call before writing.

Charge an inert native file once per step and digest to the agent's artifact
bytes. Read those associations on the recount worker. When a removal
invalidates a measurement during a recount, retry the affected owner
before publication. Repair a missing reference from the association and
preserve the file during garbage collection and version pruning. Never
infer permission to display a retained file (R3332).

R270 reserves positive growth against measured usage and all outstanding reservations on
the single writer. An exact fit succeeds. Reservations are in memory, never part of the displayed
usage. Owners await the initial measurement, reserve before I/O, apply the signed category delta
in their own transaction and release in `finally`, including on rollback. A missing measurement
blocks growth with `db.busy` until refreshed. A folder change or a deletion larger than the
projected bytes invalidates the measurement. L09 preflight can independently refuse a file tool
with `guardrail.storage_full`. The tool scope awaits the initial measurement. An unknown
measurement for a limited agent blocks output growth while reads remain available. Preflight
checks one byte against all four live categories and pending reservations, and treats the
current output walk as a lower bound for the artifacts category (R418). A quota refusal after preflight is a recoverable tool result.

Workspace quota: L26 setting `storage.workspaceLimitBytes` (default unlimited, range 1 GiB –
10 TiB) caps the "workspace" category of §5.1 plus agent workspace files, measured by
`storage.stats`; past it, uploads fail `upload.quota` and artifact writes fail
`storage.workspace_full` (L14 §5). Count output folders outside `<workspace>/agents` using the
same effective agent folders as the recount. Include overlapping trees once. Workspace reservations
share one pool across uploads and artifacts. Staging files under `blobs/.tmp` carry their pending
reservation and join workspace usage only when they reach `blobs/sha256`. Cache owned by an
agent is charged to the agent under §5.1 and remains visible in `cacheBytes` (R270).

## 6. Failure and recovery

| Failure                                                                              | User sees                                                                                           | Recovery                                                                                       |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| DB newer than binary                                                                 | native dialog naming the newer version                                                              | install it, or restore a pre-migrate backup (L29)                                              |
| Migration fails                                                                      | native dialog: **Restore backup and quit** · **Open logs**                                          | restore pre-migrate backup; report                                                             |
| Checksum tampered                                                                    | native dialog                                                                                       | restore backup or reinstall                                                                    |
| `SQLITE_FULL` during write                                                           | toast `storage.disk_full`; state `critical`                                                         | free space; automatic recovery at 200 MiB; work of a timer goes on by itself (L00 §4.1, R5766) |
| `SQLITE_CORRUPT` on read                                                             | `db.corrupt`; an inbox item when the check that begins at once finds the file damaged (§5.9, R5656) | restore backup, or export what reads, delete, import                                           |
| Foreign process holds write lock                                                     | the command fails `db.busy` after 2 s                                                               | retried by the caller; logged                                                                  |
| Crash mid-blob-write                                                                 | nothing                                                                                             | temp file removed at boot                                                                      |
| Crash during restore/import                                                          | nothing; the old data opens before the rename, the new data with every blob present after it        | `koda.db.next` deleted at boot (§4.4)                                                          |
| Restore chosen while the vault is not unlocked or the current database is unreadable | native confirm: permissions will have to be granted again; devices to pair again                    | the foreign branch of §5.8; the report lists the reset grants                                  |
| Blob missing/corrupt                                                                 | the file stays in its list and says that it could not be opened (R5653)                             | re-upload or regenerate; a rewrite repairs it                                                  |
| Reader worker crash                                                                  | the heavy query fails `core.internal` (retryable)                                                   | pool respawns worker                                                                           |
| Backup fails                                                                         | inbox `storage.backup_failed`                                                                       | retried next day; manual backup                                                                |
| Import validation fails                                                              | dialog lists the first 10 problems                                                                  | nothing changed                                                                                |
| Wipe step fails (vendor, host)                                                       | the result list names it                                                                            | revoke manually at the vendor or host                                                          |
| sqlite-vec fails to load                                                             | nothing; a search finds words only (§5.5, R5459)                                                    | FTS only                                                                                       |

## 7. Security

- Database and blobs are **plaintext at rest**; only secrets are encrypted (L03). This is stated in
  Settings → Privacy & data (in the row of the data folder, `rows.dataFolder.description`); full-disk
  encryption is the recommended control.
- Data dir mode 0700 / files 0600 on POSIX. File tools and sandboxes deny the whole data dir (L09
  §5.9); the run temp dir lives outside it (§5.1).
- Exports carry no secrets, wrapped keys or device tokens, also not in free pages (§5.10), but may
  contain pasted secrets in transcripts (warned).
- Import is a hostile-input parser: path traversal, links and special files, zip bombs, hash
  mismatches and foreign schemas are rejected before any write; the imported database is opened
  only after `integrity_check` and boots only after `import.sanitize` (§5.10). Residual: content
  (transcripts, memory, instructions) of a whole-archive import (`storage.import`) is trusted data
  afterwards; the import dialog warns to import only archives the user made. Memory brought by
  "Add agents" is stored tainted until reviewed (§5.10).
- Restore and import are crash-safe and change `data.epoch`, so no client keeps a cursor or an
  idempotent result from the replaced timeline. A restore never revives a device revoked since the
  backup (§4.4 step 7) and never keeps a grant it cannot verify (§5.8 foreign branch).
- An import runs nothing from the archive: no runtime install path, no executable bit on copied
  files, no bridge pairing, no host trust state (§5.10). Residual: provider connections keep an
  archive-chosen `base_url`; the import report names each before a key is typed.
- `idempotency_keys` holds no result or input hash of a `sensitive` procedure, and other input
  hashes are keyed per boot (§2.2), so neither the database nor a backup holds a secret, a
  passphrase or a guessing oracle for one.
- Import archives and export destinations are path grants (L03 §5.8), so a compromised renderer
  cannot point them at a path the user did not pick.
- `trusted_schema=OFF` and no runtime extension loading other than `sqlite-vec`.
- Destructive commands are `local-only` with typed confirmation and audit events.

## 8. Performance

| Budget                         | Target                                    | Technique                                                          |
| ------------------------------ | ----------------------------------------- | ------------------------------------------------------------------ |
| Write transaction              | L27 B15                                   | §5.3, prepared statements cached per connection                    |
| Durable write (`writeDurable`) | L27 B28                                   | one `synchronous=FULL` transaction, only for unknown-set calls     |
| Core-thread stall from storage | ≤ 50 ms p99 under ingestion + report load | batches with yielding, heavy reads on workers (CI stall benchmark) |
| Point read by id               | ≤ 1 ms p95                                | covering indexes                                                   |
| FTS query (1 M messages)       | ≤ 100 ms p95 on worker                    | external-content FTS5, prefix index                                |
| KNN (100 k × 1 536)            | ≤ 150 ms p95 on worker                    | `vec0` brute force                                                 |
| Boot DB open + migration check | ≤ 30 ms                                   | embedded migration list                                            |
| Daily backup of 1 GB           | ≤ 60 s, Core-thread stall ≤ 10 ms         | `VACUUM INTO` on a worker                                          |

## 9. UI mapping

| UI                                                                     | Source                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings → Privacy & data → "Store conversations locally (path, size)" | `storage.stats` via L26 `app.storageStats` (`dataDir`, sum of sizes)                                                                                                                                                                                                                                                                                                                                            |
| "Export all data"                                                      | `storage.export` + `jobs.watch`; destination from the save dialog `os.pickSave` (HostBridge, L01 §3.6), passed as a path grant (L03 §5.8); L26 `app.chooseFolder('export')` is not used for it                                                                                                                                                                                                                  |
| "Delete all data"                                                      | `storage.wipe`; ConfirmDialog adds the "Also delete agent output folders" checkbox (UI change) and typed confirmation, then main's native confirm; onboarding shows the `results` list after the restart                                                                                                                                                                                                        |
| New rows (UI change)                                                   | "Daily backup" switch (`backup.auto`), "Backups" list (`storage.listBackups`) with Restore (`storage.restore`) and Delete (`storage.deleteBackup`), "Back up now" (`storage.backup`), "Import data…" (`os.pickFiles` grant → `storage.inspectImport`, then a choice with its `archiveId`: "Replace everything" → `storage.import`, or "Add agents from this archive" with a checklist → `storage.importAgents`) |
| After an import or a restore (UI change)                               | dialog of `storage.lastImportReport`: what was turned off, in groups by kind and place, by name, with a link to each place; the custom provider endpoints (`endpoints`) and the number of devices to pair again. It opens once for each report, when the vault is open, and stays under Settings → Privacy & data → "Last import or restore" (R5557)                                                            |
| New rows (UI change)                                                   | "Check the database" (`storage.checkIntegrity { full: true }`) and "Lists and search" (`storage.rebuildProjections` with every name); each follows its job and tells how it ended (R5600)                                                                                                                                                                                                                       |
| Agent editor → Storage                                                 | `AgentStorage` from L10 using `agent_storage_usage`; "Clear cache" → `storage.clearCache`                                                                                                                                                                                                                                                                                                                       |
| Status bar                                                             | none: a low disk and a damaged DB are items of the inbox (R5652)                                                                                                                                                                                                                                                                                                                                                |
| `StatusSnapshot.sync`                                                  | not a storage concept; redefined in L22                                                                                                                                                                                                                                                                                                                                                                         |

View type changes: none.

## 10. Acceptance criteria

Every criterion runs on `linux-ci` unless tagged otherwise (core#42).

1. A fresh data dir gets mode 0700 and `koda.db` 0600 on POSIX; the run temp root is outside the
   data dir with mode 0700.
2. With 2 reader workers running a 2 s report query, a command's write transaction completes in
   ≤ 5 ms p99 and the Core event loop lag stays ≤ 50 ms p99.
3. A DB containing a migration ID unknown to the binary is refused with `db.newer_than_app`; file
   bytes are unchanged.
4. Pending migrations produce a pre-migrate backup before the first one runs; a failing migration
   leaves the DB at the previous head and the backup intact.
5. Migrating every fixture schema head to the current head yields the same `sqlite_schema` as a
   fresh install, and its hash equals `KNOWN_MIGRATIONS[head].schemaHash`.
6. A changed checksum of an applied migration is refused with `db.migration_tampered`.
7. Writing the same bytes twice for two owners stores one file, one `blobs` row and two
   `blob_refs` rows; `zero_ref_since` stays `NULL` until both refs are deleted.
8. Deleting the last ref and advancing the fake clock 24 h makes `blobs.gc` remove the file and row;
   adding a ref before that cancels deletion.
9. A crash between temp write and rename leaves no row; the temp file is removed at next boot.
10. `change_feed`, `idempotency_keys`, `events` and `jobs` are pruned per §5.7 (fake clock test).
    An `idempotency_keys` row's `input_hash` differs from the SHA-256 of its canonical input, and
    after a restart a repeat of the same key and procedure returns the old row's stored result (the
    old row's `input_hash` is never compared) and the command is not applied again; the old row is
    pruned only by the 24 h TTL.
11. An export contains no rows in `secrets`, `vault_keys`, `remote_devices`, `remote_pairings`,
    `bridge_pairings`, `bridge_codes`, and no `kernel_meta` key `guardrail.anchor`; a
    byte scan of the exported `koda.db` for a known secret ciphertext, a known `wrapped_key` and a
    known device `public_key` finds none of them.
12. `storage.inspectImport` rejects entries with `../`, absolute paths, a symlink entry, a
    compression ratio over 100:1, a hash mismatch, an unknown schema head and an extra trigger in
    the archive's schema, writing nothing.
13. Export then import into an empty data dir reproduces every non-excluded table row-for-row,
    except the columns `import.sanitize` changes. A persistent attachment survives while a blob
    held only by a pending upload is omitted from the archive (R404).
14. `storage.wipe` leaves a data dir with a new `instance.id` and `data.epoch`, only the fresh DB,
    lock and today's log; files under `<workspace>/agents` remain unless `alsoWorkspaceFiles`; the
    fake L15/L16/L24/L24b ports are called in the §5.11 order and a failing one appears in
    `results` without stopping the wipe; a call from a `device:` principal fails `rpc.forbidden`
    and changes nothing.
15. With free disk simulated at 400 MiB, blob writes fail with `storage.disk_full` and a message
    send still succeeds; at 50 MiB, commands fail with `db.readonly` except deletes, while
    `guardrails.engageKillSwitch`, `runs.cancel`, an approval answered `deny` and
    `storage.deleteBackup` succeed (storage-secrets #17); a contract test checks that the
    procedures declaring `allowedAtCriticalDisk` are exactly the §5.12 list.
16. An agent at its `storage_limit_bytes` gets `storage.quota_exceeded` from a file write tool
    and its `agent_storage_usage` rows are unchanged.
17. After an unclean shutdown, `quick_check` runs on a worker after `ready`; a corrupted fixture
    produces `storage.integrity_failed`.
18. With `sqlite-vec` absent, the Core boots with `vector=false` and hybrid search returns FTS
    results.
19. Every table in `sqlite_schema` (excluding FTS and `vec0` shadow tables) appears in §2.3, and no
    retired name of §2.3 appears in the schema or in `docs/spec/logic/*.md` outside §2.3 (static
    test over a fresh install and the docs).
20. Blob races (fault injection with the fake clock): GC deleting a hash while a writer for the same
    bytes runs ends with the file present and one row with a ref; reconcile running between a
    writer's `rename` and its transaction does not delete the file; writing bytes whose row is
    `corrupt` replaces the file and sets `ok`.
21. Restore and import with a crash injected after staging, after sealing and after the rename:
    the Core boots the old database in the first two cases and the new one in the third; in the
    third `system.hello.dataEpoch` differs from the previous value; `koda.db.next` never survives a
    boot. For an import with a crash injected right after the rename, the new database boots with
    every blob `ok`, the workspace files present and `storage.lastImportReport` readable
    (storage-secrets #9); an archive whose blob entry's bytes do not hash to its name is rejected.
22. An imported archive with an enabled consented stdio MCP server, a `trusted_folders` row, an
    `applies_unattended` allow rule, an ACP agent with `trusted_at`, a `full-access` agent, a due
    automation and a skill with `scripts_trusted = 1` boots with all of them disabled, untrusted or
    capped at `ask`, an agent with `audience = 'anyone'` and an `external_runtime_acks` entry boots
    with `only-me` and `[]`, and `storage.lastImportReport` lists each. The same archive with a
    `runtime_installs` row whose user path points at a fixture script, an owner `bridge_pairings`
    row and a `bridge_codes` row boots with none of those rows, the script's marker file is never
    written, and copied workspace files have no executable bit (storage-secrets #6).
23. `db.writeDurable` issues `synchronous=FULL` for its transaction only (driver spy) and meets
    ≤ 30 ms p95 in the benchmark.
24. A foreign connection holding `BEGIN IMMEDIATE` for 1 s delays a command, which then succeeds;
    held for 3 s, the command fails `db.busy`.
25. At boot, a `jobs` row in `leased` returns to `queued` with `attempts + 1`.
26. Every FTS5 `content_rowid` and every `vec0` key column refers to an `INTEGER PRIMARY KEY` of its
    source table (static test).
27. Sealing (core3#8): an imported archive holding a `queued` run, a `running` run with a pending
    approval and an agent with `perm_send = 1`, `perm_audience = 'anyone'`,
    `external_memory = 'pinned'` and a `write` grant with `ask_first = 0` boots with no run
    dispatched, both runs `cancelled` with `data.replaced`, the approval cancelled, `perm_send = 0`,
    `perm_audience = 'only-me'`, `external_memory = 'off'`, `perm_mac = 'unsigned'` (signed at the
    first unlock with no report above `debug`, the anchor carrying the `reset` marker), the grant
    `access = 'off'` with `ask_first = 1`, and each change in `storage.lastImportReport`. Restoring a backup that holds a
    `running` run whose schedule fired at 03:00 boots with that run `cancelled` and no catch-up
    firing of the schedule.
28. `storage.importAgents` with an archive holding agents A and B, choosing A with conversations:
    the current workspace keeps every existing row, counter and setting; A arrives through an L10
    import review with new IDs, `perm_mode = 'ask'`, scripts untrusted, and its conversations as
    read-only history whose IDs all differ from the archive's; B is absent; an archive that fails
    any `storage.inspectImport` check imports nothing.
29. Headless artifact delete puts the file in `trash/artifacts/<art_id>/`; it is restorable for
    30 days, removed by the daily job after that (fake clock), and removed by `storage.wipe`.
30. With the crash-upload opt-in off nothing is written to `crash/outbox/`; turning it off with
    envelopes queued empties the directory at once.
31. An imported archive with an automation `runs_on_host = 1` and its `host_installs` row, an
    `event_subscriptions` row, an account with `allow_on_hosts = 1` and an `integration_host_grants`
    row boots with `runs_on_host = 0`, `allow_on_hosts = 0` and none of those rows; restoring a
    backup with the same rows keeps `runs_on_host` and `host_installs`, sets the subscription
    `pending`, clears every `event_polls` cursor and deletes every `sync_jobs` row. An imported
    `ssh` host with `host_key_confirmed_at` set, `agent_forwarding = 1`, `transport = 'system-ssh'`,
    `autonomy = 'on'` and a mirror session shows "not trusted" after import, its session is
    `detached`, a `need` stops at `needs_user`, and no connection is attempted before
    `hosts.connect`; after `hosts.connect` the link stops at `awaiting_trust` and the server receives
    no authentication attempt until `hosts.trustKey` (hosts-a #8, L24b §5.3 rules 2–3).
32. `storage.wipe` calls the fake bridge's `loginItem.remove` and `power.cancelAllWakes` and deletes
    `crash/outbox/` and `<MCP root>/runtime/`; no backup file and no export archive contains a path
    under either. With a fake L18 port, `EventsPort.removeVendorHooks()` is called before
    `McpPort.revokeAll()` and `IntegrationsPort.revokeAll()` (call-order spy), and its "remove by
    hand" entries appear in `results` (storage-secrets #21).
33. `import.sanitize` is driven by L03's `COVERED_ROWS`: a fixture archive with a
    `runtime_full_access_acks` row, an accepted `runtime_disclosures` row, an `unsandboxed_targets`
    row, a grant with `reply_in_place = 1` and `guardrails.denylistExtra = []` boots with no
    acknowledgement, no disclosure (the CLI flag needs the disclosure again), no target, the grant
    at `reply_in_place = 0`, the setting at its registry default, and after unlock no
    `guardrails.integrity_failed` cap (core4#3). The same archive with a `tool_definitions` row
    `shell` carrying `classes_override = '[]'`, an `ask` rule and a per-agent budget below the seeded
    one boots with `classes_override = NULL`, the `ask` rule and the lower budget kept, and no cap
    (core5#2, #11).
34. Same-machine restore of a backup that holds an allow rule deleted since lists it in the
    native confirm (fake `os.confirm`); No keeps the current database; Yes restores it signed with
    a new version, and every other covered row of the backup also carries a new version (L03 §10
    #39). Restore from the migration-failure dialog with a locked passphrase vault takes the
    foreign branch: it boots with no allow rule, the backup's `ask` rules kept, no cap, no
    `row_mac.invalid`, and `storage.lastImportReport` with `source = 'restore'` (storage-secrets #4);
    a backup `runtime_installs` row with a user path pointing at a fixture script is gone after that
    restore and the script never runs (storage-secrets #6).
35. `storage.wipe` with one reachable and one unreachable fake host: the reachable host's `~/.koda/`
    is deleted; the confirmation listed the unreachable host's `HostOwedView` and offered to save
    it; the host OAuth grants authorised for it were revoked through L16's stored revoke secret;
    the fresh database holds no `hosts` row and no secret.
36. Sealing writes the anchor (core5#1): after an import and after a foreign restore the anchor
    holds `{ epoch: 0, reset: <new data.epoch>, stateHash }` (as `pending` until the first load of
    the new database finishes it) equal to the hash of the sealed
    `guardrail_state` (`row_versions = {}`) and `guardrail_narrowings` is empty; with the fake
    `vault.anchorWrite` failing, the replacement is aborted and the old database boots.
37. Version pruning (agents-data #6): with the fake clock, releasing the last `artifact_version` ref
    of a blob through version pruning deletes its file in the same job run. A blob whose last ref
    was any other kind waits 24 h. Reacquiring a reference cancels the pending immediate deletion.
38. Devices after restore (storage-secrets #10): pair a device, take a backup, revoke the device,
    restore the backup: the restored database has the device `revoked`, its push subscriptions
    gone and `remote_pairings` empty, the confirm stated "1 device", and a handshake with that
    device's key is refused.
39. Machine-local keys (storage-secrets #14): after importing an archive made on another data dir,
    `instance.id` is the importing machine's, `boot.count` and `backup.lastAt` are reset, and on the
    macOS fake keychain the next boot reads the anchor item of that id (reset case, no cap).
40. Backups (storage-secrets #20): `storage.deleteBackup` removes the file and the list row after
    the native confirm and writes `storage.backup_deleted`; `blobs.reconcile` leaves a row-less file
    that is newer than the oldest kept `pre-restore` backup (and younger than 8 days) in place.
41. Report (storage-secrets #24): an imported `provider_connections` row with a `base_url` appears in
    `storage.lastImportReport.endpoints` with its URL.
42. Paths (storage-secrets #20): `storage.export` and `storage.inspectImport` with a plain path fail
    `rpc.invalid_input`; `storage.import` with an `archiveId` from another client or older than
    30 min fails `path.grant_invalid` and changes nothing.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Round 7 (core5#1, #2, #7, #11): sealing step 6 writes the anchor with the `reset` marker and never
rebuilds `row_versions` from found rows; `import.sanitize` keeps `ask` rules and lower per-agent
budgets, treats `unsandboxed_targets` as a `default` table and resets `tool_definitions` overrides;
`guardrail_narrowings` in the index (§2.3). Closing pass of round 7: the index gains the tables
other documents define (`plan_periods` L04, `onboarding_created_agents` L10, `task_field_holds`
L17, `automation_handled_keys`, `bridge_drops`, `bridge_chat_buffer`, `bridge_settings` L18,
`host_home_calls` and the host-Core-only tables of L24b §2.7, `search_titles_tri` and `needs_you`
L25); round 8 adds `vendor_writes` (L18 §2.3). Round 6: `import.sanitize` follows L03's covered-row registry (core4#3, R74), the anchor key and
same-machine restore confirm (§2.2, §5.8), owed host wipes (§5.11, R78, edge4#10). Requests other
documents made of this one are applied: L24b §5.3 item 7's host reset (§5.10, hosts-a #8), L14's
pruning exception (§4.1, §5.6, agents-data #6), L03's sensitive rule (§2.2). Round 8 (review 06) in
this document: per-boot keyed `input_hash` and no rows for `sensitive` procedures (§2.2), import
blobs and files before the swap and the report in `kernel_meta` (§4.4, §5.10), restore branches,
device revocation and machine-local keys in sealing (§4.4 steps 6–8, §5.8), `runtime_installs`,
bridge pairings and host trust in `import.sanitize`, no executable bit (§5.10), `storage.deleteBackup`,
reconcile protection, path grants (§3, §5.6), the `critical` exempt set (§5.12), the wipe's vendor
webhooks and anchor item (§5.11). Earlier rounds: L10 and L16 column names and L18/L24b/L16
host and event rows in `import.sanitize` (§5.10), L18 and L22 sealing columns (§4.4), L14 artifact
trash, L15 MCP root and managed runtimes, L29 crash outbox and updater cache (§5.1, §5.7, §5.11),
backup exclusions (§5.8), L24b table index (§2.3). This document's request to L10 (`agents.importStage
{ fromArchive }` and read-only imported history) is satisfied in L10 §3.2 and §5.9 and L06 §3.2.
Open:

- **Standing rule** (L03, L05, L09, L10, L12, L15, L16, L18, L24b): an owner that adds or renames
  a column reset by `import.sanitize` or by sealing updates §4.4 / §5.10 in the same change; the
  static test of §4.4 and §5.10 fails otherwise.
- Round 8 requests: answered by their owners in the closing pass — L05 §5.3 (no candidate in the
  workspace folder; `runtime_installs` dropped by import), L18 §5.14 and §5.16 (bridge pairings,
  `EventsPort.removeVendorHooks()`; §2.6 `storage.restored`, `storage.backup_deleted`), L01 §3.6
  (`boot.progress`, `vault.anchorDelete`), L30 §4.1 and §5.4 (`instanceId`/`dataEpoch`; no key
  for `sensitive` procedures), L24 §5.13 (`RemoteDevices.sealRestore`), L24 §4.3 (a restore's
  sealing step revokes a device with no command; storage-secrets #10), L26 §5.6 (export
  destination by `os.pickSave`). Round 8 follow-up (verification): an earlier boot's
  `idempotency_keys` row is matched on `(key, principal, procedure)` without its `input_hash`
  (§2.2, L01 §5.10); the foreign restore branch deletes `runtime_installs` (§4.4 step 6, §5.8).
- Settled in round 6: L16 §5.11's `revokeAll()` includes host grants (edge4#11); the request for
  a `wipe_owed` host state was settled the other way — L24b §5.23 keeps the owed list of a wipe
  only as the file the user saves (edge4#10's fix), and step 4 of §5.11 follows it.

### Contracts (coordinator, at the owning milestone)

- Error code `data.replaced` (§3.1); `storage.importAgents` and the `agents` field of
  `storage.inspectImport`; `mcpBytes` and `runtimeBytes` in `storage.stats` (§3). M1 (M5 for the
  two byte fields).
- Round 8, M1: `storage.deleteBackup`; `PathGrant` inputs of `storage.export` and
  `storage.inspectImport` (now a command returning `archiveId`), `archiveId` of `storage.import`
  and `storage.importAgents`; `source`, `endpoints`, `devicesRevoked` in
  `storage.lastImportReport`; `kernel_meta` keys `vault.unlockAttempts`, `import.lastReport`;
  strings `storage.confirm.restore.detail` (`remote.restore_revokes` is L24's).
- Settled at the M1 close: error code `storage.busy` (§3.1, not retryable) replaces the interim
  non-retryable `db.busy` the replacement guard threw (§4.4).
