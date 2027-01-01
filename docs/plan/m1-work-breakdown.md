# M1 "Spine": work breakdown

Input for the coordinator and the implementer team. Sources: `docs/plan/logic-phase.pt-BR.md` §5
(M1 row), L00 §7–§8, and the M1 parts of L01, L02, L03, L06, L10, L25, L26, L28 and L30. "§" refers
to the L-doc named in the same row. An AC is "M1" only if everything it needs exists in M1 or can be
faked through a port. ACs that need later-milestone tables or modules are listed as deferred
(§5.2) and never pulled forward.

## 1. What exists today (from the code)

- **Contracts** (`src/contracts/`): `ids.ts` (`ID_PREFIXES`; every M1 prefix is present: `agt tpl
drf imp cnv sfm sec inb evt job blb usr`; missing only later ones: `tsl tso evs ihg hin fac`);
  `meta.ts` (`ProcedureMeta = {kind, access, since, sensitive?}`; 4 entries); `rpc/` (`system.ping`,
  `system.info`, `system.boot` → `{hello}`, `feed.changes` with `items`/`resync` frames, no `topics`
  filter); `errors.ts` (L01/L02 codes only, `KodaError`); `principal.ts` and `schemas/principal.ts`
  (no `pairing`; schema also lacks `webhook:rtn_` and `host:<ns>`); `version.ts`
  (`CONTRACT_VERSION 0.1.0`); `host-bridge.ts` (attach/detach/prepareShutdown, ready/fatal; no
  correlation ids, ping, `boot.progress`, vault wrap); `views/*.ts` (UI DTOs). There is no
  `entities/`, `topics.ts`, `settings.ts`, `events.ts`, `shortcuts.ts`, `legacy-settings.ts`,
  `lib/fuzzy.ts` or `security/external-url.ts`.
- **Core kernel** (`src/core/kernel/`): clock (`FakeClock`), ids, seeded random, logger with
  redactor hook, event bus (`feed.appended`, `core.stopping`), exit codes, paths, config,
  `testing.ts` (`tempDir`, `testKernel`). Missing: `mutex`, `process.spawn`/env builder.
- **Core db** (`src/core/db/`): driver, lock, migrate runner, `change-feed.ts`, `events.ts`,
  `kernel-meta.ts`, `settings.ts` (raw get/all/set, no registry), `testing.ts` (`migratedTestDb`).
  One migration, `20261211000000_kernel_init` (`kernel_meta`, `settings`, `change_feed`, `events`;
  `events` lacks L02 §2.2 `origin`). `drizzle-orm` is installed but unused (no `schema.ts`).
- **Core api** (`src/core/api/`): `compose.ts` (`openCore`: lock → open → migrate → compose; writes
  `instance.id`, `boot.*`, `schema.head`, `core.started`), `router.ts` (4 procedures),
  `interceptor.ts` (access check, input-error mapping, logging; no scope, `accessFor`, idempotency,
  rate limit or timeouts), `feed-stream.ts` (no coalescing, heartbeat, credit, `lagged`),
  `message-port.ts`, `client.ts` (in-process client), `testing.ts` (`openTestCore`).
- **Core host** (`src/core/host/`): `electron-entry.ts`, `node-entry.ts`, `runtime.ts`. There is no
  WebSocket listener and no dev attach.
- **Main** (`src/main/`): `core-supervisor.ts` (idle/starting/running/backoff/failed/stopping/stopped,
  30 s ready timer, uses `setTimeout`/`Date.now`; no safe mode, crash-loop count, `blocked`,
  ping/pong, `boot.progress`, quit gate), `single-instance.ts`, `protocol.ts`, `hardening.ts`,
  `window.ts`. **Preload**: `index.ts` (`KodaBridge {platform, requestPort}`).
- **Renderer services** (`src/renderer/src/services/`): `services = mockServices`;
  `transport/` (`coreClient()` only when `window.koda` exists, `DynamicLink`, port listener);
  `use-resource.ts`, `use-core-info.ts`, `types.ts` (39 read methods), `mock.ts`. No `mock-core/`,
  `useQuery`, `runCommand`, cache, connection machine or `__KODA_TARGET__`.
- **Stores**: exactly the 32 Zustand files of L30 §5.9. `useResource(` occurs **95 times in 66
  files** (L28 §5.4 and L30 §5.6 say 94 in 65).
- **Tooling**: `package.json` has no `ws`, no leveldb reader, and no `test:contract`, `dev:core`,
  `spec:coverage` or `build:pwa` scripts. CI (`.github/workflows/ci.yml`) runs `format:check`,
  `check`, `build` on Linux/macOS/Windows, plus `e2e` and `e2e:electron` (Linux). There is no
  contract job.
- **Boundary lint** (`eslint.config.js`): a core module may import only its own files, `kernel`,
  `contracts`, and other modules' `index.ts`/`ports.ts`. So no other module can import
  `src/core/db/testing.ts` (`migratedTestDb`) or `src/core/api/testing.ts`. Tests can reach
  `kernel/testing.ts`.

## 2. Coordinator step: contract freeze for M1

Everything in this section lands in one or a few coordinator commits **before** any implementer
starts. After that, implementers do not edit it (AGENTS.md rule 2).

### 2.1 Entity schemas and views (`src/contracts/`)

