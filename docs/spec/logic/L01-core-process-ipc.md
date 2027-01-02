# L01 — Core process, lifecycle, IPC and change feed

Milestone: M0 (skeleton, transport, contract mechanics) and M1 (supervision, change feed, quit gate).
Depends on: L00. Referenced by every other document.

## 1. Purpose and scope

This document specifies the **Koda Core** as a process: how it starts, migrates, recovers and stops;
how the Electron main process supervises it; how clients (renderer windows, the remote PWA, another
Core) talk to it; how streams, the change feed, principals and contract versions work; and how the
same Core runs headless as `koda-core`.

It covers:

- the three processes and the channels between them (main ↔ Core control channel, client ports);
- boot, migration hand-off, recovery hand-off and graceful shutdown;
- supervision: restart with backoff, crash-loop safe mode, port handover and resubscription;
- single instance and the data-directory lock;
- the quit and update gate while runs are active; power-save policy; OS sleep;
- the list of main ⇄ Core bridge calls (R25);
- RPC mechanics: oRPC over `MessagePort` and WebSocket, the fallback envelope, input validation,
  procedure tags, idempotency, cancellation, size limits;
- streams with cursors and backpressure; the global change feed, its topic grammar and resync;
- contract versioning, the hello handshake and the frozen `system.v1.*` subset;
- the headless `koda-core` binary and the dev-attach mode.

It does **not** cover: database schema, migrations, restore and import (L02), the vault and Electron
hardening (L03), session event logs and run recovery (L06), the tool-call lifecycle (L08),
approvals (L09), remote pairing, TLS, device tokens and scopes (L24), remote hosts over SSH (L24b),
renderer-side caching and transport selection (L30), the updater and release tracks (L29),
performance diagnostics procedures (L27 §3), test-only procedures (L28 §3).

Screens served: none directly. Indirectly every screen; visible surfaces are the quit dialog, the
"Reconnecting…" banner, the safe-mode banner, the "data folder in use" dialog and the
"Update ready" / "New version available" toasts.

## 2. Data model

L01 owns two kernel tables. Full columns are in L02 §2.2; summary here.

| Table              | Purpose                                                   | Key columns                                       |
| ------------------ | --------------------------------------------------------- | ------------------------------------------------- |
| `change_feed`      | global monotonic change log for client cache invalidation | `change_seq` PK, `topic`, `entity_id`, `op`, `at` |
| `idempotency_keys` | results of commands already applied, by key               | `key`, `principal`, `procedure`, `result`         |

Child processes are recorded in L06's `processes` table (L06 §2.6) through the spawn wrapper of
§5.11. `kernel_meta` (L02 §2.2) holds the keys L01 reads and writes: `boot.lastShutdown`
(`clean | running`), `boot.count`, `boot.lastCrashAt`, `boot.stable` (§5.2 step 6), `instance.id`
(a bare ULID without prefix, L00 §4.1, created on first boot of a data directory), `data.epoch`
(ULID minted by L02 on create, restore and import, L02 §5.8) and `schema.head` (written by L02's
migration runner). The **boot id** of a Core start is the value of `boot.count` after step 6
increments it, as a decimal string; L06 stamps `runs.boot_id` and `processes.boot_id` with it.

Files in the data directory owned by L01 (layout in L02 §5.1):

| File                         | Content                                                                                            | Mode |
| ---------------------------- | -------------------------------------------------------------------------------------------------- | ---- |
| `koda.lock`                  | SQLite file held with an exclusive transaction; the OS lock is the data-dir lock                   | 0600 |
| `koda.lock.json`             | `{ pid, startedAt, kind: 'desktop'\|'headless', coreVersion, listen?: { host, port }, devAttach }` | 0600 |
| `dev-attach.token`           | 256-bit dev-attach token, present only while `--dev-attach` runs (§5.13)                           | 0600 |
| `logs/core-YYYY-MM-DD.jsonl` | structured Core log, redacted (L03 §5.6)                                                           | 0600 |
| `crash/core-<ts>.json`       | last 200 log lines + exit code/signal of a crashed Core, written by main                           | 0600 |

`crash/outbox/` (opt-in crash upload) is L29's (§5.9.2): the Core writes envelopes for its own
uncaught errors there, and main writes the envelopes of native crashes (§5.6, "Crash envelopes").

In-memory only: the subscriber table (client id → port, principal, open streams), stream buffers,
the supervisor state in main.

## 3. Contract

