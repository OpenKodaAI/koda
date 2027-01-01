# Owed by coordinator after M1 packages (collected from reports)

## P5 (merged)

- host-bridge: os.getLoginItem -> {openAtLogin} (L26 AC 29, §5.7)
- AppAboutFullSchema: commit/buildDate nullable (honest unknown)
- AC 28 move half: L10 port to relocate agent folders + input to request move
- L02 §2.2 kernel_meta keys: settings.firstRunLocale, settings.legacyReview
- compose: swap NO_AGENTS / NO_CONVERSATIONS placeholders for P4/P6 ports
- strings (R2): settings.chooseFolder.{workspace,worktrees,projects}; reason texts for settings.invalid_value {system,data_dir,agent_folder,not_writable,root}, settings.precondition {runs_active,login_item}

## P6

- P1/compose: guards.accessLoader for conversations.update -> engine.updateAccessRow(input.id)
- compose: real AgentDirectory into createConversations; register agents SearchSource before search.start(); real Jobs (kind conversations.purge)
- follow-ups: DM title doesn't follow agent rename; snooze cap at approval expiry (M3/M7); inbox retention prune (M7: done, L25 §2.2)

## P4

- guards.accessLoader holds a single loader -> per-path dispatcher (agents.update, conversations.update)
- agents.create / onboarding.createTeam idempotency in-memory -> durable store (P1)
- settingsOverDb writes workspace.leadAgentId directly -> settings port setter taking tx (P5)
- P6: openDm(agentId, principal) idempotent; deleteDms(agentId) needed
- no domain bus: agent.duplicated, template.saved, template.deleted not emitted
- templates.ts 286 lines (split)
- export/import stubs: ACs 18, 20, 32 deferred M4 (check breakdown said in scope!)

## P3

- DESIGN: restore/import/wipe apply at next Core start via koda.replace.json marker; P1 must supply real CoreRestart (L02 §4.4, §5.11 edited)
- L02 AC 2 read workers not built (needs worker threads + heavy routing in api)
- contract: StorageStatsSchema.freeDiskBytes nullable; BlobIdSchema /^blb_[0-9a-f]{64}$/; DiskGuard 'full' state
- own zip codec (no yazl/yauzl): stored entries, no ZIP64, fails >4GiB
- PathGrants.redeem not composed (P2) -> path procedures fail path.grant_invalid until wired; SecretsForStorage (P2)
- strings (R2): storage.confirm.{restore,delete_backup,export,import,wipe}.{title,detail}, storage.import.will_migrate, storage.integrity_failed detail
- touched interceptor.ts (critical disk gate), compose (applyPendingReplacement before openDb)

## P2

- contract: error codes secret.wrong_agent (+ secret.request_tainted M3); optional passphrase on vault.reset
- P1: host/runtime.ts pass secrets redactor to createLogger redact hook; compose returns ports with redacted logger (interceptor logs)
- P1: node-entry wire `koda-core vault init|change-passphrase` -> parseVaultArgs/runVaultCommand, no-echo prompt
- canary test bypasses interceptor (lint); P3 re-exported createInProcessClient from api/testing.ts -> rerun canary through interceptor
- AC 5: interrupted rekey not resumed at boot
- wire: PathGrants (secrets.paths) -> storage; FolderTrust -> agents; SecretsForStorage
- strings (R2): vault.reset.confirm_{title,detail}, secrets.reveal.confirm_{title,detail}, secrets.copy.confirm_{title,detail}

## P1

- vitest.config.ts: add 'src/main/**/*.test.ts' to node project (25 tests)
- package.json: dev:core script (L30 §5.13)
- host-bridge: Core->main restart message for leaveSafeMode (today exit code 75); network.changed source in main
- rpc/system.ts: v1.metrics.diskFreeBytes nullable
- build: stamp KODA_BUILD_ID
- db/lock.ts: LockInfo listen?/devAttach
- db writer before-commit hook so idempotency row is in the command's tx (M1 interim documented)
- AC 34 output part: undeclared output fields are dropped, not core.internal -> decide (keep: drop; reword AC)
- AC 1 second-instance two-process test missing
- compose.ts 422 lines, interceptor.ts 325 -> split
- strings: shell.quit._, shell.updating, shell.coreFailed._, shell.blocked.* (in src/main/strings.ts; also renderer locales)
- open: legacy.readUiSettings null (leveldb reader); Stop koda-core Windows path; tray (L25); os.setLoginItem unsupported on Linux until L29