| File                                      | Content                                                                                                                                                                                                                 | Source                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `entities/agent.ts`                       | `Agent`, `AgentSummary` (`rev`, `modelStatus`, `counts`, `state`), `AgentPatch`, `AgentForm`, `CreationStep`, `AgentTemplate`, `AgentDraft`, `ActivityRow`, `InstructionVersion`; the validation rules move here (§5.1) | L10 §2, §3, §5.1, §11              |
| `entities/conversation.ts`                | `Conversation` (M1 columns of §2.1), `ConversationStatus`, `ConversationKind`; `RunView` declared as a type (always `[]` in M1)                                                                                         | L06 §2.1, §3, §4.3                 |
| `entities/settings.ts` + `settings.ts`    | **full** §5.1 registry (key, scope W/D, Zod schema, default, policy L/R/S, owner, effect) and the "removed" and "stored elsewhere" lists. ACs 1, 17 and 20 need the whole registry, not only M1 keys                    | L26 §5.1, §11                      |
| `shortcuts.ts`                            | shortcut catalogue moved from `mocks/settings.ts` (`labelKey`, `defaultKeys`, `context`, `scope`)                                                                                                                       | L26 §5.4                           |
| `entities/profile.ts`                     | `User` (+ derived `initials`), `OnboardingStatus`, `Landing`                                                                                                                                                            | L26 §2.3, §3                       |
| `entities/vault.ts`                       | `VaultStatus`, `SecretMeta` (never a value), `SecureFormView`, `TrustedFolder`, `AuditRow`                                                                                                                              | L03 §2, §3                         |
| `entities/search.ts`, `entities/inbox.ts` | `SearchResult` groups and highlight ranges; `InboxItem` with `Text` title/body and `notice` kind                                                                                                                        | L25 §3, §9                         |
| `text.ts`                                 | `Text = { key, params } \| { raw }`                                                                                                                                                                                     | L00 §4.5, L25 §11                  |
| `lib/fuzzy.ts`                            | fuzzy scorer moved from `features/search/lib/fuzzy.ts` (pure, no imports)                                                                                                                                               | L25 §5.1, §9                       |
| `legacy-settings.ts`                      | frozen UI-phase defaults for `settings.importLegacy`                                                                                                                                                                    | L30 §5.10.1, §11; L26 §11          |
| `security/external-url.ts`                | `isOpenableExternalUrl`                                                                                                                                                                                                 | L03 §5.12, §11                     |
| `topics.ts`                               | topic registry generated from L00 §4.6 using the three forms of L01 §5.8                                                                                                                                                | L00 §4.6, L01 §5.8                 |
| `events.ts`                               | event names and payloads for M1 producers (below)                                                                                                                                                                       | L18 §2.6, L01 §3.5, L10 §3, L26 §3 |
| `principal.ts`, `schemas/principal.ts`    | add `pairing`, `webhook:rtn_…`, `host:<ns>` so the union is final (they are unused in M1)                                                                                                                               | L00 §4.2                           |
| `host-bridge.ts`                          | correlation ids, `ping`/`pong`, `boot.progress`, `vault.wrap/unwrap` (safeStorage), `loginItem.*`, `legacy.readUiSettings`, `os.openExternal {url, source}`, `os.revealPath`, `os.chooseFolder`, `os.pickSave`          | L01 §3.6, §11; L03 §4.1; L26 §3    |
| `meta.ts`                                 | add `accessFor`, `scope`, `topics`, `idempotent`, `heavy`, `allowedWhileDraining`, `maxInputBytes`, `timeoutMs`, `frozen`, `principals` to `ProcedureMeta`                                                              | L01 §3.2, §11                      |
| `version.ts`                              | bump to `0.2.0` (new minor: pre-1.0 clients need the same minor)                                                                                                                                                        | L01 §5.9                           |
| `views/*`                                 | the M1 view changes listed in L10 §11, L25 §9 and L26 §9; legacy adapters keep working until each store migrates                                                                                                        | L30 §5.3                           |

Rule for every schema: Zod in `src/contracts`, TypeScript types inferred, and no `any`.

### 2.2 RPC procedures

Access: **R** remote-allowed, **L** local-only, **R\*** remote-allowed with a per-input `accessFor`.
"sens." means `sensitive` (never logged, never stored in `idempotency_keys`, L01 §5.4). Every
command takes an optional `idempotencyKey` (L00 §4.3) and returns `CommandResult { value, changeSeq }`.

**L01 (`system`, `feed`, `streams`): 11 new or changed**

| Procedure                          | Kind    | Input → output                                                                                                                   | Access       |
| ---------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `system.hello`                     | query   | `{contractVersion, client}` → `{…, buildId, instanceId, dataEpoch, coreEpoch, changeSeqHead, capabilities, safeMode, principal}` | R            |
| `system.boot`                      | query   | `{}` → `{hello, settings, onboarding, status, profile, sidebar}` (`status` is L22/M3: `null` in M1, see §6)                      | R            |
| `system.health`                    | query   | `{}` → `{state, uptimeMs, eventLoopLagMs, dbWriterQueue, activeStreams}`                                                         | R            |
| `system.info`                      | query   | existing; add `safeMode`                                                                                                         | L            |
| `system.activity`                  | query   | `{}` → `Activity` (§5.5; run counts are 0 until M3); scope `read`                                                                | R            |
| `system.leaveSafeMode`             | command | `{}` → `{ok}`                                                                                                                    | L            |
| `system.v1.version`, `.v1.metrics` | query   | frozen (`frozen: 'system.v1'`); scope `read`                                                                                     | R            |
| `feed.changes`                     | stream  | `{after, topics?}` → frames `items`, `snapshot`, `lagged`, `resync`, `heartbeat`, `end`                                          | R (by topic) |
| `streams.cancel`                   | command | `{streamId}` → `{ok}`                                                                                                            | R            |
| `streams.ack`                      | command | `{streamId, cursor}` → `{ok}` (`allowedWhileDraining`, `idempotent`)                                                             | R            |

`system.ping` stays. Deferred: `system.v1.listRuns` and `system.v1.stopRuns` (they need L06 runs,
M3).

**L03 (`vault`, `secrets`, `folders`, `audit`): 18**

| Procedure                                                                          | Kind    | Notes                                                                             | Access |
| ---------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------- | ------ |
| `vault.status`                                                                     | query   | `uninitialized \| unlocked \| locked \| unavailable \| …` (§4.1)                  | R      |
| `vault.setup`, `vault.unlock`, `vault.setRecoveryPassphrase`                       | command | sens.; scrypt KEK, AES-256-GCM (§5.1)                                             | L      |
| `vault.rekey`                                                                      | command | sens.; §11 input shape                                                            | L      |
| `vault.reset`                                                                      | command | `{confirm: 'RESET'}`                                                              | L      |
| `secrets.list`                                                                     | query   | metadata only                                                                     | L      |
| `secrets.set` (sens.), `secrets.delete`                                            | command |                                                                                   | L      |
| `secrets.reveal`, `secrets.copy`                                                   | command | sens.; value only to `local-desktop`; copy goes through the main clipboard bridge | L      |
| `secrets.createForm`, `secrets.submitRequested` (sens.), `secrets.cancelRequested` | command | Secure Form, `origin: 'ui'` only in M1 (agent forms need runs, M3)                | L      |
| `folders.trust`, `folders.untrust`                                                 | command | see the row-MAC note in §6                                                        | L      |
| `folders.list`                                                                     | query   |                                                                                   | L      |
| `audit.list`                                                                       | query   | `events` rows with `audit = 1`                                                    | L      |