Version 0.7.0 adds 88 procedures to 0.6.0. The [inventory](../../plan/m6-work-breakdown.md#21-contract-inventory)
includes 74 in `code`, 13 in `runtimes` and the local
`providers.subscriptionOptions` query. There are 446 production paths and
three test hooks. The two additions after the initial freeze are
`code.deleteMergedBranch` (local only, R2383) and `code.restartTerminal`
(desktop approval for each remote restart, R2384). See R3305.
Advertise only installed handlers. A 0.6 client requires a matching Core.
The `desktopApprovalOnly` marker on a remote approval requires the local desktop
to answer, even on a device with biometric opt-in. This does not create an OS
confirmation for a direct local call.

Version 0.6.0 adds 55 procedures (35 in `mcp`, 20 in `integrations`). Of 361 paths, three are
test hooks. Until the owning service is attached a path fails with `rpc.not_found` and is absent
from capabilities. A 0.5 client must renegotiate with a matching Core. See R575–R576.

M4 freezes version 0.5.0. The 90 additions in the [M4 inventory](../../plan/m4-work-breakdown.md#21-rpc-inventory)
share a Zod-free metadata table with the renderer. Its query dependencies, scope and sensitivity
are part of the contract. Only installed handlers contribute to the greeting. A registered path
with no service still returns `rpc.not_found` and has no capability. An absent namespace in a
test composition has the same behavior. Production excludes the three test hooks.

### 3.1 Channels

| Channel        | Ends                                          | Transport                              | Carries                    | Principal                                         |
| -------------- | --------------------------------------------- | -------------------------------------- | -------------------------- | ------------------------------------------------- |
| Control        | main ↔ Core                                   | `utilityProcess` `parentPort` messages | HostBridge protocol (§3.6) | not a client; not reachable from any client       |
| Desktop client | renderer window ↔ Core                        | `MessageChannelMain` port pair         | Koda RPC contract          | `local-desktop` (assigned by Core)                |
| Remote client  | PWA / browser ↔ Core                          | WebSocket (TLS, L24)                   | Koda RPC contract          | `device:<dev_id>` from token                      |
| Host link      | Core ↔ Core                                   | WebSocket over SSH channel (L24b)      | Koda RPC contract          | `host:<hst_id>` from the link token (L24b)        |
| Dev attach     | `dev:web` browser ↔ headless Core on loopback | WebSocket                              | Koda RPC contract          | `local-desktop`, only with `--dev-attach` (§5.13) |

On the host link both Cores call each other over the one WebSocket; each envelope carries a
direction flag so requests and responses of the two directions cannot be confused (L24b §5.14).

`coreEpoch` is an integer main increments on every Core start and passes to the Core in argv
(`--core-epoch <n>`); the Core reports the same value in `ready` and `system.hello`. The renderer
uses it to know a new port replaces the old one (§5.4). Headless Cores start at epoch 1.

Port handover (desktop):

1. Main creates `const { port1, port2 } = new MessageChannelMain()` per window, per Core start.
2. Main sends `attachClient { clientId, windowId, principal: 'local-desktop' }` to the Core with
   `port1` transferred; `clientId` is a bare UUID main mints with `randomUUID()` (L00 §4.1). The Core binds an oRPC handler to it (`RPCHandler.upgrade(port)`).
3. Main sends `port2` to the window with `webContents.postMessage('koda:core-port', { clientId,
coreEpoch }, [port2])`.
4. The preload receives it and forwards it to the page with `window.postMessage({ type:
'koda:core-port', clientId, coreEpoch }, location.origin, [port])` (contextBridge cannot transfer
   ports). The page accepts it only if `event.source === window` and `event.origin`
   is the expected origin for the build: `app://koda` when packaged, the dev-server origin when
   unpackaged (L03 §5.8, L30 §5.1).
5. A page that loads or reloads after the handover asks for a port with `window.koda.requestPort()`
   (IPC `koda:core-port-request`); main runs steps 1–3 for that window. A request that arrives while
   the supervisor is not `running` or `safe-running` (§4.1) is queued per window (the latest one
   wins) and answered with steps 1–3 when `ready` arrives; it is never refused and never answered
   with a port to a Core that is not ready (core6#14).

### 3.2 Procedure shapes and tags

Every procedure in `src/contracts/rpc` is declared with Zod input/output schemas and this metadata:

| Field                   | Values                                                 | Default                                       | Meaning                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                  | `query \| command \| stream`                           | — (required)                                  | L00 §4.3                                                                                                                                                            |
| `access`                | `local-only \| remote-allowed \| remote-with-approval` | — (required)                                  | principal rule (§5.9); the base tag, checked before parsing                                                                                                         |
| `accessFor`             | `(input, stored, principal) => AccessTag`              | absent                                        | input- or state-dependent tightening (§5.9; core3#10); may only return a tag at least as strict as `access`                                                         |
| `scope`                 | a device scope name (L24 §5.6)                         | required when `access` is not `local-only`    | the device scope that must cover the call (§5.9)                                                                                                                    |
| `scopeFor`              | `(input, principal) => DeviceScope`                    | absent                                        | per-input device scope (L24 §5.6), replacing `scope` for this input; returns `scope` or `manage`; not consulted for `local-desktop`, `host:` or `agent:` principals |
| `topics`                | `(input) => string[]`                                  | `[]`                                          | change-feed topics a query depends on, in the §5.8 grammar (L30 uses it)                                                                                            |
| `idempotent`            | boolean                                                | `true` for queries, `false` for commands      | command may be retried without a key                                                                                                                                |
| `sensitive`             | boolean                                                | `false`                                       | input/output never logged, never in `detail`, never in traces, and never persisted outside the vault: no `idempotency_keys` row, no input hash (§5.10; storage6#1)  |
| `heavy`                 | boolean                                                | `false`                                       | query runs on a read-only worker connection (L02 §5.3)                                                                                                              |
| `allowedWhileDraining`  | boolean                                                | `false`                                       | command still accepted in Core state `draining` (§4.2)                                                                                                              |
| `allowedAtCriticalDisk` | boolean                                                | `false`                                       | command still runs when the disk state is `critical` and the database is read-only: it stops or narrows something, or frees space (the L02 §5.12 exempt set)        |
| `nativeConfirm`         | boolean                                                | `false`                                       | the handler asks main for a native confirmation (`os.confirm`, §3.6) and proceeds only on Yes; such a command has `timeoutMs` 600 000 (the user-wait timeout)       |
| `maxInputBytes`         | integer                                                | 1 MiB                                         | rejected above with `rpc.payload_too_large`                                                                                                                         |
| `timeoutMs`             | integer                                                | queries 30 000, commands 60 000, streams none | server-side deadline; 600 000 (`USER_WAIT_TIMEOUT_MS`) for a procedure that waits for the user in a native dialog or confirm                                        |
| `since`                 | `"<major>.<minor>"`                                    | contract version of introduction              | capability check (§5.9)                                                                                                                                             |
| `frozen`                | `'system.v1'` or absent                                | absent                                        | member of the frozen subset exempt from the contract-version check (§5.9)                                                                                           |
| `principals`            | `['pairing']` or absent                                | absent                                        | the only procedures a `pairing` principal may call (§5.9; L24's `remote.pairing.*`)                                                                                 |

A contract test fails the build if any procedure lacks `kind` or `access`, if a non-`local-only`
procedure lacks `scope`, or if any `topics` output fails to parse with the §5.8 grammar.

`accessFor` is for procedures whose access depends on what the call does: "remote-allowed, except
local-only when the input widens a permission" (L09 §3.2's widening paragraph), or
"remote-with-approval when `files = 'restore'`" (L06 `sessions.rewind`). It is a pure function
declared in the contract metadata; `stored` is the row the owning module supplies through a
`loadForAccess(input)` port (for example the conversation's current `permission_mode`), so the
comparison lives in one place and no handler re-implements it. Strictness order: `local-only` >
`remote-with-approval` > `remote-allowed`.

Command responses use one envelope so clients can de-duplicate feed echoes:

```ts
type CommandResult<T> = { value: T; changeSeq: number }; // changeSeq = feed head after commit
```

### 3.3 Procedures owned by L01

| Name                         | Kind    | Input                                                                             | Output                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Access         | Errors                              |
| ---------------------------- | ------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------- |
| `system.hello`               | query   | `{ contractVersion, client: { kind: 'desktop'\|'pwa'\|'host'\|'dev', version } }` | `{ contractVersion, coreVersion, buildId, instanceId, dataEpoch, coreEpoch, changeSeqHead, capabilities: string[], safeMode: boolean, principal }`                                                                                                                                                                                                                                                                                                        | remote-allowed | `contract.incompatible`             |
| `system.boot`                | query   | `{}`                                                                              | `{ hello, settings, onboarding, status, profile, sidebar }`: `hello` as above, `settings` = L26 `settings.all`, `onboarding` = L26 `onboarding.status`, `status` = L22 snapshot, `profile` = L26 `profile.get`, `sidebar` = `{ agents: first page of L10 agents.list, conversations: first page of L06 conversations.list }`; one round trip for first paint (L27); the renderer seeds its cache with each part under the part's own query key (L30 §5.8) | remote-allowed | —                                   |
| `system.health`              | query   | `{}`                                                                              | `{ state: CoreState, uptimeMs, eventLoopLagMs, dbWriterQueue, activeStreams }`                                                                                                                                                                                                                                                                                                                                                                            | remote-allowed | —                                   |
| `system.info`                | query   | `{}`                                                                              | `{ coreVersion, contractVersion, dataDir, schemaHead, platform, node, electron?, safeMode }`                                                                                                                                                                                                                                                                                                                                                              | local-only     | —                                   |
| `system.activity`            | query   | `{}`                                                                              | `Activity` (§5.5)                                                                                                                                                                                                                                                                                                                                                                                                                                         | remote-allowed | —                                   |
| `system.leaveSafeMode`       | command | `{}`                                                                              | `{ ok: true }` (Core drains and exits with code 75; main starts it normally, crash history cleared)                                                                                                                                                                                                                                                                                                                                                       | local-only     | —                                   |
| `system.permissions.list`    | query   | `{}`                                                                              | `{ items: { kind, state }[] }` (L26 §5.14), topic `app`                                                                                                                                                                                                                                                                                                                                                                                                   | local only     | —                                   |
| `system.permissions.request` | command | `{ kind, still? }`                                                                | `{ outcome }` (L26 §5.14)                                                                                                                                                                                                                                                                                                                                                                                                                                 | local only     | `core.no_host`, `core.host_timeout` |
| `system.v1.version`          | query   | `{}`                                                                              | `{ coreVersion, contractVersion, buildId, platform, arch }`                                                                                                                                                                                                                                                                                                                                                                                               | remote-allowed | —                                   |
| `system.v1.listRuns`         | query   | `{ states?: ('running'\|'waiting'\|'queued'\|'held')[] }`                         | `{ items: { runId, sessionId, agentId, state, startedAt }[] }` (≤ 500, from L06's run port)                                                                                                                                                                                                                                                                                                                                                               | remote-allowed | —                                   |
| `system.v1.stopRuns`         | command | `{ runIds?: string[] }` (absent = all)                                            | `{ stopped: number }` (L06 stop, row 24, by the caller; `run.user_stopped` when a person called)                                                                                                                                                                                                                                                                                                                                                          | remote-allowed | —                                   |
| `system.v1.metrics`          | query   | `{}`                                                                              | `{ uptimeMs, rssBytes, cpuPercent, eventLoopLagMs, runningRuns, diskFreeBytes }` (`diskFreeBytes` null when unmeasurable)                                                                                                                                                                                                                                                                                                                                 | remote-allowed | —                                   |
| `feed.changes`               | stream  | `{ after: number, topics?: string[] }`                                            | frames §3.4                                                                                                                                                                                                                                                                                                                                                                                                                                               | remote-allowed | `feed.resync` (as frame)            |
| `streams.cancel`             | command | `{ streamId }`                                                                    | `{ ok: true }`                                                                                                                                                                                                                                                                                                                                                                                                                                            | remote-allowed | —                                   |
| `streams.ack`                | command | `{ streamId, cursor }`                                                            | `{ ok: true }` — the last cursor the client applied on that stream (§5.7 credit); `allowedWhileDraining`, `idempotent: true`, device scope `read`                                                                                                                                                                                                                                                                                                         | remote-allowed | `rpc.not_found`                     |

`buildId` is the build's git commit plus build number (L29); the PWA compares it with its shell
(L24). Diagnostics export is one procedure, `app.exportDiagnostics`, owned by L29 §3 (residual
round 5 item 4); L01 defines no `system.exportDiagnostics`. `system.v1.*` procedures carry `frozen: 'system.v1'` (§5.9); their schemas never change.
Their device scopes are `read` (`version`, `listRuns`, `metrics`) and `chat` (`stopRuns`) per L24
§5.6; a `host:` principal may call all four.

### 3.4 Stream frames

All streams (session events L06, status L22, terminal output L20, `feed.changes`) yield the same
frame union over an oRPC event iterator:

| Frame       | Fields                                   | Meaning                                                                              |
| ----------- | ---------------------------------------- | ------------------------------------------------------------------------------------ |
| `items`     | `{ type: 'items', items: T[], cursor }`  | one coalesced batch; `cursor` is the resume position                                 |
| `snapshot`  | `{ type: 'snapshot', value: S, cursor }` | full state; client replaces what it holds                                            |
| `lagged`    | `{ type: 'lagged', resumeAfter }`        | server dropped the subscriber (§5.7); client re-subscribes with `after: resumeAfter` |
| `resync`    | `{ type: 'resync', head }`               | cursor no longer valid; client refetches, then subscribes with `after: head`         |
| `heartbeat` | `{ type: 'heartbeat', at }`              | every 15 s on idle streams so dead WS links are detected                             |
| `end`       | `{ type: 'end', reason }`                | server closed the stream (`entity-deleted`, `shutdown`, `revoked`, `completed`)      |

`completed` means the watched thing reached its terminal state (L02 `jobs.watch`).

A stream id is chosen by the client: every subscribe input accepts an optional `streamId` (UUID or
ULID, `[A-Za-z0-9_-]{8,64}`), and `streams.ack` / `streams.cancel` name the stream by it. A stream
subscribed without one can be cancelled only by aborting its iterator, and cannot be acknowledged:
the credit rule of §5.7 still bounds it, and the overflow that would pause an acknowledgeable
stream ends it instead (the client re-subscribes).

The item type `T` and the cursor type are defined by the stream's owner; L01 treats both as opaque.
Session streams carry L06's item kinds (`event`, `delta` with `offset`, `live.snapshot`,
`session.switched`) and the cursor `{ sessionId, seq }` (L06 §3.3); `feed.changes` carries
change-feed items with a numeric cursor.

Change-feed item: `{ seq: number, topic: string, entityId: string | null, op: 'upsert' | 'delete' |
'invalidate' }` (stored form, §5.8).

### 3.5 Domain events

| Event                                      | Emitted when                                                                                           | Payload                                               | Audit                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | ---------------------- |
| `core.started`                             | Core reaches `ready`                                                                                   | `{ coreVersion, bootMs, safeMode, previousShutdown }` | no                     |
| `core.recovered_from_crash`                | boot finds `boot.lastShutdown = running`                                                               | `{ lastCrashAt, previousBootStable }`                 | no                     |
| `core.safe_mode_entered`                   | Core starts with `--safe-mode`                                                                         | `{ reason: 'crash-loop' \| 'user' }`                  | yes                    |
| `core.stopping`                            | shutdown begins                                                                                        | `{ reason }`                                          | no                     |
| `client.connected` / `client.disconnected` | a client port or socket attaches / detaches; never for a phone that pairs (`pairing`, L24 §5.7, R4790) | `{ clientId, principal, kind }`                       | remote principals only |
| `power.suspended` / `power.resumed`        | bridge `suspend` / `resume` (§5.6)                                                                     | `{ at }`                                              | no                     |
| `screen.locked` / `screen.unlocked`        | bridge `screen.locked` / `screen.unlocked`                                                             | `{ at }`                                              | no                     |
| `network.changed`                          | bridge `network.changed` (main's `net.isOnline()`)                                                     | `{ online }`                                          | no                     |

`core.started.previousShutdown` is `boot.lastShutdown` before this boot (`clean`, `running`) or
`none` on a new data directory. `client.*.kind` is the channel the client came in on (§3.1):
`desktop`, `remote`, `host-link`, `dev-attach` or `bridge`.

L01 consumes `run.*` state changes (L06) to maintain `Activity` (§5.5). L18 (scheduler), L24b
(host reconnect) and L25 (notification suppression) consume the power, screen and network events.

### 3.6 HostBridge protocol (main ⇄ Core)

Typed in `src/contracts/host-bridge.ts`, validated with Zod at both ends, request/response with
correlation ids, 10 s timeout unless stated. Other documents call this channel the **main bridge**;
this table is the complete list (R25). A call not listed here does not exist.

| Direction   | Message                                                                                                                                                                                                                                                                                                                                                                                                           | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| main → Core | `attachClient { clientId, windowId, principal }` + port                                                                                                                                                                                                                                                                                                                                                           | §3.1; `windowId` is `null` for the bridge-internal client and for the client of `--prepare-removal` (R5291)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| main → Core | `detachClient { clientId }`                                                                                                                                                                                                                                                                                                                                                                                       | window closed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| main → Core | `ping` → `pong { state, eventLoopLagMs }`                                                                                                                                                                                                                                                                                                                                                                         | liveness, every 5 s                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| main → Core | `prepareShutdown { reason: 'quit' \| 'update' \| 'restart' \| 'os-shutdown', deadlineMs }`                                                                                                                                                                                                                                                                                                                        | §5.5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| main → Core | `suspend` / `resume`                                                                                                                                                                                                                                                                                                                                                                                              | OS sleep (§5.6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| main → Core | `screen.locked` / `screen.unlocked`; `network.changed { online }`                                                                                                                                                                                                                                                                                                                                                 | events of §3.5 (L25, L24b)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| main → Core | `presence { windowId, focused, visibleRoute, lastInputAt }`                                                                                                                                                                                                                                                                                                                                                       | presence (L25); same handler as `notifications.setPresence`, R4102                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| main → Core | `notify.clicked { id }`, `shortcut.fired { id }`, `tray.action { action: 'engage-kill-switch' }`                                                                                                                                                                                                                                                                                                                  | user input on OS surfaces (L25, L26, L09)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| main → Core | `computer.stopped { by: 'hotkey' \| 'indicator' \| 'kill-switch' }` → `{ stopped }` (1 s timeout)                                                                                                                                                                                                                                                                                                                 | the user stopped computer use; without an answer main kills the browsers it knows (L23 §5.7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| main → Core | `computerDriver.port { driverEpoch }` + port; `computer.displaysChanged`                                                                                                                                                                                                                                                                                                                                          | the port of the input driver after each start (L23 §5.4); a screen came, left or changed its size (L23 §5.3) (R4494)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| main → Core | `ptyHost.port { ptyEpoch }` + port                                                                                                                                                                                                                                                                                                                                                                                | a port to the `pty-host` utility process after each (re)start (L20 §5.13)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| main → Core | `update.state UpdateState`                                                                                                                                                                                                                                                                                                                                                                                        | pushed on every updater change (L29 §3); the Core serves it as `updates.status`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| main → Core | `os.permissionsChanged`: a permission of the system came or went (L26 §5.14)                                                                                                                                                                                                                                                                                                                                      |
| main → Core | `activity.read {}` → `Activity`                                                                                                                                                                                                                                                                                                                                                                                   | read committed counts on quit or last window close, 2 s deadline (R241)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| main → Core | `blobs.resolve`, `media.fetchImage`, `frames.resolve`, `artifacts.resolveFrame { token, path, offset? }`                                                                                                                                                                                                                                                                                                          | serve `koda-blob:`, `koda-img:`, `koda-frame:`, `koda-artifact:` (L02 §5.6, L03 §5.9, L14)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| main → Core | `paths.grant { clientId, paths: string[] }` → `{ tokens: string[] }`                                                                                                                                                                                                                                                                                                                                              | grant tokens for dropped files (L03 §5.8, L14 §7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| main → Core | `feed.changes` / `settings.all` over a bridge-internal client (principal `system`, not reachable by others; it may call only these two procedures, §5.9)                                                                                                                                                                                                                                                          | main applies settings whose effect is "main" (L26)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Core → main | `boot.progress { phase: 'backup' \| 'migrate' \| 'recovery', step, of }`                                                                                                                                                                                                                                                                                                                                          | sent when a long step begins (`step < of`: the backup, each migration, a restore before the database opens) and once when the last one is over (`step = of`). A step has 30 min in place of the 30 s of the start timer, and main shows "Updating your data…" after 0.7 s (§4.1, §5.2; core6#4, R5668)                                                                                                                                                                                                                                                                                                                                                                                    |
| Core → main | `ready { coreEpoch, bootMs, safeMode }` / `fatal { error }` (serialised `KodaError`)                                                                                                                                                                                                                                                                                                                              | boot result; either closes the "Updating your data…" window                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Core → main | `activity Activity`                                                                                                                                                                                                                                                                                                                                                                                               | on every change, debounced 250 ms (tray, power blocker, quit gate)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Core → main | `vault.unwrap { wrapped }` → `{ key }` · `vault.wrap { key }` → `{ wrapped }` · `vault.backend` → `{ backend, asyncAvailable }`                                                                                                                                                                                                                                                                                   | async `safeStorage` (L03 §5.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Core → main | `vault.anchorRead { instanceId }` → `{ anchor: string \| null }` · `vault.anchorWrite { instanceId, anchor }` → `{ ok }` (2 s timeout) · `vault.anchorDelete { instanceId }` → `{ ok }`                                                                                                                                                                                                                           | the guardrail freshness anchor in a macOS Keychain generic-password item `dev.koda.guardrail-anchor.<instance.id>`, created, written and deleted only by main (`koda-keychain` addon, L29), always named by the `instanceId` the Core sends (R122); other platforms answer `unsupported` and the Core keeps the anchor in `kernel_meta` (L03 §5.14; R74). `anchorWrite` is never awaited inside a `db.write` transaction: L03's `vault.prepareCovered` calls it before the transaction opens (L03 §3.1, L02 §5.3; storage6#3). `anchorDelete` removes the item of the old `instance.id` at "delete everything" (L02 §5.11 step 7; storage6#21)                                            |
| Core → main | `legacy.readUiSettings` → `{ preferences?: string, settings?: string, origin } \| null`                                                                                                                                                                                                                                                                                                                           | once at the first boot of a logic build: the UI-phase `koda.preferences` / `koda.settings` values read (read-only) from the previous origins' `Local Storage` leveldb under `userData` (L30 §5.10.1; core4#14)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Core → main | `os.pickFolder`, `os.pickFiles`, `os.pickSave` → chosen paths; `os.openExternal { url, source: 'server' \| 'link' }`, `os.showItemInFolder`, `os.openPath`, `os.trashItem`                                                                                                                                                                                                                                        | OS services; dialogs have no timeout; the Core mints grant tokens for picked files (L14). `os.openExternal`: main parses the URL (WHATWG) and opens it only when `isOpenableExternalUrl(url, source)` passes (L03 §5.12 owns the allow-list: for `server` `https:`, `http:` only on a loopback host; `link` adds `http:` to any host and `mailto:`), else answers `net.blocked_scheme` and opens nothing; the Core checks the same function first (integrations6#6). `os.openPath`: the Core calls it only for a file that passed the caller's executable test (L14 §5.10 owns the test; L20 §3.2 applies it); any other file is revealed with `os.showItemInFolder` (agents6#3, edge6#3) |
| Core → main | `os.confirm { titleKey, detailKey, params }` → `{ confirmed }`                                                                                                                                                                                                                                                                                                                                                    | native confirmation for reveal, reset, export, import, delete (L03 §3); no timeout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Core → main | `os.clipboardWriteSecret { value, clearAfterMs }`                                                                                                                                                                                                                                                                                                                                                                 | L03 §5.3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Core → main | `os.clipboardMatch { shape }` → `{ text \| null }`: the text of the clipboard, only if all of it matches (L16 §5.1.1)                                                                                                                                                                                                                                                                                             |
| Core → main | `os.appMetrics` → `{ processes: ProcessMetric[], online: boolean }`; `os.idleTime` → `{ seconds }`                                                                                                                                                                                                                                                                                                                | status bar memory/CPU and online state (L22); user idle time (L25)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Core → main | `os.microphone { action: 'read' \| 'ask' \| 'settings' }` → `{ state, openedSettings }` (no timeout: the question of the system waits for a person)                                                                                                                                                                                                                                                               | dictation and the page of the permissions (L14 §5.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Core → main | `os.permissions.read` → `{ items: { kind, state }[] }`; `os.permissions.request { kind, stale?, still? }` → `{ outcome }`, as soon as the person sees something (10 s each; L26 §5.14)                                                                                                                                                                                                                            |
| Core → main | `os.setBadge { count }`, `notify.show { id, titleKey, titleParams?, bodyKey?, bodyParams?, bodyText?, href, silent }` (L25 §5.9), `notify.withdraw { id }`                                                                                                                                                                                                                                                        | badge and OS notifications (L25)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Core → main | `os.setLoginItem { openAtLogin }` → `{ ok, method }`, `os.getLoginItem` → `{ openAtLogin: boolean \| null }` (boot), `os.setThemeSource { source }`, `os.globalShortcut.register/unregister { accelerator, id }`                                                                                                                                                                                                  | settings effects (L26); login-item fallback per release track (L29); global shortcuts of the L26 catalogue (`kill-switch`, `stop-computer-use`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Core → main | `loginItem.remove` → `{ ok, method }`                                                                                                                                                                                                                                                                                                                                                                             | removes the login item by every method L29 may have used (login item API, autostart entry, launch agent), whatever `launchAtLogin` holds; used by L29 `app.prepareRemoval` (§5.11 there)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Core → main | `power.scheduleWake { at }` → `{ ok, method, reason? }` · `power.cancelWake` → `{ ok }` · `power.cancelAllWakes` → `{ ok, removed }`                                                                                                                                                                                                                                                                              | OS wake timers (§5.6): one Koda wake entry at a time for L18's "Wake to run" (§5.4 there); `cancelAllWakes` removes every entry Koda ever created, used by L29 `app.prepareRemoval`; `reason`: `permission`, `unsupported`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Core → main | `tray.setState { activity, killSwitchEngaged }`                                                                                                                                                                                                                                                                                                                                                                   | tray menu items, including the kill switch (L09)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Core → main | `update.check { installAnyway }` (45 s), `update.download`, `update.install { force }`, `update.openDownloadPage`, `update.recovery`, `update.goBack { version }` (asks the person, no deadline)                                                                                                                                                                                                                  | updater actions behind L29's `updates.*` procedures; main owns `electron-updater`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Core → main | `crash.uploadStatus` → `{ queued, lastSentAt?, lastError? }`                                                                                                                                                                                                                                                                                                                                                      | the reports that wait in `crash/outbox/`, for L29's `app.crashUploadStatus`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Core → main | `computer.displays` → `{ displays }`; `computer.capture { displayId, size }` → `{ bitmap, widthPx, heightPx }` (raw BGRA, 1 s timeout); `computer.startDriver` → `{ driverEpoch }`; `computer.indicator.show/update/hide`; `computer.browserProcess { pid, pgid, running }`; `computer.permissions` → `{ screen, accessibility }`; `computer.requestPermission { kind }` → `{ openedSettings, relaunchRequired }` | computer use (L23, R4494)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Core → main | `computer.approvalPanel.show { sessionId, displayId, approvalIds }` / `.update { approvalIds }` / `.hide { sessionId }`                                                                                                                                                                                                                                                                                           | R54, L23 §5.7: main shows the pending approvals of a live desktop session in a non-activating, always-on-top panel window; empty list hides it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Core → main | `computer.selfTest { kind: 'capture' \| 'input' }` → `{ ok, reason? }` (`reason`: `blank_frame` \| `input_dropped` \| `driver_unavailable`)                                                                                                                                                                                                                                                                       | L23 §5.4: main captures one frame and checks it is not uniformly blank, or posts a zero-distance pointer move through the driver and reads the cursor back; the Core maps a failure with the OS flag granted to `stale`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Core → main | `computer.wasInjected { at }` → `{ injected }`                                                                                                                                                                                                                                                                                                                                                                    | L23 §5.7 injected-input check: asked before the Core applies an `approvals.answer` that a `local-desktop` client sends for a click during a live desktop session, with the click time `at` the client reports; main asks the driver whether it injected a pointer-button event within 100 ms of `at`; `injected: true` → `approval.injected_input` (L09)                                                                                                                                                                                                                                                                                                                                  |

**Served at M1** (the schemas in `src/contracts/host-bridge.ts`): `attachClient`, `detachClient`,
`ping`/`pong`, `prepareShutdown`, `boot.progress`, `ready`/`fatal`, `activity`, `vault.backend`,
`vault.wrap`, `vault.unwrap`, `legacy.readUiSettings`, `os.pickFolder`, `os.pickFiles`,
`os.pickSave`, `os.openExternal`, `os.showItemInFolder`, `os.confirm`, `os.clipboardWriteSecret`, `os.clipboardMatch`,
`os.environment`, `os.setLoginItem`, `os.getLoginItem`, `os.setThemeSource`, and `loginItem.remove` and `power.cancelAllWakes` (both
needed by L02's storage wipe, L02 §5.11 and AC 32, as well as by L29 `app.prepareRemoval`). The
others came with the milestone that needed them; the last ones are those of L29 (M11).

Client-facing procedures such as L26's `app.chooseFolder` / `app.revealPath`, L22's
`status.openPort` (opens `http://127.0.0.1:<port>` through `os.openExternal`) and L29's `updates.*`
are Core procedures that use these bridge calls; they are not bridge calls themselves. A bridge
call that gets no answer within its timeout, or that main answers with an error of its own (main
threw, or the OS call failed), fails in the Core with `core.host_timeout` (retryable) or the code
main returns; in headless mode it fails with `core.no_host` (core6#14). The Core
binds its own loopback listeners (OAuth redirects on `127.0.0.1:47613`–`47615`, L15/L16; dev attach)
with Node; no bridge call is involved.

The notification for a terminal host carries exactly the type and a positive integer
`ptyEpoch`. The endpoint travels as a transferred port. Reject a stale generation or a
missing port. The notification conveys no command or environment (R2350).

Besides the Core, main forks and supervises two other utility processes with the same backoff
(§4.1): `pty-host` (local PTYs and their `@xterm/headless` parsers, L20 §5.13; R46), connected to
the Core by the port of `ptyHost.port`, and the computer-use input driver (`computer.startDriver`,
L23). Helper executables are thin shims that connect back to the Core; none needs a Node
interpreter (R46, L29 §5.2). In headless mode every Core → main call fails with `core.no_host`.

Main-only duties that need no Core (edge6, round 8):

- **Core exit during desktop computer use.** When the Core exits (crash, kill, missed pongs) while a
  desktop computer session is live (main has shown `computer.indicator.show` and not hidden it),
  main runs steps 1–2 of L23 §5.7's stop path at once — kill the driver, `releaseAll()` from a fresh
  one — before any restart, so no key or button stays held; the session itself is ended by L06
  recovery on the next boot (L23 §6).
- **`--prepare-removal [--wipe-data]`** (L29 §5.11): a main flag used by the Windows uninstaller and
  the `deb` `prerm`. Main opens no window and no tray, starts one Core as a utility process with
  this bridge, so the steps' bridge calls — `power.cancelAllWakes`, `loginItem.remove`,
  `vault.anchorDelete` — work. That Core is in safe mode (§5.3), so that no run, automation or host
  link begins while Koda leaves, and none follows it when it ends (R5372). Main attaches one windowless `local-desktop` client (§3.1), calls
  `app.prepareRemoval { wipeData, forgetHosts: false }` (L29), prints each step's result and exits
  within 60 s (non-zero on failure or timeout). After a wipe that is whole, and when the Core has
  ended, main deletes what the wipe leaves for the next start: the database, the lock, the marker
  and the logs (L02 §5.11, R5373). It never runs alongside a running Koda: the
  single-instance lock (§5.1) makes it exit with a message instead.
- **`userData/update-state.json`** is main's file, outside the database (so restore and import keep
  it): the highest accepted feed `feedSeq` and the `rolledBackFrom` version of L29 §5.5's guided
  recovery, which L29 §4.1 treats as "none found". Written atomically (temp file + rename).

### 3.7 Error codes defined here

| Code                    | Retryable | Meaning                                                                                             |
| ----------------------- | --------- | --------------------------------------------------------------------------------------------------- |
| `core.unavailable`      | yes       | no Core reachable (transport down, restart in progress)                                             |
| `core.starting`         | yes       | Core not `ready` yet                                                                                |
| `core.shutting_down`    | yes       | Core `draining`; command not `allowedWhileDraining`                                                 |
| `core.internal`         | yes       | unexpected error; stack only in the log                                                             |
| `core.no_host`          | no        | bridge call in headless mode                                                                        |
| `core.host_timeout`     | yes       | a main-bridge call got no answer within its timeout, or main failed it (§3.6)                       |
| `core.datadir_locked`   | no        | another Core holds the data dir (`params: { pid, kind }`)                                           |
| `core.invalid_config`   | no        | argv, environment or paths invalid at boot step 1 (exit 2)                                          |
| `rpc.invalid_input`     | no        | input failed its schema (issue paths in `detail`, no values)                                        |
| `rpc.forbidden`         | no        | principal not allowed (`params.reason`: `local_only`, `scope`, `principal`, `approval`, `contract`) |
| `rpc.payload_too_large` | no        | message over `maxInputBytes` or transport limit                                                     |
| `rpc.rate_limited`      | yes       | rate limit hit (`params.retryAfterMs`)                                                              |
| `rpc.timeout`           | yes       | `timeoutMs` passed                                                                                  |
| `rpc.cancelled`         | no        | caller aborted                                                                                      |
| `rpc.not_found`         | no        | the addressed entity does not exist                                                                 |
| `contract.incompatible` | no        | client and Core contract versions differ (§5.9)                                                     |
| `idempotency.conflict`  | no        | key reused with another procedure or input                                                          |
| `devattach.refused`     | no        | dev-attach connection rejected (origin, second connection, token) (§5.13)                           |

`rpc.forbidden` reasons: `local_only` (a `local-only` procedure called by a device or host),
`scope` (the principal lacks the scope), `principal` (the principal kind may not call it at all),
`approval` (a `remote-with-approval` call of a principal for which nobody is asked: a `host:`) and `contract` (`accessFor` returned a tag weaker than `access`; fails closed).

The `params` of any retryable error may carry `retryAfterMs`. On the `KodaError` class the
`{ key, params }` reference is `messageRef` and `message` is a code-like string for logs; on the
wire the reference travels as `message` (L00 §4.4). `db.sqlite_too_old` (L02 §3.1) fails boot
step 4 with exit 70.

## 4. State machines

### 4.1 Supervisor (in main)

States: `idle`, `starting`, `running`, `backoff`, `safe-starting`, `safe-running`, `failed`,
`stopping`, `stopped`, `blocked` (data dir held by another Core).

| State                                                                                                 | Event                                                                                                      | Next                                                                                                                              | Trigger             |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| idle                                                                                                  | app ready                                                                                                  | starting                                                                                                                          | main                |
| starting                                                                                              | `ready` received                                                                                           | running                                                                                                                           | Core                |
| starting                                                                                              | `fatal core.datadir_locked`                                                                                | blocked                                                                                                                           | Core                |
| starting                                                                                              | `fatal db.newer_than_app` / `db.migration_failed` / `db.corrupt`                                           | failed                                                                                                                            | Core                |
| starting                                                                                              | `fatal core.invalid_config` / `db.sqlite_too_old`, or exit code 2 before `ready` (cannot succeed on retry) | failed                                                                                                                            | Core                |
| starting                                                                                              | `boot.progress`                                                                                            | starting (30 min for a step that begins, 30 s after the last one; "Updating your data…" shown on the first one)                   | Core                |
| starting                                                                                              | exit before ready, or the limit passes with neither `ready` nor a `boot.progress`                          | backoff (crash counted)                                                                                                           | OS / timer          |
| running                                                                                               | exit (any code) not requested                                                                              | backoff (crash counted)                                                                                                           | OS                  |
| running                                                                                               | 3 consecutive missed pongs (15 s)                                                                          | backoff (kill `SIGKILL`, crash counted)                                                                                           | timer               |
| running                                                                                               | quit / update / restart requested                                                                          | stopping                                                                                                                          | user / updater      |
| backoff                                                                                               | delay elapsed, crashes in last 120 s < 5                                                                   | starting                                                                                                                          | timer               |
| backoff                                                                                               | delay elapsed, crashes in last 120 s ≥ 5                                                                   | safe-starting                                                                                                                     | timer               |
| safe-starting                                                                                         | `ready`                                                                                                    | safe-running                                                                                                                      | Core                |
| safe-starting                                                                                         | `boot.progress`                                                                                            | safe-starting (the same timers)                                                                                                   | Core                |
| safe-starting                                                                                         | `fatal` of the codes that go to `failed` from `starting`                                                   | failed                                                                                                                            | Core                |
| safe-starting                                                                                         | exit before ready, or the limit passes with neither `ready` nor a `boot.progress`                          | failed after 3 safe-mode crashes in 60 s, else backoff (kill `SIGKILL` on the timer)                                              | OS / timer          |
| safe-running                                                                                          | exit                                                                                                       | failed after 3 safe-mode crashes in 60 s, else safe-starting                                                                      | OS                  |
| safe-running                                                                                          | 3 consecutive missed pongs (15 s)                                                                          | as exit (kill `SIGKILL`, crash counted)                                                                                           | timer               |
| safe-running                                                                                          | `system.leaveSafeMode`                                                                                     | stopping → starting (crash history cleared)                                                                                       | user                |
| blocked                                                                                               | user picks "Quit"                                                                                          | stopped                                                                                                                           | user                |
| blocked                                                                                               | user picks "Retry"                                                                                         | starting                                                                                                                          | user                |
| failed                                                                                                | user picks "Restart"                                                                                       | starting (history cleared)                                                                                                        | user                |
| failed                                                                                                | user picks "Restore backup"                                                                                | stopping → L02 restore → starting                                                                                                 | user                |
| failed                                                                                                | `db.newer_than_app`, user picks the L29 guided recovery                                                    | L29 §5.5 "restore the pre-update backup and reinstall"                                                                            | user                |
| stopping                                                                                              | Core exits or deadline (15 s) passes (`SIGKILL`)                                                           | stopped                                                                                                                           | Core / timer        |
| any other state (`idle`, `starting`, `backoff`, `safe-starting`, `safe-running`, `blocked`, `failed`) | quit / update / OS shutdown                                                                                | `stopping` when a Core process exists (`prepareShutdown`, or `SIGKILL` for one that is not yet `ready` after 3 s), else `stopped` | user / updater / OS |

Backoff delays: 500 ms, 1 s, 2 s, 4 s, 8 s, 16 s, 30 s (cap), reset after 10 min in `running`.
On every Core start main increments `coreEpoch`, passes it in argv, and on `ready` hands new ports
to every open window (§5.4). In `failed`, main shows a native dialog (it cannot rely on the
renderer).

### 4.2 Core lifecycle (inside the Core)

| State       | Event                                                       | Next                    |
| ----------- | ----------------------------------------------------------- | ----------------------- |
| `booting`   | lock acquired, DB open, migrations done, recovery done      | `ready`                 |
| `booting`   | any boot step fails                                         | exits with code (§5.13) |
| `ready`     | `prepareShutdown`                                           | `draining`              |
| `ready`     | `suspend`                                                   | `suspended`             |
| `suspended` | `resume`                                                    | `ready`                 |
| `suspended` | `prepareShutdown`                                           | `draining`              |
| `draining`  | runs checkpointed or deadline − 3 s reached                 | `closing`               |
| `closing`   | children reaped, WAL checkpointed, DB closed, lock released | exit 0                  |

While `draining`, commands other than those tagged `allowedWhileDraining` (approval answers,
`streams.cancel`) fail with `core.shutting_down` (retryable). The vault opens in parallel with
boot and is not a `ready` condition (§5.2 step 7).

### 4.3 Data-dir lock

| State | Event                                                                   | Next                                                                    |
| ----- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| free  | Core opens `koda.lock` and runs `BEGIN EXCLUSIVE` with `busy_timeout=0` | held                                                                    |
| free  | the exclusive lock fails (`SQLITE_BUSY`)                                | contended → read `koda.lock.json` → fail `core.datadir_locked`          |
| held  | process exits or crashes                                                | free (released by the OS)                                               |
| held  | `koda.lock.json` cannot be written                                      | free, and the start fails with that error (R5778)                       |
| held  | the process ends or gives it back, and the note cannot be removed       | free. The note only informs, and the next owner writes it again (R5780) |
| held  | clean shutdown                                                          | free (explicit `ROLLBACK`, close, delete `koda.lock.json`)              |

The OS releases the lock on process death, so there is no stale-lock detection and no pid reuse
race. `koda.lock.json` is informational only. The lock is on `koda.lock`, not on `koda.db`, so the
`koda.db` writer's own `busy_timeout` (L02 §5.2) is unaffected by it.

## 5. Rules and limits

### 5.1 Single instance

- Desktop: `app.requestSingleInstanceLock()` before `app.whenReady()`. A second launch exits at once (R5745); the
  first focuses its last-focused window and handles `second-instance` argv (deep links).
  Main accepts a single standalone `koda://` argument on first and later launches, and listens for
  macOS `open-url` before ready. The last valid early target becomes the initial application
  window's hash. Later links focus that window or reopen it if closed. A supervisor dialog is
  never a link target (L03 §5.8, L06 §5.18, R213).
- Any Core (desktop or headless): data-dir lock (§4.3). A second Core on the same directory exits
  with code 3 and message key `core.datadir_locked { pid, kind }`.
- Desktop Core blocked by a headless Core (`blocked` state): main shows "This data folder is in use
  by koda-core (pid N)" with **Quit**, **Retry** and **Stop koda-core**. Stop asks a native
  confirm, checks that the lock's pid still belongs to a `koda-core` process of this user (start
  time from the lock), sends SIGTERM (Windows: the Core's named shutdown event), which runs the
  drain of §5.5, and retries the lock when it is released (up to 20 s). Using that headless Core's
  data from the browser goes through L24 pairing; attaching this desktop window to it is the
  development path of §5.13, because a production desktop Core and its window share one data dir.
- Data directories are separate by default: desktop production uses `userData` of `Koda`; any
  unpackaged run (`electron-vite dev`) uses `userData` of `Koda Dev`; headless uses its own
  directory (L02 §5.1). A run never defaults to another flavour's directory.
  Select the unpackaged profile before claiming the singleton. Only the isolated test build
  keeps the harness profile for both lock and renderer storage. The initial blank document
  has no answer queue and does not participate in the quit handshake (R262).
- `KODA_DATA_DIR` / `--data-dir` are honoured by headless, by unpackaged desktop runs and by builds
  compiled with `KODA_TEST_HOOKS=1` (L28); a packaged production desktop ignores them.
- Main launch flags: `--hidden` (start in the tray, §5.6) and `--smoke` (the packaged smoke check
  of L29 §5.7: temp data dir, report on stdout, exit). Main starts Crashpad with uploads disabled
  (`uploadToServer: false`, R32, L29). On Windows a process finds the crash handler by the variable
  `CHROME_CRASHPAD_PIPE_NAME`, so main passes it to the Core, the PTY host and the driver of computer
  use, and the Core to nobody (R5779).

### 5.2 Boot sequence (Core)

For the desktop and headless servers, finish storage boot and recover pending uploads
before scheduling runs or accepting clients (R374). Establish output watches outside safe
mode. The synchronous CLI information and vault commands do not open those watchers.
On drain stop scheduling, settle active run and job work, then close content workers
before the database. The crash harness abandons work without marking a clean exit.

| #   | Step                                                                                                                                                                                                                                                                                                                               | Budget (p95, 500 MB DB)                                                     | On failure                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------- |
| 1   | parse argv/env (including `--core-epoch`), resolve paths (L02 §5.1)                                                                                                                                                                                                                                                                | 5 ms                                                                        | exit 2                            |
| 2   | acquire data-dir lock                                                                                                                                                                                                                                                                                                              | 5 ms                                                                        | exit 3                            |
| 3   | open logger, write `koda.lock.json`                                                                                                                                                                                                                                                                                                | 5 ms                                                                        | exit 70                           |
| 4   | open writer connection, read `schema_migrations`, refuse newer DB (L02 §5.4)                                                                                                                                                                                                                                                       | 30 ms                                                                       | exit 4                            |
| 5   | if migrations pending: backup + migrate (L02 §5.4); the Core sends `boot.progress { phase: 'backup' \| 'migrate', step, of }` when each step starts and once after the last one (§3.6; a step holds the Core thread, R5668); main shows "Updating your data…" when they take longer than 0.7 s and closes it on `ready` or `fatal` | not budgeted; bounded by the supervisor only through `boot.progress` (§4.1) | exit 5                            |
| 6   | read the previous `boot.stable` into memory as `previousBootStable`; set `boot.lastShutdown = running`, `boot.stable = false`; increment `boot.count`                                                                                                                                                                              | 2 ms                                                                        | exit 70                           |
| 7   | start opening the vault (L03 §4.1) **in parallel**; `ready` does not wait for it; secret reads await it (≤ 2 s)                                                                                                                                                                                                                    | —                                                                           | vault stays `locked`/`unreadable` |
| 8   | recovery: L06 boot recovery with `{ previousShutdown, previousBootStable }` (reap `processes`, runs per L06 §6.1); jobs in `leased` return to `queued` (L02 §2.2)                                                                                                                                                                  | 100 ms                                                                      | logged, boot continues            |
| 9   | compose modules (`core/api/compose.ts`); reader pool starts lazily after `ready`                                                                                                                                                                                                                                                   | 150 ms                                                                      | exit 70                           |
| 10  | start scheduler, MCP autostart, remote server (skipped in safe mode)                                                                                                                                                                                                                                                               | async after ready                                                           | per module                        |
| 11  | send `ready`; accept client ports                                                                                                                                                                                                                                                                                                  | —                                                                           | —                                 |
| 12  | 60 s after `ready`, set `boot.stable = true`                                                                                                                                                                                                                                                                                       | 1 ms                                                                        | logged                            |

Total budget from spawn to `ready` without migrations: **≤ 400 ms p95** on the L27 reference
machine and database (L27 budget B3). Step 10 never blocks `ready`. The watches of the output
folders begin after `ready`, one agent after the other (R5500). Packages that only some work needs
load with that work (R5501).
If step 6 sees `boot.lastShutdown = running`, the Core emits `core.recovered_from_crash` and queues
`PRAGMA quick_check` on a worker after `ready` (L02 §5.9).
`previousBootStable` is `true` when the previous boot reached step 12 or shut down cleanly. L06 uses
it with `runs.recovery_count` to stop a run that crashes the Core from being resumed forever (L06
§6.1, core#27).

### 5.3 Safe mode

Started with `--safe-mode` by main after a crash loop or by `koda-core serve --safe-mode`.
Disabled: scheduler and automations (the L02 job runner arms no timer: it runs jobs only when a
manual command enqueues one, and recurring maintenance is not scheduled; the Secure Form sweep
timer is not armed either, expired forms being refused when claimed), routine triggers, webhook listener, MCP autostart, integration
sync, remote server, auto-resume of interrupted runs, knowledge ingestion. Also off in M1: the
inbox wake timer (L25 §5.4; lists still filter by time), links to hosts that nobody asked for
(L24b §5.11), the UI-phase settings import (L26 §5.9)
and L10's boot recovery (delete cascades, template purge, missing output folders); search indexing
does run. Enabled: all queries,
manual commands, export, backup restore, diagnostics. `system.hello` returns `safeMode: true`; the
renderer shows a persistent banner (key `shell.safe_mode`) with **Restart normally**, **Export
diagnostics** and, when the crash loop started after an update, the L29 link to the previous
release and its guided backup restore (L29 §5.5).

### 5.4 Core restart and resubscription

On each Core start main hands every open window a new port with the new `coreEpoch`. The renderer:

1. rejects in-flight calls on the old port with `core.unavailable` (retryable);
2. calls `system.hello` on the new port;
3. if `instanceId` or `dataEpoch` differs from the cached value, drops all client state and
   reloads (L30 §5.5); pending commands are discarded, not resent;
4. otherwise re-opens every stream with its last cursor (`feed.changes` with last applied `seq`;
   session streams with their cursor);
5. on `resync`, refetches (L30 §5.5).

Commands that carried an `idempotencyKey` are retried once automatically after hello (step 4 only);
the Core returns the stored result if the first attempt had committed (§5.10). Commands without a
key, and every `sensitive` command (which never carries one, §5.10), surface the error and the
optimistic change rolls back (L30 §5.4); a `sensitive` command is never retried automatically. Target: Core crash → windows
resubscribed in **≤ 3 s** p95 (500 ms backoff + 400 ms boot + hello + refetch).

### 5.5 Quit and update gate

**R241.** The tray broadcast can lag behind a run transition by 250 ms. On Quit and
last-window close, main requests a fresh activity snapshot on the private control channel.
If the reply fails validation or the Core is unavailable, use the latest trusted push.
OS shutdown skips the request to preserve the shared 5 s deadline. This call grants no
renderer capabilities and does not extend the `system` client's RPC access.

Before closing a desktop window, stopping the Core or keeping it in the background,
main asks each affected application window to flush any deferred replies (L06 §5.11.1,
R204, ADR 0018). The usual quit confirmation comes first. Cancelling it leaves Undo
available. A reload with pending replies waits for the same exchange. A fresh reply port
links `koda:answer-flush` to `koda:answer-flushed` for that attempt. Neither signal carries
content. Answers use the authenticated Core port with the same deadlines and authorization.

A refusal keeps the window open with a notice. If a window fails to reply within 1.5 s, a
native warning lets the person cancel (default) or proceed despite possible loss. Windows
answer in parallel. OS shutdown never shows this warning and counts the exchange against
its 5 s deadline. A crashed renderer has already lost its in-memory queue, and one that crashes during
the exchange does not hold the quit (R5675). Where the system tells of that end late, the warning may be
on the screen already. It closes by itself then, but not on macOS, where such a box holds the whole main process.

`Activity` = `{ runningRuns, waitingRuns (approval/input), queuedRuns, heldRuns, activeTerminals,
activeComputerUse: boolean, keepAwake: boolean, remoteListening?: boolean, hostRuns?: number,
automationsEnabled?: boolean }`; `active = runningRuns + activeTerminals > 0 ||
activeComputerUse`. `runningRuns` counts the runs that work here, which a quit ends. A run on a host
goes on without this computer, so it is counted in `hostRuns`, while there is a link to its host, and
no quit asks about it (R5623). `automationsEnabled` says that an automation or a routine is on. The
last three fields are absent when there is nothing to say.

| Trigger                                                    | Condition                                                                                                                                                                                                     | Behaviour                                                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Last window closed                                         | **stay-alive**: `active`, or any enabled automation/routine, or `queuedRuns + heldRuns + waitingRuns > 0`, or the remote server is `listening` (L24), or a host link is `online` with a run (L24b) (core6#15) | app stays alive in the tray (all OSes); first time per install, OS notification `shell.stillRunning.title`/`.detail` (R5624)                      |
| Last window closed                                         | otherwise                                                                                                                                                                                                     | macOS: stays in dock (platform norm); Windows/Linux: quits                                                                                        |
| Cmd+Q, menu/tray Quit, OS logout                           | `active` and setting `confirmClose = true` (default)                                                                                                                                                          | dialog: **Stop agents and quit** · **Keep running in background** (closes windows, tray stays) · **Cancel**                                       |
| same                                                       | `confirmClose = false` or not `active`                                                                                                                                                                        | quits (§4.2 drain)                                                                                                                                |
| OS shutdown/restart (`session-end`, `before-quit` from OS) | any                                                                                                                                                                                                           | no dialog; `prepareShutdown { reason: 'os-shutdown', deadlineMs: 5 000 }`                                                                         |
| Update downloaded (signed track)                           | not `active`                                                                                                                                                                                                  | toast "Update ready · Restart now"; installs on next quit                                                                                         |
| Update downloaded (signed track)                           | `active`                                                                                                                                                                                                      | toast "Update ready — installs when agents finish"; `autoInstallOnAppQuit` disabled until `active` is false                                       |
| "Restart now" clicked                                      | `active`                                                                                                                                                                                                      | same dialog as Cmd+Q, with **Stop agents and update**                                                                                             |
| "Restart Koda" for a permission of macOS (L26 §5.14)       | any                                                                                                                                                                                                           | the same gate as Cmd+Q; then Koda ends as with a quit, installs no update and starts again, or is moved to Applications and started there (R5926) |
| Newer version found (unsigned track, R31)                  | any                                                                                                                                                                                                           | toast "New version available · Download" → `update.openDownloadPage`; nothing installs, no gate                                                   |

The release track and updater modes are L29's (§5.4, §5.5); L01 owns only the gate.

**The tray** (R5622) is there on every system from the moment the app is ready. Its picture is the bot of the
icon of Koda (R5776): with its eyes shut while the kill switch is on, and round and red while an agent
controls this computer (L23 §5.7), whatever else is true. On a Mac the first two are template images.
Main draws them itself. Its menu says how many runs work, here and on hosts, and how many wait for
the person, which opens the inbox. Then: **Open Koda**; **Pause every agent**, which engages the kill
switch (L09 §5.16) after main's own stop of computer use (R4453) and goes away while it is on,
because it lets go only in the app; and **Quit Koda**, through the gate above. While no Core serves
there are only Open and Quit. A click on the picture opens the window on Windows and Linux; on a Mac
it opens the menu. `--prepare-removal` and `--smoke` have no tray.

**Without a window** (R5624). The notification is shown once for each data folder: when the system
showed it, main writes the empty file `background-told` there. A person who chose "Keep running in
background" is not told. While Koda works without a window, the end of a window that is not the
app's, such as "Updating your data…", decides nothing.

Drain on quit: stop accepting new runs and triggers; ask runtimes to interrupt with reason
`shutdown` (L05/L06); wait until runs checkpoint or `deadlineMs − 3 000`; mark remaining runs
`interrupted` (resumable, L06). A tool call aborted by the drain whose executor had started and
that is in L08 §4.1's remote-effect set becomes `unknown`, never `cancelled` (L08 §4.1, L06 §6.2;
core#7); one in the process set ends `cancelled` with `tool.terminated`. Then terminate child process groups (SIGTERM, 3 s, SIGKILL; Windows Job Object
close); `wal_checkpoint(TRUNCATE)` with 2 s budget; set `boot.lastShutdown = clean`; release lock;
wait 100 ms so what the drain queued on the ports (stream `end` frames, the
`system.leaveSafeMode` reply) is posted; exit 0. Default `deadlineMs` 15 000 for quit/update, 5 000 for OS shutdown.

### 5.6 Power, sleep and background

- **The computer stays awake while Koda is open.** The setting `keepAwake` (General → Keep the
  computer awake, default **on**, L26) is part of `Activity.keepAwake`, so main holds
  `powerSaveBlocker.start('prevent-app-suspension')` from the first activity of the Core until Koda
  quits, also with no window. Agents, automations and paired phones go on, and the person need not
  think of it. It keeps the computer from going to sleep or into hibernation _by itself_. Never
  `prevent-display-sleep`: the screen turns off as it always does. It cannot hold what a person or the system
  decides: a closed lid, Sleep or Shut down in a menu, an empty battery, or the limits that Windows
  puts on a laptop with modern standby that runs on its battery.
- With `keepAwake` off the blocker follows the work: `runningRuns > 0 || activeComputerUse || (a host
link is streaming a run) ||` (setting `remote.keepAwake` is on and the remote server is
  `listening`, L24, L26). It stops 30 s after that becomes false (debounce). Runs waiting on
  approval, held or queued do not keep the machine awake then. While the computer sleeps the Core is suspended and
  paired devices see it as unreachable (L24 §6).
- `powerMonitor` `suspend` → `suspend`: the Core pauses scheduler timers, marks provider streams as
  at-risk and emits `power.suspended`; `resume` → `resume`: emits `power.resumed`, the scheduler
  recomputes missed fires (L18), runs whose provider stream died are retried per L06, host links
  reconnect at once (L24b), WebSocket clients get heartbeats within 1 s.
- `lock-screen`/`unlock-screen` are forwarded as `screen.locked`/`screen.unlocked` (L25). Main
  forwards `net.isOnline()` changes as `network.changed`. Electron has no event for them in main, so
  main asks every 5 s while a window is visible, and at once when one shows or the computer wakes
  (R4430).
- Launch at login: main owns the login item from the Core setting `launchAtLogin` (L26) through
  `os.setLoginItem`; the mechanism per OS and release track is in L26 §5.7. Launched hidden
  (`--hidden`, or opened at login by the app service of macOS, which passes no flag), the app starts
  in the tray and opens no window until the person asks for one: with the tray, the dock, a link or a
  second start without that flag, also one that comes while the app gets ready (R5626). `loginItem.remove` clears it for "Remove Koda from this computer"
  (L29 §5.11).
- Wake timers: main arms, replaces and cancels the OS wake entry of L18 §5.4 ("Wake to run")
  through `power.scheduleWake` / `power.cancelWake`; the mechanism per OS (Task Scheduler task
  under `\Koda\`, `pmset schedule wake`, none on Linux) is L18's. A system that has none answers
  `{ ok: false, method: 'none', reason: 'unsupported' }`, a refusal answers `permission`, and main
  never asks for a password (R4270). Main keeps
  at most one entry; a new `scheduleWake` replaces the previous one. `power.cancelAllWakes` removes
  every entry under Koda's name, including ones left by an earlier install (L29 §5.11). In headless
  mode these calls fail with `core.no_host` and L18 records that wake to run is unavailable there.
- Crash envelopes: while `diagnostics.crashUpload.enabled` is on (read by main through the
  bridge-internal `settings.all` client, §3.6), main builds, at the next launch, the envelope of
  each new native crash from the minidump's crashing thread only (module names and offsets,
  symbolicated on the machine) with L29 §5.9.2's allow-list builder, writes it to
  `crash/outbox/`, and leaves the minidump in place; the Core builds the envelopes of its own
  uncaught errors. Main's sender posts the outbox (L29 §5.9.2). With the setting off, main builds
  nothing and the outbox is deleted.

### 5.7 Streams and backpressure

| Limit                                      | Value                                                                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Batch coalescing window                    | session/terminal streams: 16 ms on MessagePort, 50 ms on WebSocket (≈ 60/s local, 20/s remote, L27); `feed.changes` 50 ms; status 250 ms (L22 §3.2) |
| Max items per frame                        | 500                                                                                                                                                 |
| Per-subscriber buffer (unacknowledged)     | 2 000 items or 1 MiB, whichever first, counted as items sent and not yet acknowledged (credit rule below)                                           |
| Acknowledgement cadence (client)           | `streams.ack` at most every 250 ms or every 100 frames applied, whichever first; and on every `heartbeat` while the page is visible (R5680)         |
| WebSocket `bufferedAmount` pause threshold | 4 MiB (an earlier pause on WebSocket only; the credit rule applies on both transports)                                                              |
| Max concurrent streams per client          | 256; the 257th subscription fails `rpc.rate_limited` (`retryAfterMs` 1 000) and opens nothing                                                       |
| Heartbeat on idle stream                   | 15 s; client treats 45 s of silence as dead                                                                                                         |

**Credit rule** (core6#3). A `MessagePort` gives the sender no signal that the receiver is behind
(`postMessage` always succeeds), so the per-subscriber buffer is defined by acknowledgement, the
same on both transports: the client acknowledges the last cursor it applied on each stream with
`streams.ack { streamId, cursor }` (§3.3; in the fallback envelope of §5.10 the message
`{ id, t: 'ack', cursor }`), and the Core counts every item and byte sent after the last
acknowledged cursor. When that count reaches the buffer limit, the overflow policy below applies;
the Core never sends more than the limit unacknowledged. On WebSocket `bufferedAmount` above the
threshold additionally pauses sending earlier. Status streams (latest-value) need no
acknowledgement.

Overflow policy:

1. `feed.changes`: items are coalesced by `(topic, entityId)` keeping the latest `op` (a `delete`
   wins). If the coalesced buffer still exceeds 2 000 entries, the Core sends `resync` and drops it;
   it then sends that stream no items until the client acknowledges a cursor at or past `head`
   (heartbeats continue) or re-subscribes, so a stalled client is not handed another 2 000 items
   per cycle. A `feed.changes` stream subscribed without a `streamId` ends after that `resync`.
2. Session and terminal streams: the Core stops filling the buffer, sends `lagged { resumeAfter }`
   and ends the iterator; the client re-subscribes with `after` and catches up from storage (L06
   snapshot + replay). Token deltas are never buffered per subscriber beyond the coalescing window.
3. Status stream: only the latest snapshot is kept (latest-value semantics).

Cancellation: aborting the client iterator (or `streams.cancel { streamId }`, for a stream
subscribed with the client-chosen `streamId` of §3.4) releases server resources within 100 ms. Closing a port or socket cancels all its streams.

### 5.8 Change feed

- Every command that changes durable state writes, **in the same transaction**, one `change_feed`
  row per affected `(topic, entityId)`; `change_seq` is the SQLite rowid (`INTEGER PRIMARY KEY
AUTOINCREMENT`), so it is monotonic and gap-free in commit order with one writer.
- **Topic grammar.** A topic string has one of three forms; L00 §4.6 is the registry of names.

| Form       | Written as          | Stored as (`topic`, `entity_id`)  | A subscriber filtering on it receives                             |
| ---------- | ------------------- | --------------------------------- | ----------------------------------------------------------------- |
| Collection | `agents`            | (`agents`, id of the changed row) | every row with that `topic`                                       |
| Entity     | `agent:<id>`        | (`agents`, `<id>`)                | rows with that collection and that `entity_id`                    |
| Scoped     | `memory:agent:<id>` | (`memory`, `agent:<id>`)          | rows with that `topic` and that `entity_id` (the scope, verbatim) |

Parsing: no `:` → collection. Otherwise split at the first `:` into `prefix` and `rest`; if `prefix`
is in the entity table below, the topic is an entity topic of that collection; if `prefix` is in the
scoped table, it is a scoped topic; anything else is invalid (contract test over every
`meta.topics` output and every `change_feed` write in the test suite). Scoped rows carry `op:
'invalidate'` unless the owner names the changed entity elsewhere.

| Entity prefix   | Collection      |
| --------------- | --------------- |
| `agent:`        | `agents`        |
| `conversation:` | `conversations` |
| `task:`         | `tasks`         |
| `automation:`   | `automations`   |
| `integration:`  | `integrations`  |
| `repo:`         | `repos`         |
| `worktree:`     | `worktrees`     |
| `host:`         | `hosts`         |
| `terminal:`     | `terminals`     |

| Scoped prefix | Scope values                  | Owner |
| ------------- | ----------------------------- | ----- |
| `memory:`     | `agent:<agt_id>`, `workspace` | L11   |
| `knowledge:`  | `<agt_id>`                    | L13   |
| `artifacts:`  | `<agt_id>`                    | L14   |
| `jobs:`       | `<ses_id>`                    | L08   |

Collections with no entity or scoped form: `workflow`, `taskSources`, `inbox`, `providers`, `mcp`, `skills`,
`templates`, `tools`, `guardrails`, `git-profiles`, `pulls`, `issues`, `pipelines`, `devices`, `remote`, `computer`, `settings`,
`profile`, `usage`, `status`, `app`, `vault`. Their rows may still carry an `entity_id` (the changed row);
subscribers filter them by collection only. `src/contracts/topics.ts` is generated from these
tables and L00 §4.6.

- Retention: rows older than 24 h are deleted by the `feed.prune` job every 10 min, but the newest
  50 000 rows are always kept. `after` older than the oldest kept row → `resync { head }`. `after`
  greater than the current head (the database was restored or imported, core#20) → `resync { head }`.
- High-frequency state (token deltas, terminal bytes, status samples, agent live mood) never goes
  through the feed; it has its own streams.
- A command response carries `changeSeq`; a client ignores feed items with `seq ≤` the largest
  `changeSeq` it already applied for that entity (L30 §5.4).

### 5.9 Principals, authorisation and contract versioning

- The Core assigns the principal from the channel (§3.1); no input field can set or change it.
  Agents act as `agent:<id>` only in-process (tools call module ports, not RPC). `system` is used by
  scheduler, recovery and sync.
- Enforcement is one oRPC middleware that runs before any handler: before input parsing it checks
  the base `access` tag, then the device or host scope (L24 §5.6, L24b), then the rate limit; for a
  procedure with `accessFor` and a principal other than `local-desktop`, it then parses the input,
  loads the owner's stored row and applies the table below to the tag `accessFor` returns. A tag
  less strict than the base tag is a contract bug and fails closed (`rpc.forbidden`).

| `access`               | `local-desktop` | `device:<id>`                                                                                                   | `host:<id>`                          | others          |
| ---------------------- | --------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------- |
| `local-only`           | allow           | `rpc.forbidden` (`reason: local_only`)                                                                          | `rpc.forbidden`                      | `rpc.forbidden` |
| `remote-allowed`       | allow           | allow if the device's scopes include the procedure's `scope` (L24 §5.6), else `rpc.forbidden` (`reason: scope`) | allow if host scope covers it (L24b) | `rpc.forbidden` |
| `remote-with-approval` | allow           | parks the call and creates a `remote_call` approval (L09) with `answerableBy: 'local-desktop'`; runs on "yes"   | `rpc.forbidden` (`approval`)         | `rpc.forbidden` |

Two principals of the "others" column are allowed narrowly, whatever the procedure's tag (core6#13):

- `pairing` (L00 §4.2, L24 §3): allowed only for procedures whose metadata names it
  (`principals: ['pairing']`; L24's `remote.pairing.*` procedures); every other procedure,
  `system.hello` included, is `rpc.forbidden` (`reason: principal`).
- The bridge-internal client of §3.6 (principal `system`): allowed only `feed.changes` and
  `settings.all`; every other procedure is `rpc.forbidden`.

- A `remote-with-approval` call of a device waits in the middleware after its input was parsed
  (R4750). After a yes the middleware asks everything again: that the Core still takes calls, the
  disk, the stored row, the tag, the device and its scopes. The input that runs is the one the person
  saw; when a read of it now gives something else, the call fails with `remote.call_denied`. It then
  runs once, as the device. The wait is in memory, so it ends with the caller, its connection, the
  device, the kill switch and the Core. At most 8 calls of a device wait, the next one gets
  `rpc.rate_limited`. The terminals ask by themselves, because an answer there can hold for more than
  one call (L20 §5.13.2).
- A `host:` principal gets `rpc.forbidden` (`reason: approval`) for such a call. No host calls one.
- `remote_call` approvals are answerable only by `local-desktop` (R30). The single exception is a
  device on which the user enabled "confirm on this device with biometrics" at the desktop: that
  device may answer its own parked call after a WebAuthn assertion with user verification (L24
  owns the ceremony, L09 the approval). No other device answer is accepted, whatever its scopes.
- WebSocket close codes (4401 auth, 4403 policy, 4429 rate) are L24's (§5.4 there); the middleware
  answers per call with `rpc.forbidden` / `rpc.rate_limited`.
- `CONTRACT_VERSION` lives in `src/contracts/version.ts`. Before release (M0–M10) it is
  `0.<minor>.<patch>` and a client requires the same `0.<minor>`; from M11 it is semver and a
  client requires the same major. Reason: no external client exists before release, so exact
  matching costs nothing and avoids pretending to compatibility.
- **Frozen subset.** `system.v1.*` (§3.3) is exempt from the version check: a `host:` client of any
  version may call it after the link handshake, and a desktop can always list and stop runs on a
  host or read its version, even across majors or after a rollback (L24b §5.6). Its schemas never
  change; a successor would be `system.v2.*`, added alongside.
- Within a compatible version the Core only adds procedures, optional input fields and output
  fields. Clients ignore unknown output fields. Inputs are strict objects (unknown keys →
  `rpc.invalid_input`), so a client checks `capabilities` (list of `"<procedure>@<since>"`) before
  sending a newer optional field.
- Mismatch: `system.hello` fails with `contract.incompatible { core, client }`; the desktop shows a
  blocking screen (cannot happen in a packaged build since both ship together); the PWA activates
  its updated shell or shows "Update Koda on this device" (L24, L30 §4.1).

### 5.10 RPC mechanics

- Library: oRPC (`@orpc/server`, `@orpc/client`, `@orpc/contract`) with the MessagePort adapter for
  desktop and the WebSocket adapter for remote/dev. Pinned in M0 by the spike recorded in
  `docs/research/spikes/orpc-utility-process.md` (L29).
- **Fallback** if the spike fails (streams over `utilityProcess` ports, cancellation, or transfer
  of `Uint8Array` without copy): a hand-rolled envelope over the same ports, keeping the contract
  and schemas unchanged:
  `{ id, t: 'call', path, input } · { id, t: 'ok', output } · { id, t: 'err', error } ·
{ id, t: 'next', frame } · { id, t: 'done' } · { id, t: 'cancel' } · { id, t: 'ack', cursor }`
  (the stream credit of §5.7). Only `services/transport/*`
  and `core/api/message-port.ts` change.
- Validation: every input is parsed with its Zod schema in the Core before the handler runs
  (`rpc.invalid_input` with the Zod issue paths in `detail`, values omitted; key names are client
  data, so each path segment is cut at 64 characters and at most 20 paths are listed, and a
  `sensitive` procedure reports only the number of issues). Outputs are validated
  in every build, so a handler cannot return data outside its contract: a field of the wrong type
  fails `core.internal`, a field the schema does not declare is dropped before the reply.
- Size: 16 MiB per message on MessagePort, 4 MiB per WebSocket message (L24); larger payloads go
  through blobs (L02 §5.6), never inline.
- Idempotency: a command input may carry `idempotencyKey` (ULID, ≤ 64 chars). The Core stores
  `(key, principal, procedure, input_hash, result)` in the command's transaction: the writer's
  before-commit hook writes the row in the first write transaction the handler commits, with a
  `pending` result that is replaced by the result when the handler returns. A row left `pending`
  (the process died between the two, or the handler failed after committing) answers a repeat with
  `idempotency.conflict`, so a committed command never runs twice. A call that fails while its
  handler still runs (`rpc.timeout`, or the caller aborted) keeps the key claimed until the handler
  itself settles: a repeat waits for it, then gets the result the handler recorded or, if the
  handler failed after committing, `idempotency.conflict`. A procedure whose
  `idempotencyKey` names a domain run that the handler reconciles itself (`ownsIdempotencyKey`:
  `onboarding.createTeam`, L10 §5.10) does not use the store; a repeat within
  24 h with the same procedure and input hash returns the stored result and `changeSeq`; a repeat
  with a different procedure or input hash fails with `idempotency.conflict`. Keys are valid only
  within one `dataEpoch`: a restore or import mints a new epoch and clients drop pending commands
  (§5.4 step 3). `input_hash` is an HMAC-SHA-256 under a per-boot random key held only in memory
  (L02 §2.2), so no stored hash is a guessing oracle for any input. A row of an earlier boot
  (`created_at` before this boot started) is not pruned at boot: it is matched on
  `(key, principal, procedure)` alone and returns its stored result and `changeSeq`, its
  `input_hash` not compared (the key is a ULID minted per user action, and no `sensitive` input ever
  has a row); a different procedure still fails `idempotency.conflict`. Such rows expire by the
  normal 24 h TTL (L02 §5.7). This is what lets §5.4's resend after a Core restart return the stored
  result.
- **Sensitive procedures are never stored** (storage6#1, core6#16). A procedure tagged `sensitive`
  (§3.2; the canonical list and the rule for marking one are L03 §3) never writes an
  `idempotency_keys` row — no result, no input hash — and a key sent with it is ignored. Safe
  repetition comes from the procedure itself (L03 §3's retry-safety table). A contract test fails
  the build if a `sensitive` procedure's handler path reaches the idempotency store. Only
  commands accept keys. A sensitive stream uses its own subscription id and flow selector and
  a repeated subscription runs the handler again without storing frames or the selector.
- Rate limits per client: 200 calls/s burst 400 for `local-desktop`; remote limits in L24.
  The API uses its own bucket per principal and client. Return the retry interval
  immediately. System RPC bypass does not exempt Core work from L15 §5.9 (R745).
  Exceeded → `rpc.rate_limited` (retryable, `retryAfterMs` in params).
- Errors: handlers throw `KodaError` (L00 §4.4); anything else becomes `core.internal` with the
  stack in the log only.
- Logging: one line per call at `debug` (procedure, principal kind, duration, result code), never
  inputs of `sensitive` procedures; calls over 100 ms at `info`.

### 5.11 Child processes

Every spawn in the Core goes through `kernel/process.spawn({ owner, role, ... })`, which: builds the
environment from the allow-list (L03 §5.5, the only list); never uses a shell (`shell: false`, argv
only); puts the child in its own process group (POSIX `detached: true`) or a Job Object with
`KILL_ON_JOB_CLOSE` (Windows); and inserts the row into L06's `processes` table before returning,
with `owner` (run, session, MCP server, terminal, job) and `role` (`runtime`, `mcp`, `pty`, `git`,
`shell`, `browser`, `embedder`, `lsp`, `helper`) as L15 and L22 need. Reaping of rows left by a
crashed Core is L06's boot recovery (L06 §2.6, run at step 8 of §5.2). Drain (§5.5) terminates
every live group.

The M3 implementation is `core/processes`. L06 §2.6 stores the process role in `processes.owner`
(`tool` for a shell call) and identifies the owning run and step with `run_id` and `step_id`.
POSIX children lead their own groups. On Windows each child starts through `koda-winsup own`, which
puts it into a Job Object before it runs (R5282). The job ends with that process, so `taskkill /T /F`
takes everything along, and with the Core, also after a crash. What a command that is done left behind goes
on until the Core ends. `processes.win_job` names the process that holds the job. It is null when there is
none: for a file that is no `.exe` or `.com`, and in a Core without the program. When the program is
missing or its pin is wrong, the Core works as before: it logs `process.no_job` once at its start, `taskkill`
ends the tree of a child, and a crash of the Core can leave children on Windows.

### 5.12 Multi-window

Up to 8 windows. Each window is a client with its own port, principal `local-desktop` and streams.
All windows receive the same change feed; per-window UI state (tabs, layout) stays in the renderer.
Closing a window detaches its client; the Core keeps running.

### 5.13 Headless `koda-core`

Distributed as a Node 24 ESM package with prebuilt native modules (L29); it does not run from the
Electron binary (the `RunAsNode` fuse is off, L03 §5.8).

| Command                                                                                                               | Purpose                                   |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `koda-core serve [--data-dir D] [--listen 127.0.0.1:7317] [--safe-mode] [--dev-attach [--i-know]] [--log-level info]` | run the Core                              |
| `koda-core vault init \| change-passphrase \| rekey`                                                                  | vault management (L03 §5.1)               |
| `koda-core migrate --dry-run`                                                                                         | list pending migrations                   |
| `koda-core backup [--to FILE]`                                                                                        | online backup (L02 §5.8)                  |
| `koda-core doctor`                                                                                                    | integrity check, lock status, vault state |
| `koda-core version`                                                                                                   | versions and contract version             |

- Data dir default: `$XDG_DATA_HOME/koda-core` (Linux), `~/Library/Application Support/koda-core`
  (macOS), `%LOCALAPPDATA%\koda-core` (Windows); override with `--data-dir` or `KODA_DATA_DIR`.
- Vault: passphrase from `--passphrase-file` (mode must be 0600) or a TTY prompt; never from argv;
  `KODA_VAULT_PASSPHRASE` env is accepted only with `--allow-env-passphrase` (logged as a warning).
  A headless Core never wraps its own data key with a key file (L03 §5.1). The one key file is the
  host vault of a remote-core host the user opted into "Run on its own" (R62, L03 §5.1.1, L24b
  §5.33.3): `~/.koda/n/<ns>/vault.key`, read at start by `koda-core serve` when present, refused
  (`vault.key_file_insecure`, the host vault stays locked) when it is readable by anyone but the
  host user.
- Listening: loopback only unless TLS is configured (L24); every connection needs a token.
- `--dev-attach` (used by `pnpm dev:web` with real data, L30 §5.1):
  - refused (exit 2) unless the bind address is loopback;
  - refused (exit 2) unless the data dir is a development directory (`Koda Dev` or a directory
    containing the marker file `.koda-dev`, which `pnpm dev:core` creates), unless `--i-know` is
    passed (logged as a warning);
  - only headless `serve --dev-attach` accepts `--listen 127.0.0.1:0`. The OS assigns a port
    when the listener binds, so parallel instances never have to probe and release a port first.
    The default remains `127.0.0.1:7317`.
  - once the listener accepts connections, writes a random 256-bit token to `dev-attach.token`
    (0600, temp file then rename). It then records `devAttach: true` and the actual bound address
    in `koda.lock.json`. The descriptor contains no token. Shutdown deletes the token file.
    A client starting its own Core checks the descriptor for that process before using the
    token because both files can survive an abrupt exit (L28 §5.4).
  - the WebSocket upgrade is accepted only when `Origin` equals the configured dev-server origin
    (default `http://localhost:5173`, set with `--dev-origin`) and the token, compared in constant
    time, is presented in the first message (a text frame holding only the token; every later
    message is oRPC; no token within 10 s also refuses); any other upgrade closes with 4403 and
    `devattach.refused` in the log;
  - one dev-attach connection at a time: while one is open, a second upgrade is refused; the token
    is bound to that connection and rotated when it closes.
- Exit codes: 0 clean, 2 usage, 3 data dir locked, 4 DB newer than binary, 5 migration failed,
  6 vault locked or wrong passphrase (`serve` continues with a locked vault only with
  `--allow-locked-vault`), 70 internal error, 75 drained to restart normally, 76 went back to the database of an older version (L29 §5.5; both desktop only:
  `system.leaveSafeMode`). SIGINT/SIGTERM run the drain (§5.5) with 15 s deadline. Until L24 adds
  remote access, `serve` without `--dev-attach` opens no listener.
- No power-save, tray or notifications; `os.*` HostBridge calls fail with `core.no_host` and
  callers degrade (notifications are dropped and logged).
- Test-only procedures (`test.*`) are compiled in only with `KODA_TEST_HOOKS=1` (L28 §3); a
  production build has none (checked by the packaged smoke test, L29).

**Worker entries (R417).** Both the desktop and CLI may execute shared modules in the
`chunks` subdirectory. Media, demux, reconciliation, ingestion, preview, recount and local
inference use explicit main-build entries resolved from the entry directory. Test sources
use the local TypeScript modules or the compiled reader fixture. Paths never come from a caller.

## 6. Failure and recovery

| Failure                           | Detection                    | User sees                                                  | Recovery                                                                |
| --------------------------------- | ---------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| Core crash                        | `exit` event                 | banner "Reconnecting…" after 1 s; dismissed on hello       | §4.1 backoff, §5.4 resubscribe; runs recovered by L06                   |
| Core hang                         | 3 missed pongs               | same                                                       | SIGKILL, counted as crash                                               |
| A run crashes the Core on resume  | `previousBootStable = false` | run stays `interrupted` with an inbox item (L06)           | L06 §6.1 (`runs.recovery_count`); no resume loop                        |
| Crash loop (5 in 120 s)           | supervisor                   | safe-mode banner                                           | §5.3                                                                    |
| Safe mode also crashes 3× in 60 s | supervisor                   | native dialog: Restart · Restore backup · Open logs · Quit | user choice                                                             |
| Data dir locked                   | boot step 2                  | "data folder in use" dialog                                | Quit / Retry                                                            |
| DB newer than app                 | boot step 4                  | native dialog with the version that wrote it               | install newer Koda, or L29's guided "restore the pre-update backup"     |
| Migration failed                  | boot step 5                  | native dialog: Restore backup and quit · Open logs         | L02 §5.4                                                                |
| Long backup or migration          | `boot.progress` (§3.6)       | "Updating your data…" window until `ready`                 | none needed: the supervisor gives each step 30 min (§4.1)               |
| Bridge call unanswered / failed   | §3.6 timeout                 | the caller's own degraded state                            | `core.host_timeout` (retryable) to the caller                           |
| Data set replaced                 | hello `dataEpoch` differs    | window reloads                                             | §5.4 step 3                                                             |
| Renderer reload                   | port closed                  | nothing (reload)                                           | new port, hello, resubscribe                                            |
| Window process ends by itself     | `render-process-gone`        | the page loads again                                       | up to three times in a minute, then a dialog: Open again · Quit (R5675) |
| Port message too large            | adapter                      | toast `rpc.payload_too_large`                              | caller uses blobs                                                       |
| Stream subscriber too slow        | §5.7                         | nothing; brief catch-up                                    | `lagged` / `resync`                                                     |
| Main crash                        | Core sees `parentPort` close | —                                                          | Core drains with 5 s deadline and exits; next launch recovers           |
| OS sleep mid-run                  | `suspend`                    | nothing                                                    | §5.6                                                                    |
| A child of the last Core stays    | boot step 8                  | nothing                                                    | logged with the count; a person ends it as any other program            |
| Dev-attach from another origin    | upgrade check                | nothing (dev only)                                         | connection refused, logged                                              |

A utility process gets no event when `parentPort` closes: the Core treats a main that has sent
nothing (not even a `ping`) for 3 ping intervals after `ready` as gone; the watch is off while
the Core is `suspended` (§5.6) and re-armed by `resume`.

## 7. Security

- No client can reach the control channel; HostBridge messages are accepted only from `parentPort`.
- Principal comes from the channel, never from input (§5.9). Every procedure has an explicit access
  tag and every remote-reachable procedure a scope (build-failing test).
- `remote-with-approval` calls from a device are confirmed at the desktop (or, per device opt-in,
  with WebAuthn user verification on that device); a stolen device token alone cannot pass the gate
  (R30, core#10).
- The renderer accepts the port only from its own window and origin (§3.1 step 4); the page never
  holds Node APIs (L03 §5.8).
- Dev attach: loopback bind only, development data dirs only unless `--i-know`, `Origin` check,
  token outside `koda.lock.json`, one connection at a time, 256-bit token compared in constant time
  (§5.13, core#45). The Vite side is L30 §5.1 rule 2.
- `sensitive` procedures never log inputs or outputs and never write the idempotency store (§5.10);
  `detail` never contains secrets (L03 §5.6).
- Main opens a URL in the OS only when it passes L03 §5.12's external-URL allow-list, whoever
  supplied it (§3.6).
- Crash files and diagnostics are redacted and contain no DB content.
- Shared threats (remote server, TLS, device scopes) are in L24; vault and hardening in L03.

## 8. Performance

| Budget                                    | Target                  | Technique                                                           |
| ----------------------------------------- | ----------------------- | ------------------------------------------------------------------- |
| Spawn → `ready` (no migration)            | ≤ 400 ms p95 (L27 B3)   | lazy module init, vault in parallel, readers pool after ready       |
| Trivial query round trip over MessagePort | ≤ 2 ms p95              | structured clone; small schemas (outputs validated in every build)  |
| Command commit → feed item at subscriber  | ≤ 20 ms p95             | in-transaction feed rows, 50 ms coalescing window upper bound 70 ms |
| Core crash → resubscribed                 | ≤ 3 s p95               | §5.4                                                                |
| Event-loop lag on Core thread             | ≤ 50 ms p99 under load  | short write transactions (L02 §5.3), heavy queries on workers       |
| Idle Core                                 | ≤ 1 % CPU, ≤ 200 MB RSS | no polling; timers only for scheduler and heartbeats                |
| Drain on quit                             | ≤ 15 s hard             | §5.5                                                                |

## 9. UI mapping

| UI                                                              | Change                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main/index.ts`                                             | becomes the supervisor: single-instance lock, `app://` protocol (L03), Core spawn via `utilityProcess.fork(join(import.meta.dirname, 'core.js'), ['--core-epoch', n, ...], { serviceName: 'Koda Core', stdio: 'pipe' })`, port handover, tray, quit/update gate, power blocker, bridge calls of §3.6                                         |
| `src/preload/index.ts`, `api.d.ts`                              | `KodaBridge` (`window.koda`) is `{ platform, requestPort(), quit(), onAnswerFlush(handler) }`. Main accepts `koda:quit-request` only from its own windows and applies §5.5. This includes quits on macOS. The handler only confirms delivery. The preload forwards `koda:core-port` (§3.1), dropped files (L03 §5.8), the window (ADR 0211). |
| Settings → General "Confirm before closing with running agents" | drives §5.5 (setting `confirmClose`, L26)                                                                                                                                                                                                                                                                                                    |
| Settings → General "Launch at login"                            | §5.6                                                                                                                                                                                                                                                                                                                                         |
| Settings → About "Check for updates"                            | real updater states (L29) and the update gate                                                                                                                                                                                                                                                                                                |
| Shell                                                           | new banners: "Reconnecting…" (`shell.reconnecting`), safe mode (`shell.safe_mode`)                                                                                                                                                                                                                                                           |
| Status bar memory popover                                       | per-process list from `os.appMetrics` + Core children (L22)                                                                                                                                                                                                                                                                                  |
| `features/statusbar` agents count                               | from `system.activity` / status stream (L22)                                                                                                                                                                                                                                                                                                 |

View type changes: none.

## 10. Acceptance criteria

Every criterion runs on `linux-ci` unless tagged otherwise (core#42).

1. Launching a second desktop instance focuses the first window and exits within 1 s.
2. Starting a second Core (headless or desktop) on a held data dir exits with code 3 and writes
   nothing to the DB (row counts and file mtime unchanged).
3. Killing the first Core with SIGKILL frees the data-dir lock immediately; a new Core acquires it.
4. Killing the Core during an idle session: the renderer reconnects with the next `coreEpoch`
   (passed in argv and echoed by `ready` and `system.hello`), and the change feed resumes from the
   last `seq` without `resync`, within 3 s.
5. Five Core crashes within 120 s put the supervisor in `safe-starting`; `system.hello` reports
   `safeMode: true`; the scheduler has no armed timers.
6. A Core that misses 3 pongs is killed and restarted (fake clock test).
7. Cmd+Q with a running run and `confirmClose = true` shows the three-button dialog; "Keep running
   in background" closes windows and leaves the run running. On Linux (and `windows-ci`), closing the
   last window with no active run keeps the app in the tray while the remote server is `listening`,
   and while one run is `held` with a reset time; with none of the stay-alive conditions it quits
   (core6#15).
8. With an active run, a downloaded update is not installed on quit until the run ends (signed
   track); on the unsigned track a newer version only produces the "Download" toast.
9. With the default `keepAwake`, `powerSaveBlocker` runs for as long as Koda is open, without a run.
   With it off, it is started when the first run enters `running` and stopped 30 s after the last
   run leaves it; a run in `waiting_approval` does not start it.
10. Every procedure in the contract has `kind` and `access`, and every non-`local-only` one has a
    `scope` (static test over the router).
11. A `device:` principal calling a `local-only` procedure gets `rpc.forbidden` and the handler
    is not invoked; a device without the procedure's scope gets `rpc.forbidden` (`reason: scope`).
    A `pairing` principal may call `remote.pairing.claim` and `remote.pairing.result` and gets
    `rpc.forbidden` on `system.hello`; the bridge-internal `system` client may call `feed.changes`
    and `settings.all` and gets `rpc.forbidden` on any other procedure (core6#13).
12. An input with an unknown key is rejected with `rpc.invalid_input`; the log line contains the
    issue path and no value.
13. A command repeated with the same `idempotencyKey` returns the same result and `changeSeq` and
    writes no second change; the same key with another input fails `idempotency.conflict` and runs
    nothing.
14. A command writes its `change_feed` rows in the same transaction: a forced rollback leaves no
    feed row.
15. A subscriber with `after` older than the retained window receives `resync { head }`; a
    subscriber with `after` greater than the head (after a restore fixture) receives
    `resync { head }`.
16. Credit (core6#3), on the MessagePort adapter and on the WebSocket adapter: a session-stream
    subscriber that stops acknowledging (`streams.ack`) receives `lagged` once 2 000 items (or
    1 MiB) are unacknowledged, the Core sends nothing more on that stream, and after re-subscribing
    the client gets the full sequence without gaps or duplicates; a `feed.changes` subscriber that
    stops acknowledging gets `resync` when its coalesced backlog passes 2 000 entries; one that
    acknowledges every 100 frames never does.
17. `system.hello` with a different contract minor (pre-1.0) fails with `contract.incompatible`;
    `system.v1.version` and `system.v1.listRuns` called by a `host:` client with a different major
    succeed.
18. Every child spawned through `kernel/process.spawn` has a `processes` row with `owner` and
    `role` before the call returns and runs in its own process group (fixture spawning `sleep`,
    checked with `ps -o pgid`); on `windows-ci` the child is in the Job Object.
19. Spawn → `ready` ≤ 400 ms p95 on the L27 reference database in CI (Linux), with the vault
    unwrap delayed 2 s by the fake main bridge.
20. `koda-core serve --dev-attach --listen 0.0.0.0:7317` exits with code 2; `--dev-attach` on a
    data dir without the dev marker exits with code 2 unless `--i-know` is given.
21. The renderer ignores a `koda:core-port` message whose `source` is not its own window.
22. A dev-attach WebSocket upgrade with a foreign `Origin`, or a second upgrade while one is open,
    is refused even with the correct token.
23. Every topic returned by any `meta[path].topics(input)` in the contract and every topic in L00
    §4.6 parses with the §5.8 grammar; `memory:agent:agt_1` is stored as (`memory`, `agent:agt_1`)
    and delivered to a subscriber of `memory:agent:agt_1` and of `memory`, not of `memory:workspace`.
24. A Core killed 10 s after `ready` leaves `boot.stable = false`, and the next boot passes
    `previousBootStable: false` to L06 recovery; a Core that ran 61 s (fake clock) passes `true`.
25. A device calling a `remote-with-approval` procedure creates a `remote_call` approval with
    `answerableBy: 'local-desktop'`; the handler does not run until `local-desktop` answers yes.
26. `accessFor` (core3#10): a contract test enumerates every procedure named in L09 §3.2's widening
    paragraph plus `sessions.rewind`, and calls each as a device with a widening and a narrowing
    input against a fake stored row: widening is refused with `rpc.forbidden` (or parked as a
    `remote_call` approval for `sessions.rewind { files: 'restore' }`) and the handler never runs;
    narrowing runs. The list is extended automatically by every procedure whose metadata declares
    `accessFor` (L18's `automations.create`/`update` with `precheck` and `setEnabled` on an
    import-paused row (local-only; automations6#8), L17's `tasks.resolveConflict { keep: 'koda' }`
    on a field with a hold (remote-with-approval; tasks6#3), L04's `providers.setDefault` for the
    `fast` and `title` roles (local-only) and L10's `agents.update` crossing a model or credential
    boundary (remote-with-approval; agents6#4, #8) included). A procedure whose `accessFor` returns a
    tag less strict than `access` fails the contract test.
27. Approval panel (R54): with a fake desktop computer session live, a new approval for its run
    sends `computer.approvalPanel.show` with that approval id; answering it through the panel's
    client (principal `local-desktop`) sends `.update` with an empty list and `.hide`; no
    `os.*` call that activates or focuses a Koda window is made.
28. Wake timers and removal (fake main bridge): two `power.scheduleWake` calls leave one armed
    entry with the second time; `power.cancelAllWakes` reports every entry under Koda's name
    removed; `loginItem.remove` succeeds when `launchAtLogin` is already off; in headless mode all
    three fail with `core.no_host`.
29. Native crash envelope: with `diagnostics.crashUpload.enabled` on and a fixture minidump whose
    memory holds a canary string, the next launch writes one envelope to `crash/outbox/` holding
    only the crashing thread's module names and offsets; the canary is absent from it and the
    minidump is not in the outbox. With the setting off, nothing is written.
30. Boot progress (core6#4, R5668; fake Core with a fake supervisor clock): a Core that sends
    `boot.progress` every 10 s for 90 s and then `ready` is not killed, main shows the "Updating
    your data…" window 0.7 s after the first message and closes it on `ready`; a Core that goes
    silent for 30 s before its first step or after its last one, or for 30 min within one, is killed
    and counted as a crash; the same holds in `safe-starting`.
31. Supervisor gaps (core6#14; fake Core): a `safe-running` Core that misses 3 pongs is killed and
    counted; `fatal core.invalid_config` and `fatal db.sqlite_too_old` go straight to `failed` with
    no retry; quit requested in `backoff` reaches `stopped` with no Core start; a bridge call the fake
    main never answers fails with `core.host_timeout` after 10 s; the 257th stream of one client
    fails `rpc.rate_limited`; `requestPort()` sent while the supervisor is `backoff` is answered with
    a port once `ready` arrives, and never before.
32. Sensitive procedures are never stored (storage6#1): `secrets.reveal`, `vault.setup`,
    `vault.unlock`, `vault.setRecoveryPassphrase` and `secrets.submitRequested`, each called with an
    `idempotencyKey`, leave no `idempotency_keys` row; a scan of every table of `koda.db`, and of a
    backup taken afterwards, finds neither the fixture values nor the SHA-256 of their canonical
    inputs; a repeated `vault.unlock` with the same key runs again (idempotent by itself) and the
    renderer's `runCommand` sent no key for any of them (L30).
33. Bridge guards (integrations6#6, agents6#3): `os.openExternal` with `file:///tmp/x`, `smb://h/s`
    or `javascript:x` (either `source`), or `http://example.com` with `source: 'server'`, is refused
    by main with `net.blocked_scheme` and nothing is opened (spy on `shell.openExternal`);
    `https://example.com` and `http://127.0.0.1:5173` open for both sources, and
    `http://example.com` and `mailto:a@b.c` open for `source: 'link'`.
    The Core never sends `os.openPath` for a file that fails L14 §5.10's executable test (spy).
34. Guarantees with no criterion so far (core6#18): a drain that aborts a started fake `send` call
    leaves it `unknown` (§5.5); closing `parentPort` makes the Core drain with a 5 s deadline and exit
    (§6); `suspend` pauses the scheduler's timers and `resume` recomputes missed fires (fake clock,
    §5.6); 401 calls in one burst from `local-desktop` get `rpc.rate_limited` with `retryAfterMs`, and
    a 17 MiB message `rpc.payload_too_large` (§5.10); a field a handler returns outside its
    output schema is dropped (the client receives no such field) and a declared field of the wrong
    type fails `core.internal` (§5.10); two upserts and
    a delete of one `(topic, entityId)` within one coalescing window reach a `feed.changes` subscriber
    as one `delete` (§5.7); a stream with no items receives a `heartbeat` every 15 s and a client that
    hears nothing for 45 s treats it as dead and re-subscribes (§5.7); "Stop koda-core" sends no
    signal when the lock's pid now belongs to a process with another start time (§5.1).
35. Main-only duties (§3.6; fake driver, fake Core): a Core killed while a fake desktop session's
    indicator is shown makes main kill the driver and start a fresh one that runs `releaseAll()`
    before the Core restarts; `computer.wasInjected { at }` answers `injected: true` for a click
    within 100 ms of a driver-injected button event and `false` 150 ms later; `Koda
--prepare-removal` against a temp data dir opens no window, runs `app.prepareRemoval` and exits
    0 within 60 s; `userData/update-state.json` with `rolledBackFrom` is unchanged after an L02
    restore of the database.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Requests other documents made of this one (L10 and L13 `accessFor`, L18 wake timers, L23 approval
panel and self-test, L24b direction flag, L29 `power.cancelAllWakes`, `loginItem.remove` and
native crash envelopes; L03 anchor and L30 legacy import bridge calls) are applied in §3.1, §3.2,
§3.6, §5.6 and §5.9.

### Contracts (coordinator, at the owning milestone)

- `accessFor` and the `loadForAccess` port in the contract metadata (§3.2), M1.
- HostBridge messages in `src/contracts/host-bridge.ts` (§3.6): `computer.approvalPanel.*` and
  `computer.selfTest` (M9); `loginItem.remove` and `power.cancelAllWakes` (M1, for L02's storage
  wipe); `power.scheduleWake`, `power.cancelWake` (M7).
- Round 6: `vault.anchorRead` / `vault.anchorWrite` (L03 §5.14, M3 with the row MAC — one
  milestone for the row MAC in L00 §7, L01 and L03 §11, storage6#23; macOS needs L29's
  `koda-keychain` addon) and `legacy.readUiSettings` (L30 §5.10.1, M1); removal of
  `system.exportDiagnostics` from the procedure list (L29's `app.exportDiagnostics` is the only
  one; residual round 5 item 4).
- Round 8 (review 06), M1: HostBridge `boot.progress` (core6#4) and the supervisor rows of §4.1;
  `streams.ack` and the fallback envelope's `ack` message (core6#3); metadata field `principals`
  (core6#13); error code `core.host_timeout` (core6#14); `sensitive` procedures excluded from the
  idempotency store and the HMAC `input_hash` (storage6#1, core6#16; L02 §2.2 notes both). M3:
  `vault.anchorDelete` (storage6#21). The `os.openExternal` allow-list check in main
  (integrations6#6; L03 §5.12 owns the list) with the `source` argument, M1. HostBridge
  `computer.wasInjected` (L23 §5.7, M9); main flag `--prepare-removal [--wipe-data]` and
  `userData/update-state.json` `rolledBackFrom` (L29 §5.5, §5.11, M11).

- "Restore backup" in main's `failed` dialog (§4.1, §6), M1: the dialog offers Restart, Restore
  backup, Open logs and Quit. Restart is left out for a `fatal` code that cannot succeed on a retry
  (`db.newer_than_app`, `db.migration_failed`, `db.corrupt`, `core.invalid_config`,
  `db.sqlite_too_old`); Restore backup is left out where a backup cannot help
  (`db.newer_than_app`, `core.invalid_config`, `db.sqlite_too_old`). After the same confirmation
  as `storage.restore`, main writes `koda.restore-request.json` (`@koda/contracts/restore-request`)
  and starts the Core again; at boot, before the database opens, the Core keeps the current
  database files as `backups/manual/pre-restore-<ts>.db`, stages the newest backup whose head it
  knows (undo copies aside), seals it as a restore and commits it through L02's replace marker
  (L02 §4.4), then deletes the request. M1 restores "the latest" only; choosing a backup needs the
  renderer, which is not running in this state.
- Boot step 5 runs on the Core thread (§5.2, L02 §5.4), so no message can leave inside of a step. The
  supervisor used to kill a Core whose backup or migration took more than 30 s, and the next start did the
  same again. It gives a step 30 min now, and also the copies of a restore or of "Go back" (R5668).