## R1 (branch worktree-agent-a41f603c09c1fbb17) — merge after Core integration

- **KODA_TARGET** define ('desktop'|'web'|'pwa') in vite.shared.ts, vite.web.config.ts, electron.vite.config.ts + env.d.ts (target.ts guesses via window.koda; desktop bundle may contain mock chunk until then)
- scripts: dev:core, build:pwa, contract:top-commands
- CI: contract job (build + build:web before test:contract); real leg KODA_CONTRACT_REAL=1
- lint ACs 21-24, 26: no zod value imports in renderer; allowed @koda/contracts value imports list; @orpc/client only under services/transport/**
- zod-free procedure meta/topics table in contracts (renderer keeps copy in services/procedures.ts)
- app shell (R2): mount banner useReconnectingBanner, setCommandFeedback->toast, importLegacySettings + migrateSidebarV1 at start, DataLayerProvider
- e2e/fixtures.ts: wrap test with withDataLayerOptions
- DEV-ATTACH HANDSHAKE MISMATCH: R1 assumed first WS message {"type":"auth","token"} path /rpc Origin http://localhost:5173; P1 says token is first text frame (L01 §5.13). Align ws-client.ts devAttachAuthMessage + test/contract/transport.ts to L01.
- real leg behaviour cases need seeding (fresh Core has no agents)
- strings: common.offline_action_failed, changed_elsewhere, local_only, core_reconnecting, coming_soon, core_last_seen

## R2 (branch worktree-agent-a8360afbba31e78b6, on R1 2d305e2) — merge after gate agent

- done rows #21,#32,#2,#20,#24 + profile/user menu + onboarding; ratchet 95->89; e2e 143
- NOT done: agents stores #8,#7,#4,#10; legacy adapters agents.list/get, agents.templates, chat.conversations; session.user still used by providers/tasks/code/home; sidebar.sections seeds layout; app.chooseFolder not in mock (GeneralSection cycles fixed paths)
- needs: KodaBridge.quit() in preload/main through quit gate (macOS Quit Koda)
- web mock: landing DM after onboarding unknown to unmigrated chat screen
- fixed R1 bug: **KODA_TARGET** read before typeof guard (web build never loaded mock Core)
- edited R1 files: data/data-layer.ts, hooks.tsx, transport/index.ts, legacy/fixture-ids.ts, mock-core handlers, m1-shapes.contract.ts -> expect conflicts with gate agent
- behaviour changes: default theme 'system'; "Sign out" -> "Quit Koda"

## Spine fixes (branch worktree-agent-ac76d44bb37379c3d, 19 commits on e238b3c) — to merge

- partly: #3 backup still on Core thread (needs db: backup as own step or onStep in MigrateOptions); #18 Restore backup button
- strings: shell.coreFailed.openLogs "Open logs"/"Abrir registros"; shell.coreFailed.detailNoRetry
- mock-core handlers/system.ts coreEpoch 0 -> 1

## Domain fixes (branch worktree-agent-ade547568e55c6d42, 15 commits on e238b3c) — to merge

- contracts comment rpc/agents.ts:214 restoreTemplate lists template.limit_reached
- renderer: agents.validate test with same literal table (finding 15)

## Secrets/storage fixes (branch worktree-agent-a5a068aab4243faa1, 16 commits on e238b3c) — to merge

- contract: storage.busy error code (now non-retryable db.busy); add to L02 §11
- strings: storage.import.{trust_cleared,media_removed,job_removed,table_emptied,file_skipped}, storage.wipe.interrupted
- residual: #7 restore in gap between wipe stopping storage and guard; #9 revocations steps 2-4 not retried after interrupted wipe