Exact access per row is in L03 §3 and wins over this table. Deferred: `secrets.setAllowOnHosts`
(M9), `media.*` (M4, with the media proxy; the `media_allowlist` table and its defaults are created
in M1 per L03 §11), `links.preview` and `frames.register` (M4).

**L10 (`agents`, `onboarding`): 25**

Queries: `agents.list` (paged `AgentSummary`), `agents.get`, `agents.activity`,
`agents.instructionVersions`, `agents.templates`, `agents.validate`, `agents.draft`,
`onboarding.starterTeam`.
Commands: `agents.saveDraft`, `agents.discardDraft`, `agents.create`, `agents.update` (`rev`,
returns `db.conflict` on a stale rev), `agents.restoreInstructions`, `agents.duplicate`,
`agents.pause`, `agents.resume`, `agents.archive` (`cancelRuns` is a no-op through the run port in
M1), `agents.unarchive`, `agents.delete` (`confirmName`), `agents.reorder`, `agents.saveTemplate`,
`agents.renameTemplate`, `agents.deleteTemplate`, `agents.restoreTemplate`, `onboarding.createTeam`.
Access per L10 §3. Deferred: `agents.live` (stream fed by runs; L30 store #28 is M3),
`agents.storage` (M4), `agents.export`, `agents.importStage`, `agents.importCommit` and
`agents.importDiscard` (they need skills, memory and knowledge, M4).

**L06 (`conversations`): 10, M1 subset**

`conversations.list` (`{status?, kind?, includeHidden?, cursor?, limit}`, R),
`conversations.get` (R; `RunView[]` is always `[]`), `conversations.create` (R; `dm` only in M1,
other kinds return `conversation.kind_unsupported`), `conversations.update` (R\*: local-only when it
raises `permissionMode`), `conversations.markRead` and `conversations.markUnread` (R),
`conversations.finish`, `conversations.archive` and `conversations.reopen` (R),
`conversations.delete` (L). Deferred to M3: `messages.*`, `conversations.fork`,
`conversations.switchModel`, `conversations.export`, `sessions.*`, `runs.*`.

**L26 (`settings`, `profile`, `onboarding`, `app`): 16**

`settings.all` (R), `settings.set` (R\* by key policy), `settings.reset` (R\*, atomic),
`settings.shortcuts` (R), `settings.setShortcut` (R, own device), `profile.get` (R),
`profile.update` (L), `profile.clearAvatar` (L), `onboarding.status` (R, `read`),
`onboarding.complete` (L), `app.about` (R; devices get only `version` and `contractVersion`),
`app.revealPath` (L), `app.chooseFolder` (L), `settings.importLegacy` (L),
`settings.legacyReview` (L), `settings.dismissLegacyReview` (L). Deferred: `profile.setAvatar` (it
takes an L14 `uploadId`; uploads are M4). `app.storageStats` goes with package P3 (§3).

**L25 (`search`, `inbox`): 9**

`search.query` (agents and conversations only), `search.rebuild` (L); the inbox shell:
`inbox.list`, `inbox.counts`, `inbox.latest`, `inbox.markRead`, `inbox.markAllRead`, `inbox.snooze`,
`inbox.unsnooze`. Deferred: `search.inConversation` (M3, needs messages), `search.home`,
`needsYou.*`, `notifications.*` (M7).

**L02 (`storage`, `jobs`): 17, only if the coordinator keeps P3 in M1 (§6, risk 1)**

`storage.stats`, `storage.listBackups`, `storage.backup`, `storage.restore`,
`storage.deleteBackup`, `storage.export` (`PathGrant`), `storage.inspectImport` (`PathGrant`),
`storage.import`, `storage.importAgents`, `storage.lastImportReport`, `storage.wipe` (confirm
token), `storage.checkIntegrity`, `storage.rebuildProjections`, `storage.recount`,
`storage.clearCache`, `jobs.watch` (stream), plus L26 `app.storageStats`. All are local-only per
L02 §3.

**Total: 89 procedures without storage, 106 with it.**

### 2.3 Error codes, topics, events, settings keys, kernel meta, ID prefixes

| Kind                     | Add for M1                                                                                                                                                                                                                                                                                                                                                                                                                                    | Ref                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Errors L01               | `core.safe_mode`, `core.host_timeout`, `devattach.refused`                                                                                                                                                                                                                                                                                                                                                                                    | L01 §3.7           |
| Errors L02               | `db.busy`; with P3, the `storage.*`, `import.*` and `backup.*` codes of §3.1                                                                                                                                                                                                                                                                                                                                                                  | L02 §3.1           |
| Errors L03               | `vault.locked` (with `params.reason`), `vault.unavailable`, `vault.invalid_state`, `vault.unreadable`, `vault.wrong_passphrase`, `vault.weak_passphrase`, `secret.not_found`, `secret.in_use`, `secret.not_revealable`, `secret.too_large`, `secret.origin_mismatch`, `secure_form.not_found`, `secure_form.expired`, `secure_form.answered`, `folder.forbidden`, `folder.untrusted`, `fs.not_found`, `env.secret_name`, `path.grant_invalid` | L03 §3.3, §11      |
| Errors L10               | `agent.not_found`, `agent.invalid`, `agent.name_taken`, `agent.limit_reached`, `agent.is_lead`, `agent.invalid_transition`, `agent.archived`, `agent.confirm_mismatch`, `agent.busy`, `agent.version_not_found`, `agent.output_dir_unavailable`, `agent.no_model`, `template.not_found`, `template.name_taken`, `template.limit_reached`                                                                                                      | L10 §3             |
| Errors L06               | `conversation.not_found`, `conversation.kind_unsupported`                                                                                                                                                                                                                                                                                                                                                                                     | L06 §3             |
| Errors L26               | `settings.unknown_key`, `settings.invalid_value`, `settings.forbidden`, `settings.precondition`, `shortcut.reserved`, `shortcut.invalid`, `shortcut.conflict`, `profile.invalid_name`, `profile.invalid_email` (`profile.avatar_invalid` can wait for M4)                                                                                                                                                                                     | L26 §3             |
| Topics                   | `agents`, `agent:<id>`, `templates`, `conversations`, `conversation:<id>`, `settings`, `profile`, `vault`, `app`, `inbox`                                                                                                                                                                                                                                                                                                                     | L00 §4.6, L01 §5.8 |
| Events (persisted / bus) | `core.*`, `client.*`, `power.*`, `screen.*`, `network.changed` (L01 §3.5); `agent.created/updated/deleted/paused/resumed/archived/unarchived` (persisted), `agent.duplicated`, `template.saved/deleted` (bus); `conversation.updated` (bus only, L06 AC 48); `settings.changed`, `profile.changed`, `onboarding.completed` (L26 §3); vault and secret audit events (L03 §3.2, §5.12)                                                          | L18 §2.6           |
| Settings                 | the whole §5.1 registry (§2.1); the `settings.mac` column waits for M3 (row MAC)                                                                                                                                                                                                                                                                                                                                                              | L26 §5.1, §11      |
| `kernel_meta` keys       | `data.epoch`, `boot.stable`, `settings.legacyImportedAt`, `vault.unlockAttempts`; with P3 also `backup.lastAt`, `import.lastReport`                                                                                                                                                                                                                                                                                                           | L02 §2.2, L26 §11  |
| ID prefixes              | none needed for M1. Add `tsl tso evs ihg hin fac` at their own milestones (L00 §4.1)                                                                                                                                                                                                                                                                                                                                                          | L00 §4.1           |
| Retryability             | L06, L10, L25 and L26 codes have no retryable column; the coordinator assigns `retryable: false` to all of them (they are validation or state errors) and records that in L00 §4.4                                                                                                                                                                                                                                                            | L00 §4.5           |
| Message keys             | `en.json` and `pt-BR.json` entries for every new code, `onboarding.vault_later_permissions`, `media.always_load_host_wide`, safe-mode banner, quit dialog                                                                                                                                                                                                                                                                                     | L26 §11, L01 §5.3  |

### 2.4 Migrations (coordinator writes them; implementers request changes)

Rule for M1 (measured on better-sqlite3 13.2 / SQLite 3.54.1 with `foreign_keys=ON`): a
`REFERENCES` clause that names a table that does not exist yet makes **every** INSERT, UPDATE or
DELETE on the referencing table fail with "no such table", even when the column is NULL. So M1
migrations **omit every column whose FK targets a later table**. The owning milestone adds the
column with `ALTER TABLE … ADD COLUMN … REFERENCES … ON DELETE SET NULL`. That works on STRICT
tables, and SET NULL fires correctly (also measured).

| Id                                    | Tables                                                                                                                                                                                                                            | Ref                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `20261214000000_kernel_m1`            | `idempotency_keys`, `device_settings`, `jobs`; `ALTER events ADD origin`                                                                                                                                                          | L01 §2, L02 §2.2, L26 §2.2 |
| `20261214000100_db_blobs`             | `blobs`, `blob_refs` (only with P3; blobs are needed by no other M1 package)                                                                                                                                                      | L02 §2.2                   |
| `20261214000200_secrets_init`         | `secrets`, `vault_keys` (columns in L02 §2.2), `trusted_folders`, `media_allowlist` (+`path_prefix`, default rows), `secure_forms` **without** `run_id` (added at M3 with its FK to `runs`)                                       | L03 §2, L02 §2.2           |
| `20261214000300_settings_profile`     | `profile`                                                                                                                                                                                                                         | L26 §2.3                   |
| `20261214000400_agents_init`          | `agents` (`perm_mac` default `'unsigned'`), `agent_instruction_versions`, `agent_extra_dirs`, `agent_activity`, `agent_templates`, `agent_template_skills`, `agent_drafts`, `onboarding_created_agents`, `agent_tombstones`       | L10 §2                     |
| `20261214000500_engine_conversations` | `conversations` **without** `task_id` (M7), `automation_id` (M7), `worktree_id` (M6), `host_id` (M10), `active_session_id` (M3), `external_thread_key` (M3, L06 §11); index `(status, hidden, pinned DESC, last_message_at DESC)` | L06 §2.1                   |
| `20261214000600_search_init`          | `search_docs`, `search_fts` (FTS5, `unicode61 remove_diacritics 2`, `prefix '2 3'`, external content), `search_titles_tri` (trigram), triggers                                                                                    | L25 §2.1                   |
| `20261214000700_inbox_init`           | `inbox_items`                                                                                                                                                                                                                     | L25 §2.2                   |

Not in M1: `agent_imports`, `agent_storage_usage` (M4), `guardrail_narrowings` and `settings.mac`
(M3), `notification_log`, `needs_you` (M7), `conversation_members` (L19, M7; in M1 a DM's member is
its `lead_agent_id`). Each migration has a schema test, per the `db-migration` skill. L02 AC 19
(every table is listed in §2.3) runs at the end of M1.

### 2.5 `compose.ts` wiring points

`openCore` → `compose` grows in this order (each step in its own block so merges do not conflict):

1. kernel additions (`mutex`), `kernel_meta` `data.epoch` and `boot.stable` (L01 §5.2 steps 6 and 12).
2. `secrets`: vault (wrap/unwrap through the HostBridge port; injected key wrapper headless and in
   tests), secret store, redactor fed to the logger.
3. `settings`: registry-validated repository over `db/settings` and `device_settings`, profile
   (created on first boot from a `GitConfig`/`OsUser` port), onboarding.
4. `agents` (ports in: `RunControl` fake, `ModelCatalog` fake returning `unknown`, `FolderTrust` from
   secrets, `Conversations` from engine).
5. `engine` (conversations only; port in: `AgentDirectory`).
6. `search` (`SearchSource.document` from agents and engine), `inbox` (shell).
7. `storage` services in `db` (jobs runner, blobs, backups), only with P3.
8. api: idempotency store, stream registry and credit, `system.boot` aggregator (settings, onboarding,
   profile, sidebar from `conversations.list`, `status: null`), router with every M1 procedure.

`CorePorts` gains `hostBridge` (main calls with correlation ids, `core.no_host` when headless),
`keyWrapper`, `gitConfig`, `osUser`. `RouterDeps` becomes a record of module facades. The coordinator
writes the stub routes (each handler throws `rpc.not_found`) so each package fills in only its own
handlers file: `src/core/api/routes/<module>.ts`. That is a router split the coordinator makes once.

### 2.6 `package.json`, scripts, configs, test helpers

- **Dependencies**
  - `ws` (+ `@types/ws` dev): Core WebSocket listener for `koda-core serve --dev-attach` (L01
    §5.13). The real-Core leg of the contract test connects through it (L28 §5.4). The WebSocket
    transport is ADR 0002 item 2, and L24 already names `ws`.
  - One **pure-JS, read-only leveldb reader**, a production dependency of main, for
    `legacy.readUiSettings` (L29 §5.2, L30 §5.10.1). The coordinator picks it at M1. A native
    binding (for example `classic-level`) is excluded by L29.
  - Nothing else. The vault uses `node:crypto` scrypt and AES-256-GCM (L03 §5.1). FTS5 is built
    into better-sqlite3 (ADR 0002 item 3).
- **Scripts** (L30 §5.12, §11; L28 §5.9): `test:contract`, `dev:core` (creates `.koda-dev`, runs
  `koda-core serve --dev-attach`), `spec:coverage` (L28 §5.9; needed for L26 ACs 17 and 21), and
  `build:pwa` as a placeholder until M10. Update the command table in `AGENTS.md`.
- **Vitest**: add a `contract` project (`test/contract/**/*.contract.ts`, Node).
- **Vite / electron-vite**: `define __KODA_TARGET__` (`desktop` | `web`); `env.d.ts` declaration;
  the `core-cli` entry (L30 §5.12 table).
- **ESLint**
  - Core: allow `*.test.ts` files (only those) to import `core/*/testing.ts`. Today the boundary
    rule blocks `src/core/db/testing.ts` and `src/core/api/testing.ts` for every other module, so
    each module would have to copy `migratedTestDb`.
  - Renderer (L30 §5.12): a `contracts` element; type-only imports from `@orpc/*`; ban `zod` and
    `@orpc/server` in the renderer; ban `@/services/mock-core` outside `services/`.
- **Test helpers to export** (from `*/testing.ts`, reached only by tests): `migratedTestDb`,
  `openTestCore` (extended with module facades), a `fakeHostBridge`, an injected `testKeyWrapper`
  (Linux CI has no secure keyring, ADR 0002 consequences), and `fakeGitConfig` and `fakeOsUser`.
- **Contract harness** (L28 §5.4): `test/contract/transport.ts` (the `mock` factory and the
  `real` factory: temp dir + dev-attach WS), `validating-client.ts`,
  `behaviour.list.json` (generated by `scripts/contract-top-commands.ts`),
  `use-resource.ratchet.json` with the **measured** baseline (95, see §6).
- **CI**: add a `contract` job and a "web e2e real Core" job (L28 §5.9 push gate). `spec:coverage`
  joins `check` once ACs are tagged.

## 3. Implementer work packages

Owned directories are disjoint. Every Core package uses the `add-core-module` skill for a new module
and the `add-rpc-endpoint` skill for each handler in its `api/routes/<module>.ts`. Schema changes go
through the coordinator, following the `db-migration` skill. Each package also owns its contract
suite file `test/contract/<module>.contract.ts`.

### P1 Spine: Core runtime and desktop supervision (L01)

- **Goal**: L01's M1 items (§11): the hello/boot split, the feed with topics, coalescing (50 ms per
  topic and entity), heartbeat, credit (2,000 items / 1 MiB), `lagged`, `streams.*`, idempotency
  (per-boot HMAC `input_hash`; sensitive procedures are never stored), `accessFor`, `scope`, the
  draining gate, safe mode, the HostBridge with correlation ids and a 10 s timeout, ping/pong (kill
  after 3 missed), `boot.progress` (progress-aware 30 s timer), the queued `requestPort`, the
  supervisor `blocked` state and crash-loop count (5 in 120 s), the quit gate (§5.5), dev attach,
  and the `os.openExternal` allow-list check in main.
- **Owns**: `src/core/api/` (except the module route files), `src/core/host/`, `src/core/kernel/`,
  `src/main/`, `src/preload/`.
- **Ports**: offers `HostBridge`, `IdempotencyStore`, `StreamRegistry`, `Mutex`. Consumes module
  facades only through `compose.ts`.
- **ACs (L01 §10)**: 1–6, 10–17, 21, 23, 24, 30, 31, 32 (non-run parts), 33, 34 (non-run parts).
  Give the supervisor an injectable clock and timers (main is not under the determinism lint, but
  ACs 6, 30 and 31 use the fake clock).
- **Deps**: none. Start first. It can fake every module with the stub routes.
- **Skills**: `add-rpc-endpoint`.

### P2 Secrets: vault, Secure Form, redaction, env allow-list, folder trust, audit (L03, M1 part)

- **Goal**: L03 §4.1 vault state machine with one data key (safeStorage wrap through the bridge;
  passphrase scrypt headless); per-secret AEAD; Secure Form `ui` flow (§5.4); redactor (§5.6) wired
  into the logger; the child-env allow-list builder (§5.5, consumed by kernel `process.spawn` at
  M3); `isOpenableExternalUrl`; folder trust (§5.13) writing `mac = 'unsigned'`; audit list.
- **Owns**: `src/core/secrets/`.
- **Ports**: offers the L03 §3.1 ports (vault, secret store, redactor, path grants, folder trust).
  Consumes `HostBridge` (fake in tests) and `KeyWrapper`. `prepareCovered`/`rowMac` are declared
  and throw `core.internal` until M3.
- **ACs (L03 §10)**: 1–4, 6, 7 (fake keychain), 8 (non-run part), 9, 10, 20 (partial), 21, 22, 23,
  27, 28, 46, 47 (partial), 51, 52 (partial), 53, 54 (partial), 58.
- **Deps**: P1's HostBridge shape (frozen in §2.1; use the fake until P1 merges).
- **Skills**: `add-core-module`, `add-rpc-endpoint`.

### P3 Storage: jobs, blobs, backups, export/import, wipe (L02 M1), **conditional**

- **Goal**: the L02 header's M1 scope: durable `jobs` queue (lease, retry, prune §5.7), blob store
  with refs and GC (§5.4), online backup/restore/delete (§5.8), export/inspect/import with sealing
  and `PathGrant` inputs (§5.10), wipe (§5.11), integrity check, `app.storageStats`.
- **Owns**: `src/core/db/` except `migrations/`, plus a new `src/core/storage/` facade if the
  coordinator prefers to keep `db` thin.
- **Ports**: offers `Jobs`, `Blobs`, `Backups`. Consumes `HostBridge` (`os.pickSave`, `loginItem`,
  `power.cancelAllWakes`), the secrets port (wipe and export exclusion), and the `ImportSanitizer`
  registry (L03 `COVERED_ROWS` is M3: an empty registry in M1).
- **ACs (L02 §10)**: 1, 2 (if read workers land), 7–10, 11 and 13 (for M1 tables), 12, 14, 15, 17,
  19, 20, 21, 23–26, 32, 39, 40, 42; L26 AC 14.
- **Deps**: P1 (bridge), P2 (secrets exclusion). Can start against fakes.
- **Skills**: `add-rpc-endpoint`, `db-migration` (via the coordinator).

### P4 Agents (L10)

- **Goal**: the 25 procedures in §2.2; validation from `contracts/entities/agent.ts`; drafts
  (1 s idle save is the renderer's job), templates with soft delete, instruction versions, reorder,
  tombstones, the lead rule (`agent.is_lead`), `onboarding.starterTeam`/`createTeam` (idempotent per
  run), activity projection from its own events, `SearchSource.document` for agents, `perm_mac`
  left `'unsigned'`.
- **Owns**: `src/core/agents/`.
- **Ports**: offers `AgentDirectory` (get, list, lead, active ids) and `SearchSource`. Consumes
  `Conversations.openDm` (engine), `RunControl` (fake: no active runs), `ModelCatalog` (fake:
  `modelStatus: 'unknown'`; L04 is M2), `FolderTrust` (secrets), `SkillsPort` (fake, M4).
- **ACs (L10 §10)**: 1–5, 10, 17, 18, 20 (partial), 21 (DM via conversations; `no_model` on send is
  M3), 22, 23, 25, 32.
- **Deps**: P6 for `openDm`, which can be faked.
- **Skills**: `add-core-module`, `add-rpc-endpoint`.

### P5 Settings, profile and first run (L26)

- **Goal**: registry-validated `settings.*` with W/D scope, L/R/S policy and `accessFor` by key;
  default means no row; `settings.changed` per write; shortcuts with reserved and conflict rules;
  profile created from git config or the OS user; `onboarding.status/complete` with landing (DM with
  the lead, else the first agent, else `/agents`); `app.about`, `revealPath`, `chooseFolder`; legacy
  import, review and dismiss; the main-side effects of `launchAtLogin` and `workspaceFolder`
  (precondition through a fake `ActiveRuns` port).
- **Owns**: `src/core/settings/`.
- **Ports**: offers `Settings` (typed get and subscribe; every later module reads keys through it)
  and `Profile`. Consumes `AgentDirectory`, `Conversations.openDm`, `HostBridge`, the vault status
  (for the onboarding vault branch), `ActiveRuns` (fake).
- **ACs (L26 §10)**: 1, 2, 3, 4, 5, 6 (settings and `agentLocale` parts), 7, 9, 11, 12, 13, 15, 16
  (with R2), 20, 22, 23, 25 (non-guardrail parts), 27, 28, 29. ACs 17 and 21 are `spec:coverage`
  checks owned by the coordinator.
- **Deps**: P4 and P6 for landing (fakes until they merge).
- **Skills**: `add-core-module`, `add-rpc-endpoint`.

### P6 Conversations, search and inbox shell (L06 M1 subset, L25 M1)

- **Goal**: `conversations.*` (10) with the §4.3 status machine (active/finished/archived), pinned,
  muted, read marker and `unread_count` (always 0 without messages; `markUnread` sets the override
  of §5.10), tombstone and purge job, `conversation.updated` on the bus only; `SearchSource.document`
  for conversations. Search: index (FTS5 + trigram), ranking (§5.1), fuzzy re-score, literal escaping
  of FTS syntax, rebuild. Inbox shell: `inbox_items` and the 7 inbox procedures with no producers
  (producers come in M7).
- **Owns**: `src/core/engine/` (only `engine/conversations/` in M1), `src/core/search/`,
  `src/core/inbox/`.
- **Ports**: offers `Conversations` (`openDm`, `create`, `get`) and `SearchSource`. Consumes
  `AgentDirectory`.
- **ACs**: L06 §10: 26 (`markRead` part), 31 (delete and `permissionMode` parts), 46 (hidden part),
  48 (title, autoCompact, archive, pinned). L25 §10: 2, 4, 6, 9 (snooze without events), 10, 17,
  18 (agents and conversations), 19 (conversation part).
- **Deps**: P4 (fake `AgentDirectory`).
- **Skills**: `add-core-module`, `add-rpc-endpoint`.

### R1 Renderer data layer and mock Core (L30 §4, §5.1–§5.8, §5.12)

- **Goal**: transports `mock | ipc | ws` selected by `__KODA_TARGET__` and the dev flag; the
  in-memory **mock Core** in `services/mock-core/` implementing the same contract for every
  procedure in `implemented.ts` (no Zod import; `KODA_MOCK_CORE_SENTINEL`); the query cache,
  `useQuery`, `usePagedQuery`, `useStream`, `runCommand`/`useCommand` (optimistic patch, rollback,
  toast sink), `useConnection` and banner (§4.1), `seedCache`, feed-driven invalidation; legacy
  adapters returning `unavailable` on desktop for unmigrated stores; the contract harness transport
  factories and `validating-client.ts`.
- **Owns**: `src/renderer/src/services/`, `test/contract/transport.ts`,
  `test/contract/validating-client.ts`, `e2e/fixtures/` (transport and seed).
- **Ports**: the RPC contract only.
- **ACs (L30 §10)**: 1–17, 20–26, 32, 34–37 (each that is about the data layer). ACs 18–19 need
  `sessions.send` (M3). ACs 27–30 and 33 are PWA (M10).
- **Deps**: the contract freeze only. Runs in parallel with every Core package.
- **Skills**: `wire-feature-store` (for the adapter pattern).

### R2 Store migration, batches A then B (L30 §5.9)

- **Batch A: settings and shell.** #21 `features/settings/lib/settings-store.ts`, #32
  `shared/preferences/preferences-store.ts` (writes `koda.boot`), #20 `features/search/store.ts`
  (results from `search.query`, recents stay in `koda.search`), #2
  `design-system/primitives/toast-store.ts` (command error sink); profile/user menu (`profile.get`,
  "Quit Koda"), `/welcome` onboarding (`onboarding.*`, vault branch, `FIRST_CHAT` replaced by the
  returned landing), `settings.importLegacy` on first boot.
- **Batch B: agents and sidebar.** #8 `features/agents/store/agents-store.ts` (deleted), #7
  `draft-store.ts`, #4 `SaveBar.tsx` (`expectedRev`, "Changed elsewhere"), #10
  `templates-store.ts`, #24 `features/sidebar/lib/sidebar-store.ts` (pinned, muted, archived and
  read override go to `conversations.*`; layout stays in `koda.sidebar` v2); legacy adapters
  `session.user`, `session.shortcuts`, `agents.list/get`, `agents.templates`,
  `chat.conversations/conversation`, `onboarding.starterTeam`; `sidebar.sections` removed.
- **Owns**: `src/renderer/src/features/{settings,search,onboarding,agents,sidebar}/`,
  `src/renderer/src/shared/preferences/`, the toast store, the user menu in `app/`, and the
  `en.json`/`pt-BR.json` entries it adds. String additions that other packages need go through
  R2 as requests.
- **ACs**: L30 §10 store and migration ACs, L26 16 (renderer half), the ratchet lowered in each
  migration commit.
- **Deps**: R1 merged. Batch A needs P5 and P6 (search); batch B needs P4 and P6. Until a Core
  package merges, R2 works against the mock Core.
- **Skills**: `wire-feature-store`.

## 4. Merge order

Serial queue. At **every** merge: `pnpm check` (typecheck, lint, unit) is green on the three OS
legs, `pnpm format:check` is green, there is no new lint suppression without a reason, review is
done, and the package's ACs have tests named after them.

| #   | Merge                                                     | Also green at this merge                                                                                                                        |
| --- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | Coordinator freeze (§2), stub routes, migrations, configs | `pnpm build`, `e2e`, `e2e:electron`; migration schema tests; the router serves every M1 name with `rpc.not_found`                               |
| 1   | P1 spine                                                  | `e2e:electron` (port handover, reload, restart, safe-mode banner); `pnpm dev:core` + dev attach smoke                                           |
| 2   | R1 data layer + mock Core                                 | `pnpm e2e` (mock), bundle checks (no sentinel or `ZodError` in desktop), contract job running the mock leg on the procedures implemented so far |
| 3   | P2 secrets                                                | contract job (mock × real) for `vault.*`, `secrets.*`; canary scan (no secret in logs, events or RPC results)                                   |
| 4   | P5 settings/profile/onboarding                            | contract job for `settings.*`, `profile.*`, `onboarding.*`, `app.*`                                                                             |
| 5   | P4 agents                                                 | contract job for `agents.*`; behaviour cases for the agents commands in `behaviour.list.json`                                                   |
| 6   | P6 conversations, search, inbox shell                     | contract job for `conversations.*`, `search.*`, `inbox.*`; `system.boot` returns a real sidebar                                                 |
| 7   | P3 storage (if kept)                                      | L02 crash-injection tests; wipe returns to onboarding in `e2e:electron`                                                                         |
| 8   | R2 batch A, then 9: R2 batch B                            | `pnpm e2e` on mock **and** "web e2e real Core"; ratchet lowered; store table rows marked done                                                   |

P2 to P6 can swap order if one is late; each depends on others only through fakes. R2 batch A
needs 4 and 6; batch B needs 5 and 6.

## 5. M1 exit gate

### 5.1 Checklist

Ticked at the M1 close (2026-12-11, branch `claude/wizardly-archimedes-6qmdw3`) with the command
that shows it. Items left open say why.

- [x] Contract suite green on both legs: the mock Core (validating client) and the real Core over
      dev-attach WS, for every procedure in `mock-core/implemented.ts`. Procedures not implemented
      by the mock are absent from its `hello.capabilities` (L28 §5.4). Evidence: `pnpm test:contract`
      (mock leg) → 4 files, 20 passed, 15 skipped (real-only cases), and `pnpm test:contract:real`
      → 4 files, 34 passed, 1 skipped.
      The real Core runs with a temp `HOME` (`harness.contract.ts` asserts it).
- [x] Behaviour cases for the ten commands in `behaviour.list.json` pass on both backends. Evidence:
      `behaviour.contract.ts` in the same two runs.
- [x] Bundle checks: the desktop bundle has no sentinel and no `ZodError`; the web bundle has the
      sentinel and no `ZodError`. Evidence: "bundle checks (L30 §5.12)" in
      `renderer-meta.contract.ts`, green in `pnpm test:contract:real` after `pnpm build`.
- [x] L30 §5.9 table: rows 2, 4, 7, 8, 10, 20, 21, 24 and 32 migrated, with the commit recorded per
      row; legacy adapters of §5.3 marked M1 removed; the `useResource` ratchet is below the start
      baseline. Evidence: the commit is in each row's milestone cell; the ratchet file says 71
      (70 measured) against the start baseline of 95; `use-resource.ratchet` test green in
      `pnpm check`.
- [ ] `pnpm e2e` (mock + a11y) and web e2e against a real Core pass; `e2e:electron` passes on Linux
      (port handover, reload, Core restart, safe mode, quit gate). Met: `pnpm e2e -- --trace off`
      → 145 passed and `xvfb-run -a pnpm e2e:electron` → 3 passed (`core.electron.ts`,
      `supervision.electron.ts`: safe mode after five crashes, quit drain). Not met: no web e2e spec
      runs against a real Core yet (the fixtures accept transport `attach`, no spec uses it).
- [ ] CI push gate (L28 §5.9) green: format, typecheck, lint, unit (3 OSes), contract, web e2e mock
      and real, Electron e2e (Linux), `spec:coverage`. Branch-health legs (Electron e2e on macOS
      and Windows) are green on the milestone commit. Not verifiable here: no CI run on the
      milestone commit, no macOS or Windows machine, and the `spec:coverage` script does not exist
      yet. Locally green: `pnpm format:check`, `pnpm check`, `pnpm build`, contract (both legs).
- [ ] Every M1 AC listed in §3 has a passing test named after it; `[manual]` ones have checklist
      evidence (L28 §9). Not verified: without `spec:coverage` there is no mechanical AC-to-test
      check, and a hand audit of every AC was not done in the closing pass.
- [x] L-docs updated wherever code differs (e.g. the ratchet baseline, `status: null`, the FK
      columns added later). Closing-pass edits: L00 §4.5 (message-key walker), L01 step 5 and §11,
      L02 §3.1, §4.4, §5.4, §11 (`storage.busy`, restore-at-next-boot request, migration steps),
      L10 AC 2 (shared validation table), L28 §5.4 (temp `HOME`), L30 §4.2, §5.9, §5.12.

### 5.2 Explicitly deferred to M2+

- **L01**: runs in `system.v1.listRuns/stopRuns`, ACs 7–9 and 18 (M3), 19 (perf), 20 and 22
  (dev-attach hardening beyond the M1 smoke), 25–29, 35.
- **L02** (if P3 is kept): ACs 16 (M3), 18 (M4, `sqlite-vec`), 22, 27, 31, 33–36 (row MAC, runs,
  MCP, hosts), 28 (needs messages, M3), 29, 37 (M4), 30 (M11), 38 (M10), 41 (M2). If P3 is not
  kept, all of L02's M1 scope moves to M2 and L26 AC 14 with it.
- **L03**: row MAC and its ACs 26, 30, 36–38, 42–44, 48–50, 59 (M3); media, SSRF and frames ACs
  14–17, 55, 56 (M3/M4); hardening ACs 12, 13, 15, 18, 19 (M0/M11); `secrets.setAllowOnHosts`,
  `token`/`computer` kinds (M9); host keys (M10); agent-origin Secure Forms (M3).
- **L06**: everything except the 10 conversation procedures: sessions, runs, messages, fork,
  switchModel, export, queue, recovery (M3).
- **L10**: ACs 6, 7–9, 11–16, 19 (partial), 24, 26–31, 33, 34; `agents.live`, `storage`,
  export/import.
- **L25**: search over messages, tasks, artifacts, automations and code (M3–M7); inbox producers,
  needs-you, notifications, `search.home` (M7).
- **L26**: ACs 8 (M3), 10 (M2, providers), 18 (M6), 19 (M4), 24 (M3), 26 (M4, avatar); the
  onboarding "Connect a model" step really connects only at M2, so in M1 it offers "I'll do this
  later" only.
- **L30**: rows 3, 9, 11, 13–19, 25, 27–29 at their milestones; ACs 18–19 (M3), 27–30 and 33 (PWA,
  M10).

## 6. Risks and open questions

1. **L02 scope conflict.** The L02 header and L00 §7 put blobs, backups, export/import and wipe in
   M1; the plan's M1 row does not. Decide before the freeze: keep P3 (17 more procedures and the
   `blobs` migration) or move it to M2 and edit the L02 header in the same commit.
2. **FKs to later tables break all DML** (measured). §2.4 drops those columns and adds them with
   `ALTER … ADD COLUMN` at their owner milestone. L06 §2.1 and L03 §2 (`secure_forms.run_id`) must
   say so.
3. **Row MAC at M3 versus rows written in M1.** `trusted_folders.mac` is NOT NULL and
   `agents.perm_mac` defaults to `'unsigned'`. L03 §5.14 says unsigned rows are never adopted; they
   are reset to the narrower value. So folders trusted in M1 are untrusted again on the first M3
   boot. That is acceptable before release, but L03 should say it.
4. **`system.boot.status`** belongs to L22 (M3). M1 returns `null`, so the schema must be nullable
   now or the contract changes at M3.
5. **Onboarding step 2** needs `providers.test` (L04, M2). M1 ships the vault branch and "I'll do
   this later" only.
6. **Ratchet baseline**: the code has 95 `useResource(` calls in 66 files; the spec says 94 in 65.
   Use the measured value and fix L28 §5.4 and L30 §5.6.
7. **Contract additions owed by the coordinator**: the `meta.ts` fields, `pairing` in the principal,
   the host-bridge messages, the retryability of the L06/L10/L25/L26 codes. All must land before P1
   starts, or P1 owns a moving target.
8. **`events.origin`** is missing from `kernel_init`. Editing an applied migration trips
   `db.migration_tampered` on existing dev data dirs, so use `ALTER`.
9. **Drizzle and the schema-equality test** (L02 AC 5/19): `drizzle-orm` is unused. Decide whether
   M1 adds `schema.ts` or drops Drizzle (that needs an ADR, since ADR 0002 names it).
10. **The leveldb reader** has no candidate yet. A pure-JS, maintained, read-only package may not
    exist; the fallback is a minimal reader in main (needs an ADR note).
11. **Test-helper lint rule** (§2.6). Without it, every module copies `migratedTestDb`, and the
    copies drift.
12. **"Inbox shell"** is not defined further in L25. This breakdown reads it as table + procedures
    with no producers. Confirm, or cut to the table only.
