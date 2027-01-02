# L30 — Renderer data layer: transports, cache, store migration

Milestone: M1 (transports, mock Core, cache, mutation pattern, settings/sidebar/agents stores); each
remaining store migrates in the milestone listed in §5.9.
Depends on: L00, L01 (contract mechanics, change feed, port handover), L26 (settings, boot cache),
L28 (contract tests). Referenced by every document with a "UI mapping" section.

## 1. Purpose and scope

This document specifies how the renderer talks to the Core and keeps its data current:

- transport selection `mock | ipc | ws` and the build targets that fix it;
- the in-memory **mock Core** that implements the procedures the web build's e2e, a11y and
  screenshot suites use, including the activity simulator and scripted replies (finding 6);
- the PWA's blob resolver and its behaviour while the computer is asleep, offline or updated;
- how the 39 read methods of `KodaServices` became the typed contract client, and the view mappers;
- the query cache (`useQuery`), invalidation from the change feed, and the single optimistic
  update / rollback / error pattern for commands (finding 11);
- reconnect and resync after a reload, a Core restart or a dropped WebSocket;
- the classification, target milestone and migration of every one of the 32 Zustand files,
  including the five that persist to `localStorage` (finding 12);
- the `domain/` → `src/contracts` migration and the exact tsconfig, ESLint, Vitest, electron-vite
  and package.json changes (finding 13).

It does **not** cover: the RPC wire mechanics, frames and change-feed retention (L01), what each
procedure returns (owner documents), settings keys (L26), remote pairing and the WebSocket
handshake (L24 §5.5), performance budgets (L27), the test harness itself (L28).

Screens served: all. Visible surfaces specific to this document: the "Reconnecting…" banner, the
"Coming soon" empty state on the desktop for modules whose Core logic is not built yet, and the
"Changed elsewhere" notice on edit conflicts.

## 2. Data model

No SQLite tables. The renderer holds three kinds of state.

### 2.1 Query cache entry (in memory)

| Field         | Type                                               | Notes                                                                                    |
| ------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `key`         | string                                             | `path + '\u0000' + stableJson(input)`; `stableJson` sorts object keys, drops `undefined` |
| `path`        | string                                             | procedure path, e.g. `agents.get`                                                        |
| `topics`      | string[]                                           | from `meta[path].topics(input)` (§5.6)                                                   |
| `status`      | `'loading' \| 'ready' \| 'error' \| 'unavailable'` | `unavailable` = procedure absent from `hello.capabilities`                               |
| `data`        | unknown                                            | last good value; kept while refetching                                                   |
| `error`       | `KodaError \| undefined`                           |                                                                                          |
| `stale`       | boolean                                            | set by invalidation; cleared by a successful fetch                                       |
| `fetchedAt`   | number                                             | ms, clock of the transport                                                               |
| `subscribers` | number                                             | mounted hooks using the entry                                                            |
| `releasedAt`  | number \| null                                     | when `subscribers` reached 0; GC 5 min later                                             |
| `pages`       | `{ items, nextCursor }[]`                          | paged queries only (§5.6)                                                                |
| `pending`     | `PendingPatch[]`                                   | optimistic patches not yet confirmed (§5.4)                                              |

Limits: 500 entries (LRU among entries with `subscribers = 0`), 5 min GC after release.

### 2.2 Per-entity applied sequence (in memory)

`appliedSeq: Map<topicEntity, number>` where `topicEntity` is `'<collection>/<entityId>'` (the stored
form of a feed row, L01 §5.8); holds the
largest `changeSeq` returned by a command for that entity. Feed items with `seq ≤ appliedSeq` for the
same entity are ignored (L01 §5.8). Cleared on resync. Global `lastSeq` = largest feed `seq` applied.

### 2.3 `localStorage` keys (after M1)

| Key                                 | Version       | Owner          | Content                                                                                                             | Written                            |
| ----------------------------------- | ------------- | -------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `koda.boot`                         | 1             | L26 §2.4       | `{ theme, locale, density, fontSize, reduceMotion, translucentFrame, v }`                                           | when any of those settings changes |
| `koda.sidebar`                      | 2             | this doc §5.10 | `{ sections: { id, name, kind, collapsed, sort, items }[], expanded, unreadOnly, repoFlags: { pinned, archived } }` | on change, debounced 250 ms        |
| `koda.layout`                       | 0 (unchanged) | `layout-store` | `{ sidebarCollapsed, sidebarWidth, rightPanelOpen, rightPanelWidth }`                                               | zustand `persist`                  |
| `koda.search`                       | 0 (unchanged) | `search/store` | `{ recents }` (L25 §5.3)                                                                                            | zustand `persist`                  |
| `koda.preferences`, `koda.settings` | —             | removed        | imported once by `settings.importLegacy`, then deleted (§5.10.1, R65)                                               | —                                  |

Every key is cleared by `storage.wipe` (L02 §5.11 step 7) and by "Sign out" on a PWA device (L24).

### 2.4 Mock Core state (web target only)

In-memory tables keyed by id, one per collection the mock implements, seeded from `src/renderer/src/mocks/*`
(§5.2); its own `changeSeq` counter and a 50 000-item feed ring; per-session event logs with `seq`.
Nothing is persisted: a reload restores the seed. Reason: deterministic e2e and screenshots.

## 3. Contract

This document owns no Core procedures. It consumes every query, command and stream through one
typed client, and it defines the renderer-side API that features use:

| API             | Signature                                                                                          | Behaviour                                            |
| --------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `useQuery`      | `useQuery(path, input, { enabled = true, select? })` → `{ status, data, error, refetching }`       | §5.6                                                 |
| `usePagedQuery` | `usePagedQuery(path, input)` → `{ status, items, hasMore, fetchNext, refetch, refetching, error }` | §5.6                                                 |
| `useStream`     | `useStream(path, input, onFrame)`                                                                  | shared, ref-counted subscription with cursor (§5.7)  |
| `runCommand`    | `runCommand(path, input, { optimistic?, idempotent = true })` → `Promise<T>`                       | §5.4                                                 |
| `useCommand`    | `useCommand(path, opts)` → `{ run, state: 'idle' \| 'pending' \| 'saved' \| 'error' }`             | §5.4; `saved` lasts 1.5 s (L26 §4.2)                 |
| `prefetch`      | `prefetch(path, input)`                                                                            | fills the cache without a subscriber                 |
| `seedCache`     | `seedCache(path, input, value)`                                                                    | used by boot (§5.8)                                  |
| `connection`    | `useConnection()` → `{ state, coreEpoch, dataEpoch, safeMode, capabilities, lastSeenAt }`          | §4.1; `lastSeenAt` = time of the last frame received |
| `useBlobUrl`    | `useBlobUrl(ref: 'koda-blob://…')` → `{ status, url }`                                             | desktop: the ref itself; PWA: object URL (§5.13)     |
| `services`      | the typed contract client                                                                          | §5.3                                                 |

`path` is typed as the union of contract paths; `input`, output and errors are inferred from the
contract types (`import type`), so the renderer bundle carries no Zod (§5.11).

Errors surfaced to features are `KodaError` (L00 §4.4). Renderer-originated codes:
`core.unavailable` (L01, transport down or timed out waiting for reconnection),
`rpc.cancelled` (unmounted or superseded call), `rpc.rate_limited` (more than 32 commands queued
on one entity, §5.4 rule 6; settings#16). No new codes.

Events: none emitted. Consumed: `feed.changes` items (L01 §3.4), `system.hello` results, the
desktop port message `koda:core-port` (L01 §3.1).

## 4. State machines

### 4.1 Connection (one per window)

| State                       | Event                                                                                        | Next                          | Effect                                                                                                                                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connecting`                | port or socket open, `system.boot` ok, versions match                                        | `ready`                       | seed cache (§5.8), open `feed.changes`                                                                                                                                                                                                                                                       |
| `connecting`                | `contract.incompatible`                                                                      | `incompatible`                | blocking screen (desktop) / "Update Koda on this device" (PWA, L24)                                                                                                                                                                                                                          |
| `connecting`                | PWA: handshake `coreBuildId` differs from the shell's `buildId` (L24 §6)                     | reload                        | activate the waiting service worker, then `location.reload()`, before any call; once for each `coreBuildId` in a tab, so a server that still has the old shell makes no loop (R4913)                                                                                                         |
| `connecting` or `ready`     | PWA: the text `{"refused":"revoked"}` in the channel (L24 §5.5)                              | `unpaired`                    | keys, cache and every `koda.*` key go; "This phone's access was removed" with the way to pair again (L24)                                                                                                                                                                                    |
| `connecting` or `ready`     | PWA: the text `{"refused":"expired"}` in the channel                                         | `unpaired`                    | the key stays, because the desktop can renew the access: "Try again" and "Pair again" (L24 §6, R4898)                                                                                                                                                                                        |
| `connecting`                | PWA: closes with 4401 without that text (R4788)                                              | `reconnecting`                | keys stay                                                                                                                                                                                                                                                                                    |
| `connecting`                | dev attach closes with 4401/4403                                                             | `unpaired`                    | "This device was removed or expired. Pair again." (L24)                                                                                                                                                                                                                                      |
| `connecting`                | no port within 10 s (desktop) / connect fails or closes 4429 (ws)                            | `reconnecting`                | —                                                                                                                                                                                                                                                                                            |
| `ready`                     | a call fails `remote.verification_required` (L24 §5.9)                                       | `locked`                      | PWA lock screen fed by the error's `{ challengeId, challenge }`; queries keep serving the cache, beneath the lock screen, which also stays while the connection is away (R4918); the lock is per device (L24 §5.9 `verifiedUntil`), so after a reconnect the first refused call returns here |
| `locked`                    | `remote.verify` succeeds                                                                     | `ready`                       | —                                                                                                                                                                                                                                                                                            |
| `ready`                     | port `close` / socket close / 45 s without any frame                                         | `reconnecting`                | reject in-flight calls `core.unavailable`; banner after 1 s                                                                                                                                                                                                                                  |
| `ready`                     | new `koda:core-port` with larger `coreEpoch`                                                 | `reconnecting` → `connecting` | old port closed; same as above                                                                                                                                                                                                                                                               |
| `reconnecting`              | desktop: new port arrives                                                                    | `connecting`                  | `system.hello`, then §5.5                                                                                                                                                                                                                                                                    |
| `reconnecting`              | ws: backoff timer (0.5, 1, 2, 4, 8, 15 s cap, ±20 % jitter) or `visibilitychange` to visible | `connecting`                  | —                                                                                                                                                                                                                                                                                            |
| `connecting` (after a drop) | hello ok                                                                                     | `ready`                       | resync per §5.5                                                                                                                                                                                                                                                                              |
| any                         | `hello.instanceId` or `hello.dataEpoch` differs from the cached one                          | `ready` after reload          | drop cache and pending commands, `location.replace('#/')` (`instanceId` changes on wipe; `dataEpoch` on wipe, restore and import; L01 §5.4, L02 §4.4)                                                                                                                                        |
| `unpaired` / `incompatible` | user action (re-pair / update)                                                               | `connecting`                  | —                                                                                                                                                                                                                                                                                            |

The mock transport is always `ready` unless `?fail=core` is set (§5.2), which keeps it in
`reconnecting` for e2e of the banner.

**PWA while the computer is unreachable** (asleep, Koda quit, offline; edge#24): in `reconnecting`
the PWA shows "Last seen <time>" from `lastSeenAt` and keeps serving its in-memory cache read-only.
It queues nothing new: `runCommand` rejects a new command at once with `core.unavailable` without
an optimistic patch, and approval and form blocks render their actions disabled. A command already
sent when the socket closed is `unconfirmed` (§4.2) and is resent once after reconnect, as on the
desktop; only new commands are rejected at once (settings#1). The desktop targets keep the 5 s
optimistic window of §4.2 for commands that were never sent.

The shared transfer adapters take a data layer and typed arguments. `pickGrants` and
`uploadGrants` pass opaque grants, including grants issued by the desktop drop handler.
`uploadBytes` hashes an immutable byte snapshot and releases an interrupted transfer.
For a retryable chip use `createUpload`. Its `run()` reports acknowledged bytes and total
bytes to `onProgress`. Another explicit `run()` resumes from the last acknowledgement.
A mismatched or expired cursor on Retry starts a new transfer once. An ambiguous
sensitive append never replays on reconnect. `cancel()` or an abort signal discards
partial data. Removing a committed chip invalidates its pending receipt, so another `run()`
requires a fresh upload. The Core's expiry handles an unreachable cancel.

### 4.2 Command lifecycle (per `runCommand` call)

| State                       | Event                                                      | Next          | Effect                                                                                                                                                                 |
| --------------------------- | ---------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `queued`                    | no earlier command on the same entity pending              | `optimistic`  | apply `optimistic` patch, keep inverse                                                                                                                                 |
| `optimistic`                | transport `ready`                                          | `sent`        | call with `idempotencyKey`                                                                                                                                             |
| `optimistic`                | transport not `ready` for 5 s (the command was never sent) | `rolled-back` | restore inverse; toast `common.offline_action_failed`                                                                                                                  |
| `sent`                      | result `{ value, changeSeq }`                              | `confirmed`   | write `value` into entity entries; `appliedSeq` = `changeSeq`; invalidate collection topics, and for the families of R4378 the other entries of the entity             |
| `sent`                      | `KodaError` retryable, first attempt, connection dropped   | `unconfirmed` | the patch stays; no timer (the Core may have applied it)                                                                                                               |
| `unconfirmed`               | hello ok, same `instanceId` and `dataEpoch`                | `sent`        | resend once with the same key (L01 §5.4); a `sensitive` command is not resent (§5.4 rule 1): `rolled-back`, the entity refetched, toast `common.offline_action_failed` |
| `unconfirmed`               | hello with another `instanceId` or `dataEpoch`             | `rolled-back` | no toast; the cache is dropped and the window reloads (§5.5 step 1)                                                                                                    |
| `unconfirmed`               | the resend fails                                           | `rolled-back` | as the `sent` failure rows below                                                                                                                                       |
| `sent`                      | `KodaError` `db.conflict`                                  | `rolled-back` | restore inverse, refetch the entity, notice "Changed elsewhere" (key `common.changed_elsewhere`), unless the caller shows its own (`conflictNotice: false`)            |
| `sent`                      | other `KodaError`                                          | `rolled-back` | restore inverse; toast with `error.message` translated                                                                                                                 |
| `rolled-back` / `confirmed` | —                                                          | done          | next queued command on the entity starts                                                                                                                               |

A rollback restores the inverse only if the entry was not overwritten by newer server data since
the patch; otherwise the entry is refetched. Commands on different entities run concurrently.

## 5. Rules and limits

### 5.1 Transport selection

The target fixes what is possible; a URL parameter chooses among the allowed options only on the
web target. The build-time constant `__KODA_TARGET__` (Vite `define`) fixes the target from M1:
`'desktop'` in the `electron-vite` renderer, `'web'` in `vite.web.config.ts`; `'pwa'` is added at
M10 when the PWA ships (settings#2). The target is never detected at run time. The transport code lives in
`src/renderer/src/services/transport/` (`index.ts`, `core-client.ts`, `port-listener.ts`).

| Target    | Built by                                           | Transports allowed | Default | How the Core is reached                                                                   |
| --------- | -------------------------------------------------- | ------------------ | ------- | ----------------------------------------------------------------------------------------- |
| `desktop` | `electron-vite` renderer                           | `ipc`              | `ipc`   | `MessagePort` from main (L01 §3.1), oRPC `RPCLink` behind a `DynamicLink`                 |
| `web`     | `vite.web.config.ts` (`dev:web`, `build:web`, e2e) | `mock`, `ws`       | `mock`  | `mock`: in-process mock Core; `ws`: `?core=attach` → loopback dev-attach Core (L01 §5.13) |
| `pwa`     | `vite.web.config.ts` with `KODA_PWA=1`             | `ws`               | `ws`    | `wss://<origin>/rpc` with the L24 §5.5 handshake and `auth` frame                         |

Rules:

1. The mock Core is imported only as `if (__KODA_TARGET__ === 'web') await import('./mock-core')`,
   so the `desktop` bundle (from M1) and the `pwa` bundle (from M10) exclude it by dead-code
   elimination, and CI asserts the string
   `KODA_MOCK_CORE_SENTINEL` (exported by `mock-core/index.ts`) is absent from `out/renderer/**` and
   from the PWA build (reason: the plan's rule that the desktop never shows mock numbers). On the
   `desktop` target a missing `window.koda` (a preload that failed to load) is the "no port within
   10 s" row of §4.1 (`reconnecting`, then main's crash screen); the mock is never a fallback.
2. `?core=attach` makes the web target fetch `/__koda/attach` from the Vite dev server, which a
   dev-only Vite plugin answers with `{ url, token }`: `url` is `ws://127.0.0.1:<port>/rpc` for the
   Core that dev server was started for (`KODA_ATTACH_PORT`, default 7317) and the token is read
   from that Core's `<dataDir>/dev-attach.token` (`KODA_DATA_DIR`, default `.koda-dev-data`, the
   directory `pnpm dev:core` uses; L01 §2, §5.13); no token file answers 404. The plugin
   (`scripts/vite-koda-attach.ts`, `apply: 'serve'`) answers only requests with
   `Sec-Fetch-Site: same-origin` and a loopback `Host` (`localhost`, `127.0.0.1`, `[::1]`, with the
   dev-server port); anything else gets 403 (core#45). The Core in turn checks the socket's
   `Origin` against the dev-server origin and accepts one dev-attach connection at a time (L01
   §5.13). The token never appears in a URL. The plugin is not registered in `build:web`, so
   `?core=attach` on a static build shows "Dev Core not available".
3. Desktop port handling: the renderer listens for `message` events with `data.type ===
'koda:core-port'`, `event.source === window`, and `event.origin` equal to the expected origin for the build
   (`app://koda` packaged, the dev-server origin in development; L01 §3.1); it keeps the port
   with the largest `coreEpoch` and closes older ones. Calls go through oRPC `DynamicLink`, which
   waits for the next port when the current one closed (spike S2: a call on a dead port never
   settles). A call that has not settled 30 s (queries) / 60 s (commands) after it was sent is
   rejected `core.unavailable` client-side (matches L01 `timeoutMs`).
4. The Content-Security-Policy `connect-src` of the web build is `'self'` (L03 §5.8); the Vite dev
   server adds that address (`ws://127.0.0.1:<port>` of rule 2) only when `?core=attach` support is
   registered.

### 5.2 Mock Core

R3242. Build connection methods and regional choices from the bundled catalogue.
Use the same secret and public field descriptions as Core. Retain only the public
region and site on accounts. Reject regional or store changes on reconnect before
using the form. A mock identity remains a local fixture.

M5 adds the 35 MCP and 20 integration procedures through one complete typed handler map (R1070). The empty seed contains catalogue metadata but no accounts or configured servers. The demo seed maps fixture slugs to stable ids. No mock launches a process, dials a service or sends a credential.

Location `src/renderer/src/services/mock-core/` (layer `services`, may import `mocks`).

**MCP resources (R2300).** The desktop fixture returns the small document inline when
no session is supplied. For an active session in scope, it stages the same bytes through
the local file upload path and returns the pending receipt. If the session or server
changes during staging, release the receipt. Reading a resource leaves the transcript alone.
The summary prompt accepts an optional topic and otherwise uses the fixture document.

**MCP questions (R2270).** A loaded model script can call the exposed name of an approved
`read_document` fixture on a running, user-configured server. The simulator requires one
unambiguous read-only match in the workspace or the lead agent's scope. Managed accounts and
remote hosts have no such fixture. The tool publishes a form and enters `waiting_input`.
Only the sending window can answer through `mcp.respondElicitation`. A missing section,
an unexpected field or a wrong type leaves the question pending. A valid answer, decline or
cancellation closes it once. The transcript and audit retain no submitted values. Changing
the server, stopping the run, engaging the kill switch or reaching ten minutes expires the
question. A stopped run stays stopped and a parked run still needs manual resume.

**Mounted frame (R2273).** The desktop, web preview and PWA observe the current
step and blob through `mcp.appAvailable`. A positive refresh leaves the existing
document in place. A negative result or failed authorization closes the
widget and its link review in the current view. A matching feed change supersedes
an outstanding availability reply. A response sent before revocation must
never restore access after that change.

**MCP app fixture (R2271).** An accepted read keeps the tool text. With Apps off it also
shows the disabled notice. With Apps on it emits an `mcp-app` block for inert document bytes.
The browser uses `blobs.read` and the same step id and content digest as the block. The sending
window can call only that server's approved `read_document` with empty arguments. Recheck the
active session, lead agent, generating step and block, server revision and current policy.
Allow a read only when no approval is required. Record a separate tainted tool step for the
agent without starting a new model turn. Disabling Apps or withdrawing the server invalidates
the frame. Contract fixtures simulate the bridge's timestamp and nonce, valid once for five
seconds on the window clock. Native gesture capture, frame isolation and CSP stay in the
Electron tests.

The simulator reads the argument of a fresh `/remember` from the triggering user message at tool
execution. The queue stores only the directive kind. A retry or rewind does not issue a second
write. The simulator applies the stricter permission mode and the memory limits in L11 §5.2.
A proposal uses a nonblocking `memory.write` decision, and the chat card reflects the actual
entry and decision. A valid skill command runs the same availability checks as the menu and
pins the id and version across queueing and approval. The simulator stores no skill body in a
chat event. A loaded test script can match the name of the completed directive tool in its next
turn. Only a scripted model turn records model usage.

- **Shape.** It implements the contract's client type directly (`KodaClient`, type-only import of
  `ContractRouterClient<typeof contract>`), in-process, with structured-clone of inputs and outputs
  so callers cannot mutate its tables. It does not import Zod; the contract test (L28 §5.4) wraps it
  in a validating client that parses every input and output with the real schemas.
- **Coverage** (core#43). Each shipped procedure has a browser handler in the list at
  `mock-core/implemented.ts`, including paths outside the web e2e, a11y and screenshot routes.
  The contract suite (L28 §5.4) exercises the same contract on the mock and the headless Core.
  A missing handler fails the case on either backend. The test builds advertise every M0–M3
  procedure at its declared version. The browser simulator must also implement all 90 paths in
  `contextDataMeta` for M4, plus `storage.importAgents` and `storage.recount`. The contract matrix
  compares the two implementations using isolated inputs.
  Unshipped procedures are absent from `hello.capabilities` and answer `rpc.not_found`, so the
  data layer shows "Coming soon". Browser system information identifies an in-memory workspace
  and native file-manager requests answer `core.no_host`. The frozen v1 run controls operate on
  the same simulator as chat. At M3 the mock inbox projects pending decisions. Snoozing hides a
  decision from the inbox and bell until its deadline, without clearing the need for an answer.
  The list also holds the procedures the contract suite's seeding step needs on both legs
  (`onboarding.starterTeam`, `onboarding.createTeam`, L28 §5.4 "Starting state"), with the rules
  of L10 §5.10 (runs per `idempotencyKey`, ` 2` on a name clash, deselected starters archived, one
  DM per agent, the lead set when none is) and L10 §5.11 (archive or delete of the lead refused
  only while another non-archived agent exists).
- **Files and clients (R341).** Each browser Core owns a virtual picker, transfers and
  content-addressed byte arrays. Windows on that Core have distinct client ids. Grants
  expire after ten minutes and can be redeemed only by their issuing window. The upload
  protocol checks decoded byte offsets, SHA-256, size and current blob ownership. An
  unsuccessful batch leaves no receipts. The browser reads through `blobs.read` and
  turns approved media into local object URLs. It never opens a host path or starts
  a native decoder. Its MIME checks cover common signatures and text fixtures.
- **Notes and embedding consent.** Memory changes invalidate the agent or workspace
  collection. The browser keeps twenty revisions for thirty days. Review validates the
  whole batch before publishing any change. Accepting a local download simulates a
  ready asset. No model is fetched, no vector is computed, consolidation returns zero
  changes without a clustering model, and unknown provider costs remain unknown.
- **Knowledge.** Text is indexed synchronously in the browser. Every chunk belongs to one item.
  A single invalid receipt aborts a batch, except for duplicate content, which is reported as
  skipped. URLs and account ids can only resolve to simulator data. No network request,
  OCR or paid transcription is performed. An unreadable source stays visible as a failed item.
- **Skills.** The shipped Markdown files seed the read-only library. Versions own their
  file bytes, including files removed by a later update. A virtual archive resolves only
  in its originating browser Core. The import review is bound to one window for one
  hour. Reimport requires another trust decision. The browser never executes scripts.
- **Context.** The simulator reports estimates from visible content and the configured
  model window. Section inspection returns only hashes and counts. A manual compact
  keeps the latest turn, records an extract of earlier text, and leaves the transcript
  readable. A running turn releases the scheduled request on completion or pause.
- **Chat attachments and voice.** A send validates all receipts before claiming their
  bytes. Message ownership lasts until conversation deletion. Spoken output and transcripts
  require a selected simulated route and a corresponding local sample. Missing routes yield
  the typed, disabled state. Dictation measures canonical PCM WAV bytes from the file header.
  Compressed audio requires the Core media worker. No audio is sent to a provider. The speech model of
  the computer downloads in steps and nothing is fetched, and the microphone is `unsupported`.
- **Artifacts.** Scanning reads only the virtual agent output tree. Versions own their
  blobs. Renames and restores check current file identity and refuse conflicting writes.
  Opening or revealing validates a virtual file. Frame references are inert in a browser.
  HTML bytes remain available through the content blob for the isolated viewer.
- **Search results.** The browser folds matches from visible messages into the
  conversation row and opens the matching message. Prefix matches in indexed Markdown
  and code or in a message produce a 120-character excerpt with UTF-16 offsets relative
  to that excerpt. Trashed artifacts leave search immediately and reappear on undo.
- **Portable agent data.** Each grant selects a snapshot in the current simulator. An
  inspected workspace belongs to the caller for thirty minutes. Agent reviews last one hour.
  Commit validates the complete selection before copying notes, skills and eligible files.
  Imported notes start tainted, selected notes become active and only explicit pins carry over.
  Local output paths and permissions are assigned afresh. History receives new identifiers,
  archived conversations and inert text, code, diffs and available attachments. Active controls,
  external previews and unavailable files stay out of replay. Sessions open and close with
  reason `import`. Clear, rewind, retry and reopen refuse edits to imported history. A fork
  retains its own attachment references and carries the source session's taint.
- **Vault.** The browser starts unlocked unless onboarding selects another state. A submitted
  secret leaves metadata and at most a masked hint. A provider reveal reconstructs a fixture
  from its hint. The mock keeps only a transient verifier for comparing passphrases on re-key.
  Other reveals and clipboard operations require the native host. Folder trust applies to the
  simulated filesystem. The audit log records identifiers and actions without secret values.
- **Writes.** Commands mutate the tables, bump the mock `changeSeq`, append feed items with the
  same topics as the real Core (checked by the contract test on the implemented subset), honour
  `idempotencyKey` and `expectedRev` (`db.conflict`), and return `CommandResult`; like the Core, it
  stores no key for a `sensitive` procedure (L01 §5.10).
- **Transcripts.** Switching to an available model writes a notice and changes the next run.
  Session projections live with their log, so a rebuild refreshes subscribers for the selected
  sessions. Markdown exports stay in the in-memory workspace and omit tool output, superseded
  messages and rewound branches. The simulator follows the conversation transitions in L06
  §4.3, including finishing a fork, stopping pending input and queued runs on force-archive,
  and reopening a finished or archived conversation on send.
- **Test hooks.** The test build serves `test.fakeModel.load`, `test.fakeModel.calls` and
  `test.crash`. Each loaded script belongs to one provider connection. The simulator consumes
  matching turns as they start, records result names without user prompts, counts rejected calls
  and estimates missing usage after a dropped stream. A scripted 401 marks the selected
  credential as failed and holds the run on `credentials` (L04 AC 27). New calls wait before
  consuming a turn. A successful test of that credential lets the same request resume, preserving
  earlier tool results. Stopped runs stay stopped. The kill switch still requires a manual resume.
  A simulated Core crash stops that instance.
  Other builds omit all three hooks.
- **Tools.** A snapshot of the native tools' public details supplies the browser catalogue.
  Compare every definition from all pages with the composed Core during local checks
  and with the headless Core in the contract suite. The snapshot includes the 18
  forge tools registered in M6. Their schemas describe the available operations.
  Project and account checks still apply when a tool runs (R3308). Fixture tools appear in
  that catalogue only in test builds. Overrides affect the workspace and its scripted decisions.
  Tool calls expose the displayed target, lifecycle, and paged fixture output. A simulated
  background shell job streams the echoed command until cancellation. No process is launched.
  It survives run completion and follows the requested lifetime or the eight-hour default (L08 §4.2, §5.6). Archiving a
  conversation stops its jobs across all sessions. The kill switch stops all jobs.
  Scripted `ask_user` and `request_decision` calls open answerable chat cards and wait in
  `waiting_input` (L08 AC 15). The simulator uses the Core's form safety and answer checks.
  Later snapshots preserve the resolved card without storing submitted field values in the mock.
  A tool runs only after its approval. An answer received during a pause takes effect on resume.
  A denied or failed call skips its completion event and leaves subsequent calls in order.
- **Storage.** The browser measures the serialized workspace rows. A manual backup records
  its size and identity for the lifetime of the page. Maintenance runs on in-memory projections
  and `jobs.watch` yields a terminal snapshot and an end frame. Without a native host there is
  no confirmation for deletion, wipe, full replacement or restore. An explicit grant selects a virtual
  archive destination. Recounts read the current output, retained versions, inbound bridge attachments,
  memory revisions, uploaded knowledge and indexed chunks in bytes. No renderer files back the cache.
- **Streams.** `feed.changes`, `sessions.events`, `agents.live`, `status.watch` and terminal output
  emit the L01 §3.4 frames with the same coalescing windows (16 / 50 / 1 000 ms); `streams.ack` is
  accepted and the L01 §5.7 credit rule applied, so the stalled-window case of §10 runs on it.
- **Simulator.** `app/activity/activity-engine.ts` moves to `mock-core/simulator/activity.ts` and
  `features/chat/lib/canned-replies.ts` to `mock-core/simulator/replies.ts`. `sessions.send`
  starts a scripted run: a `run.started` event, token deltas every `TOKEN_MS` (current value), block
  snapshots, tool steps from the script, then `run.completed` after `SETTLE_MS` (2 400 ms). The idle
  activity loop emits `agents.live` items. `ActivitySimulator.tsx`, `use-activity-simulator.ts` and
  `services.agents.activityScript` are deleted from the app (M3, L06 §5.14, L10 §5.6).
  M3 choices of the mock (package R-a): the text `fixture:<name>` plays that run fixture of
  `test/fixtures/runs` (copied into `simulator/scripts.ts`; a unit test keeps the two equal), other
  text plays the canned replies. `write_file` and `fixture_send` ask (reason `mode_ask`).
  A pending tool approval expires after the configured attended interval. The denied step and
  its expired approval stay in history. The run waits in `held(approval-expired)`, or resumes
  to that hold if paused. Retry checks the current policy, reuses a pending question and runs a
  newly authorized call at most once on a fresh step (L06 §5.7). Continue without resumes with
  the denial. Neither action is available under the kill switch. Stopping a run, answering
  or disposing the simulated Core cancels its timers.
  `always-allow` saves an offered path rule when the vault is unlocked. A refused rule write
  leaves the request pending so the user can still allow the call once. `allow-session` is taken only
  where the request offers it, as in the Core (L23 §5.5). The rule list,
  per-agent budgets, limits, egress hosts and sandbox acknowledgements live in memory. Scripted
  decisions feed the guardrail audit. A `literal_path` preview identifies the exact file or
  directory and access. Only a directory grant includes descendants. Wildcard characters in
  such names are ordinary text (L09 §5.7.1). The contract checks that an approved write has one decision
  for that step, linked to its approval, on both backends (L09 AC 33). The simulator never executes a command or opens a network
  connection, and `guardrails.explain` evaluates only the simulated effects. A `steer` while a
  run is open is `queued_no_steer`. The kill switch parks open runs as `paused`; they continue only
  through `runs.resume`. The idle loop rests while the window is hidden and follows agents created
  later. `sessions.events`, `agents.live` and `status.watch` yield the contract's items (L06 §3.3,
  L10 §3.3, L22 §3.2), which the renderer's stream registry reads as the frames they stand for.
  Fixture images whose `data:` URL exceeds the contract's 2 048 characters are served as `blob:`
  URLs of the same bytes.
- **Code in the web build** (M6, ADR 0151). Each mock Core owns the registered
  projects, profile assignments, worktree changes, notes and terminals. The
  picker consumes a directory grant once, in the requesting window. The mock
  checks review hashes before trust or script approval. A missing checkout
  keeps its ID and branch. Recovery refuses an occupied destination.
  Terminal output is a bounded replay stream with snapshot fallback. Running
  terminals contribute to status. An empty local Core has zero terminals
  and an empty measured list of ports. Script results and editor actions
  are simulated. No command is executed on the host.
- **Forge fixtures** (M6). The demo supplies paged pull requests, issues and
  pipelines. Cached pull pages only include the current account. Summaries
  omit logs and include at most three top-level comments. Inline reviews
  validate all selected notes against the same head before publishing.
  Failed jobs expose byte offsets for replay and a separate explanation
  stream. Remediation creates a simulated run, linked to its session.
  Assigning a demo issue associates a task ID and worktree with that issue
  in memory. No external tracker, repository or CI system is contacted.
- **Runtime accounts** (M6). In the browser, detection, installers and
  sign-in use simulated installations and terminal events. No executable
  runs. System and isolated logins have independent state. Local credentials
  stay out of remote listings. A settings edit alone cannot enable a runtime.
  ACP trust covers the reviewed launch and each secret field consumes a
  private form. Full Access requires all currently uncovered rows. Revoking
  the grant restores the prompt. Claude CLI and Codex report runtime
  compaction without a native summary. Copilot and ACP omit the command.
  Restarting an exited terminal preserves its name and size and opens a
  fresh user shell without repeating the old command.
- **PostgreSQL in the browser** (M6). A private form keeps the endpoint,
  TLS mode and an identity digest for the simulated connection. The mock
  drops the submitted string. Reconnecting must preserve the account
  identity. Weaker TLS choices require the reviewed host and port, except
  when TLS is disabled on loopback. No probe reaches a database. The write
  privilege remains unknown.
- **Startup parameters** (web target only, read once at boot):

| Parameter       | Values                                   | Default                       | Effect                                                                                                               |
| --------------- | ---------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `live`          | `on`, `off`                              | `on` (e2e fixture sets `off`) | `off` freezes the simulator: no idle activity, no clock-driven changes; scripted replies still run when a test sends |
| `seed`          | `default`, `empty`                       | `default`                     | `empty` starts with no agents, conversations or tasks (onboarding and empty-state screenshots)                       |
| `latency`       | 0–5 000 ms                               | 0                             | added before every query and command result                                                                          |
| `fail`          | comma list of procedure paths, or `core` | none                          | listed procedures fail `core.unavailable` (retryable); `core` keeps the connection `reconnecting`                    |
| `theme`, `lang` | as today                                 | —                             | unchanged startup params (written into the mock's settings)                                                          |
| `vault`         | `uninitialized`, `unavailable`           | unlocked                      | the vault's state at start, for onboarding's vault branch (L26 §4.1); `vault.setup` unlocks it                       |

- **Clock.** The mock uses `shared/live/clock.ts` `clockNow()`, which screenshots pin; the `ipc`
  and `ws` transports use `Date.now()`.

### 5.3 Migration of `KodaServices` and view mappers

The conversation view gets the selected model and worktree from the Core.
Only the mock seeds fixture aliases. Localize an empty, derived session title
as `common.newSession` in the active locale. An explicit or generated title
takes precedence (R2355).

The agent view preserves the five counts, import provenance, file flags, trust, revision
and missing state returned by the Core (R346). Optional upload and grant handles belong
only in an unsubmitted editor draft in memory. Omit them from preferences, telemetry,
exports and loaded agent projections.

- `KodaServices` is gone (M8, R4505), and with M7 the last fixture reads too (R4370). A screen reads
  a procedure through a query hook or `readQuery`.
- Capability gate: on every transport (the mock included, §5.2), an adapter or `useQuery` whose
  procedure is missing from `hello.capabilities` resolves to status `unavailable`; screens render
  the shared empty state "Coming soon" (key `common.coming_soon`). No fixture is ever served on
  `ipc` or `ws`.
- **View mappers** (`services/views/<module>.ts`) run as the cache's `select` step: they translate
  message keys into strings with the active i18n `t` (`labelKey` → `ToolCall.label` (L08),
  `AgentActivity.summary` and `Agent.activity` message refs (L10), inbox titles (L25)), and are
  memoised per `(data identity, locale)`. Mappers never fetch. A locale change re-runs mappers
  without refetching. Both built-in languages include the import warnings under `agent.import`,
  the `context_pruned` and `context_truncated` notices under `run.notice`, and the `compact` and
  `remember` descriptions under `chat.slash`. Use the existing `agent.feed.remembered` and
  `agent.feed.tool` keys with their original parameters (R355).

| Legacy method                                   | Procedure                                                          | Owner     | Migrates  |
| ----------------------------------------------- | ------------------------------------------------------------------ | --------- | --------- |
| `session.user`                                  | `profile.get`                                                      | L26       | M1 (done) |
| `session.status`                                | `status.snapshot` + `status.watch`                                 | L22       | M8 (done) |
| `session.shortcuts`                             | `settings.shortcuts`                                               | L26       | M1 (done) |
| `agents.list` / `agents.get`                    | `agents.list` (paged `AgentSummary`) / `agents.get`                | L10       | M1 (done) |
| `agents.templates`                              | `agents.templates`                                                 | L10       | M1 (done) |
| `agents.artifactContent`                        | `artifacts.content`                                                | L14       | M4        |
| `agents.activityScript`                         | removed (mock Core internal)                                       | —         | M3        |
| `skills.list`                                   | `skills.list`                                                      | L12       | M4        |
| `chat.conversations` / `chat.conversation`      | `conversations.list` (paged) / `conversations.get`                 | L06       | M1 (done) |
| `chat.messages`                                 | `messages.list` (paged, 50 per page around an anchor)              | L06, L27  | M3        |
| `chat.slashCommands`                            | `chat.slashCommands({ conversationId })`                           | L07       | M4 (done) |
| `chat.contextUsage`                             | `context.usage`                                                    | L07       | M4 (done) |
| `sidebar.sections`                              | removed: built in the renderer from `koda.sidebar` + lists (§5.10) | —         | M1 (done) |
| `tasks.list` / `tasks.get` / `tasks.workflow`   | `tasks.list` / `tasks.get` / `workflow.get`                        | L17       | M7 (done) |
| `automations.list` / `automations.get`          | same names                                                         | L18       | M7        |
| `onboarding.starterTeam`                        | `onboarding.starterTeam`                                           | L10       | M1 (done) |
| `inbox.list`                                    | `inbox.list` (paged) + `inbox.counts`                              | L25       | M7        |
| `integrations.list` / `integrations.mcpServers` | `integrations.list` / `mcp.listServers`                            | L16 / L15 | M5        |
| `providers.list` / `models` / `defaults`        | `providers.list` / `providers.models` / `providers.defaults`       | L04       | M2 (done) |
| `code.hosts`                                    | `hosts.list`                                                       | L24b      | M10       |
| `code.repos` / `code.repo`                      | `code.listRepos` / `code.getRepo`                                  | L20       | M6        |
| `code.gitProfiles`                              | `code.listGitProfiles`                                             | L20       | M6        |
| `code.sourceControl`                            | `code.sourceControl`                                               | L20       | M6        |
| `code.pullRequests` / `pullRequest`             | `code.listPulls` / `code.getPull` (+ `pullFiles` paged)            | L20       | M6        |
| `code.issues` / `issue`                         | `code.listIssues` / `code.getIssue`                                | L20       | M6        |
| `code.pipelines` / `pipeline`                   | `code.listPipelines` / `code.getPipeline`                          | L20       | M6        |
| `code.terminals`                                | `code.listTerminals`                                               | L20       | M6        |
| `reports.usage`                                 | `reports.usage`                                                    | L21       | M8 (done) |

The chat view carries the optional digest reference, duration, page count, public flags
and compaction link supplied by the Core (R377). An audio block also carries its optional
blob id and validated local source. Resolve the latest attachment rows
by message id after a committed creation event. Keep the event cursor when merging
a targeted `messages.around` result. Keep the project and `code.sourceControl` query
states available to the session panel. Only a ready checkout with a successful empty
snapshot can show zero changed files (R4045).

### 5.4 Commands: one optimistic update / rollback / error pattern

A command may return only the list view. Invalidate matching `integrations.get`
and `mcp.getServer` details instead of replacing their methods, grants or
configuration with the list view (R747). The same goes for `automations.get`, whose
address and next times are in no answer of a command, and which a routine names in other words
(R4728).

Every write from every feature goes through `runCommand` (state machine §4.2). Rules:

1. `idempotencyKey` = new ULID per user action, generated by `runCommand`, reused on its retry.
   A procedure marked `sensitive` in `meta` (L01 §3.2; which procedures are sensitive is L03 §3)
   gets no key and is never retried automatically, also not after `hello`: the Core stores nothing
   for it (L01 §5.10, storage#1), so an unconfirmed one is rolled back and the user repeats it
   (§4.2).
2. `optimistic(cache, input)` returns patches `{ key, update(prev) → next }`; only entries that
   exist are patched; a create inserts a provisional row with a client id `tmp_<ulid>` that the
   confirmed `value` replaces (lists re-sort on confirm).
3. Updates of entities that carry `rev` send `expectedRev` from the cached value (L00 §4.7).
4. On confirm: the returned entity replaces every cached copy of it (`agents.get`, list rows);
   collection queries whose topics match are invalidated, not patched (reason: server-side order,
   filters and counts are authoritative).
5. Error UI: toasts come from `toast-store` with the translated `error.message`; validation errors
   (`rpc.invalid_input`, `<module>.invalid`) are returned to the caller instead so forms can show
   field errors; `rpc.forbidden` on a device shows "Do this on your computer." (key
   `common.local_only`). It says nothing about a change that was kept, because none was (R5566).
6. Per-entity serialisation: commands touching the same `topicEntity` run one at a time in call
   order; max 32 queued per entity, beyond which `runCommand` rejects `rpc.rate_limited` locally.
7. Setting writes are `useCommand('settings.set')`: `pending` shows the new value, `saved` shows a
   tick for 1.5 s, `error` rolls back with a toast (L26 §4.2).
8. Commands are never retried after `confirmed` or after a non-retryable error. Queries retry
   retryable errors 3 times with 0.5 / 1 / 2 s delays, then show the error state with Retry.
9. A form that stays open keeps what was typed while its command was on the way. A form that closes
   when the command succeeds takes no input until then (`useHold`, `busy` of `Dialog`) and gives the
   focus back after a refusal. Enter twice, or Enter and the blur that follows, sends one command. A form that
   was closed before the answer opens nothing (R4733). A button that sends for a whole list holds the
   buttons of its rows as well (R4744). An answer closes only the form that asked, and a search hides no
   row that is being edited (R4747).
   A form that edits a row sends the fields that the person changed (R4729).
   What another window changed meanwhile stays, and a right that was taken away does not come back. A
   list that the contract takes as a whole is the newest one with what the person added and removed
   (R5448). Two windows that change the same field of a row without a `rev`: the later save counts.

### 5.5 Reconnect and resync

When a port closes, immediately discard its cached `artifacts.frameUrl` grants
and `mcp.appAvailable` results (R2273). Cancel their outstanding requests and retry timers.
An MCP app can mount again after a fresh check by the new client. Ignore a reply queued by
the previous client. A pending viewer can obtain a new grant when the replacement
port is ready. Reopening a closed viewer must mint a new grant even when the
profile, data epoch, Core epoch and feed head are unchanged. Preserve ordinary
query data through this transition (R517, L14 §5.9).

After every successful `system.hello` that follows a drop (§4.1):

1. If `instanceId` or `dataEpoch` changed → drop the cache and pending commands and reload to `#/`
   (the data set is different: wipe, restore or import mint a new epoch, L02 §4.4; core#20).
2. If `hello.changeSeqHead < lastSeq` (a rewind the epoch check did not catch) → resync (step 4);
   the Core also answers `resync` when `after` is beyond its head (L01 §5.8).
3. Else re-open `feed.changes({ after: lastSeq })`; apply items; re-open every active stream with
   its cursor (`after`); resend once the `unconfirmed` commands that have a key (L01 §5.4; a
   `sensitive` command has none and is rolled back, §5.4 rule 1).
4. On a `resync { head }` frame, or step 2: clear `appliedSeq`, mark every entry stale, refetch the
   entries with subscribers (at most 6 requests in flight, most recently used first), drop the
   rest, then subscribe with `after: head`.
5. A `lagged { resumeAfter }` frame on any stream re-subscribes that stream with
   `after: resumeAfter` within 100 ms; it does not touch the cache.

The banner "Reconnecting…" (key `common.core_reconnecting`) appears when `reconnecting` lasts 1 s
and disappears on `ready`. Budget: Core crash → window ready with fresh data ≤ 3 s p95 (L01 §5.4).

### 5.6 Query cache and invalidation

- `useQuery` subscribes on mount and releases on unmount; identical keys share one request.
  Previous data stays visible while a refetch runs (`refetching: true`); a stale response never
  overwrites a newer one (request sequence per key, as `useResource` does today).
- A failed refetch keeps the data already on screen, together with any text being typed. Show
  the failure and Retry beside it. Replace the screen only when nothing was loaded, when the
  procedure is not served or when the project itself no longer exists (R4090).
- A desktop `artifacts.frameUrl` viewer shares the request until it acquires its document,
  then releases the cache subscription. Only Refresh or a new page selection replaces
  its loaded document. Other viewers can reuse a valid cached grant from the same port.
  Count its lifetime from request dispatch after the connection is ready. Reject a reply
  that has already expired as `rpc.timeout` and follow the normal retry policy (R518).
- `code.listRepos` subscribes to `repos` and `code.getRepo` to the specific
  `repo:<id>`. For changes to embedded worktree activity (L20 §5.15), send
  `{ topic: 'repos', entityId: repoId, op: 'invalidate' }`. This updates the
  project list and the matching detail without refreshing every open project
  or waiting for another filesystem event (R4000).
- Topics come from `@koda/contracts/meta` (zod-free, §5.11): `meta[path].topics(input)`; a query
  with no topics is refetched only on resync or explicit `refetch()`.
- The matcher implements L01 §5.8's three-form grammar using the generated
  `@koda/contracts/topics` tables (core#39). Each topic of an entry is parsed once into
  `(collection, entityId?)`: a collection topic gives `(agents, –)`, an entity topic `agent:<id>`
  gives `(agents, <id>)`, a scoped topic `memory:agent:<id>` gives `(memory, agent:<id>)`. A feed
  item `{ seq, topic, entityId, op }` (stored form) matches an entry topic when the collections are
  equal and the entry topic has no `entityId` or the same one. A topic that does not parse is a
  programming error: a dev-build assertion, ignored in production. Matching entries become stale;
  stale entries with subscribers refetch after a 50 ms debounce (one refetch per key per window);
  without subscribers they refetch on next mount. `op: 'delete'` on an entity topic sets the
  entity's `get` entries to `ready` with `data: undefined` (the screen shows its not-found state).
- A matching change supersedes pending `runtimes.list`, `runtimes.capabilities`,
  `providers.subscriptionOptions`, `guardrails.enforcement`, `sessions.list` and
  `conversations.list` or `conversations.get` reads. Keep the same 50 ms window for
  subscribers (R4044).
- A loader outside React (`readQuery`) subscribes until its entry holds a current value or a
  final error. It therefore shares the debounce and the retries of the cache. After five
  superseded or retried reads it makes one direct call and uses that answer, so frequent
  changes cannot delay it forever. Report `legacy-unavailable` only for a procedure the Core
  does not serve. Dropping the cache rejects the loader with `rpc.cancelled` (R4095).
- Context usage, knowledge indexing and embedding progress coalesce feed-triggered reads
  for 500 ms per key. An invalidation during a request supersedes the older response.
  Summary rows returned by a save cannot replace the richer detail responses of memory,
  skills, knowledge or artifacts. Commands targeting the same record share a queue.
- Profile edits, photo changes and photo removal share the `profile/usr_local` queue.
  The upload receipt identifies the file. The local user owns the change. A command result
  or a matching feed item supersedes an older in-flight `profile.get`. Keep the latest
  confirmed profile visible while the usual 50 ms debounce coalesces new reads (R446).
- A change that arrives while any query or a next page is on its way makes the entry stale again when
  the answer is there: the answer shows, and the entry is read once more after the debounce (R4745).
  A next page that was asked for with an old cursor is repaired the same way, from page 1.
- Paged queries keep loaded pages; on invalidation, if ≤ 10 pages are loaded, all are refetched in
  order; otherwise the entry resets to page 1 and keeps the scroll anchor's id (L27).
- High-frequency data (token deltas, terminal bytes, live mood, status samples) never goes through
  the cache; it comes from streams into stores (§5.7).
- A failed paged query retries through its own `refetch` callback (R391). The page and
  the retry share one subscriber and one cache key.
- `useResource` stays as a deprecated wrapper for adapters during migration. The ratchet counts
  literal occurrences of `useResource(` in production sources. The initial M1 freeze found 95
  in 66 files. M3 left 53 in 42 files. The M4 agent integration left 51 in 40 files (R389)
  and the chat integration left 50 in 39 files (R442). M5 moved six integration reads to query hooks, leaving
  44 occurrences in 35 files (R1140). One occurrence is a documentation example in
  `services/use-resource.ts`. That left 43 actual calls in 34 files. M6 Code screens reduced the count to 21 literal
  occurrences in 16 files. After the status bar switched project, host and terminal data
  to the Core, 18 occurrences remain in those 16 files, including the same documentation
  example (R2393). M8 left 13 in 12 files (R4505).
  Keep the recorded limit equal to the observed literal count after a migration.
  The glob excludes test files and must find source files even when the count reaches zero.

### 5.7 Streams in the renderer

`mcp.authFlow`, `mcp.runtimeJob` and `integrations.connectFlow` replay the
operation from the Core. A frame cursor is for acknowledgement only. On reconnect
or when a listener returns during the ten-second grace period, open from the
original operation id without an `after` field. Do not store sign-in events to
replay them in the renderer (R747).

- `useStream(path, input, onFrame)` shares one server stream per `(path, stableJson(input))`,
  ref-counted; the stream closes 10 s after the last subscriber leaves (reason: route switches
  re-mount quickly).
- `computer.live` and `computer.takeover.view` carry pictures, and only the newest counts. They close
  at once with their last subscriber, open without `after`, and end with `failed` on a refusal. No
  frame of them enters the query cache or a store (L23 §5.8, AC 37).
- The client keeps the last `cursor` per stream and resumes with it after reconnect (§5.5); 45 s
  without a frame (heartbeats are every 15 s, L01 §5.7) counts as a dead stream and re-opens it.
  A hidden page sets no timer for that; it looks when it is visible again (R5507).
- **Acknowledgement** (core6#3). For every non-status stream the client sends
  `streams.ack { streamId, cursor }` with the last cursor it has applied, at most every 250 ms or
  every 100 frames applied, whichever comes first, and on every `heartbeat` of a visible page (a hidden
  one answers it only while an ack waits, R5680; L01 §5.7 credit rule;
  in the fallback envelope `{ id, t: 'ack', cursor }`). "Applied" means handed to the store or
  xterm, so a window whose main thread is blocked stops acknowledging and the Core sends it
  `lagged` instead of queueing without bound; a failed ack is not retried (the next one supersedes
  it). `status.watch` (latest-value) sends no ack.
- `sessions.events` feeds `chat-store` as per-conversation, per-message slices; the message being
  streamed lives in its own slice so token deltas re-render only that message (L27). Text deltas
  are appended in `requestAnimationFrame` batches (≤ 1 render per frame per message).
- `agents.live` feeds `shared/agents/live-store`; `status.watch` feeds the status bar; terminal
  output is written straight to xterm and never into React state.

A new Code viewport during the grace period needs a full terminal screen or log. Restart
the shared stream from its initial position for that viewer, clearing the previous display
before replay. A reconnect with the same viewer resumes at its last applied cursor.
Explanations replay from their operation id without an `after` parameter (R2889).

### 5.8 Boot and first paint

1. Before React mounts: read `koda.boot` and apply theme class, `lang`, density, font size and
   reduced motion (L26 §2.4). Missing key → system defaults. The theme, the frame (`data-frame`) and
   `lang` are set by `first-paint.js`, a script in the head, because the browser draws an empty page
   before the app runs (L27 B4). It also tells main the look of the window (ADR 0211).
2. Create the transport (§5.1) and call `system.boot` (L01 §3.3) — one round trip that returns
   `hello`, `settings`, `onboarding`, `status`, `profile` and the first sidebar pages. Each part is
   written with `seedCache` under its own query key (`settings.all`, `onboarding.status`,
   `status.snapshot`, `profile.get`, `agents.list`, `conversations.list`).
3. Rewrite `koda.boot` if the Core values differ (the Core wins).
4. Run the `localStorage` migration (§5.10) without blocking the first paint.
5. Route: `onboarding.firstRun` → `#/welcome`, else the `landingPage` setting.

Until step 2 resolves the shell renders with skeletons; no feature issues its own request before
the boot result is seeded (the cache returns the in-flight boot promise for those six keys).

### 5.9 Store table (all 32 Zustand files)

Remote image permissions use the shared query cache (`media.listHosts` on `vault`, R203).
A click or a proxy failure belongs to the mounted image only. Neither is a persistent
preference. An image in a clean session may use the Core's current HTTPS grant. A missing
grant, unknown taint or a tainted session requires a click.

Class: **UI** = in-memory view state, stays in Zustand; **Device** = device preference
(`localStorage` or a device-scope setting); **Core** = Core data, replaced by the cache and
commands; **Mixed** = split as described. Milestone = when the Core-backed part migrates.

| #   | File (under `src/renderer/src/`)                                        | Class                    | Becomes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Milestone            |
| --- | ----------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | `app/shell/use-history-nav.ts`                                          | UI                       | unchanged (back/forward stack)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —                    |
| 2   | `design-system/primitives/toast-store.ts`                               | UI                       | unchanged; sink for command errors (§5.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | M1 (done, `f5adf81`) |
| 3   | `features/agents/artifacts/viewer/viewer-store.ts`                      | UI                       | unchanged; content from `artifacts.content`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M4 (done)            |
| 4   | `features/agents/editor/SaveBar.tsx` (uses `useStore`)                  | UI                       | Save calls `agents.update` with the `rev` the edit started from; conflict shows "Changed elsewhere" with Reload / Overwrite in the bar only (`conflictNotice: false`, no second toast)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | M1 (done, `906ca6d`) |
| 5   | `features/agents/editor/SectionNav.tsx` (uses `useStore`)               | UI                       | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                    |
| 6   | `features/agents/store/draft-context.tsx`                               | UI                       | unchanged (per-editor store provider)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | —                    |
| 7   | `features/agents/store/draft-store.ts`                                  | UI                       | seeded from `agents.get` (with `rev`); extras `fallbackModelId`, `temperature`, `maxOutputTokens`, `autoCompact` become real fields (L10); create flow saves `agents.saveDraft` after 1 s idle                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | M1 (done, `906ca6d`) |
| 8   | `features/agents/store/agents-store.ts`                                 | Core                     | deleted; `agents.list/get` + `create/update/delete/pause/resume/archive` via `runCommand` with optimistic patches; `paused` derived from `state` (L10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | M1 (done, `906ca6d`) |
| 9   | `features/agents/store/skills-store.ts`                                 | Mixed                    | skills → `skills.list` + commands (L12); `editor`, `editorKey` stay UI; `newSkillId` removed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | M4 (done)            |
| 10  | `features/agents/store/templates-store.ts`                              | Core                     | `agents.templates` + `saveTemplate/renameTemplate/deleteTemplate/restoreTemplate`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M1 (done, `906ca6d`) |
| 11  | `features/automations/store/view-store.ts` (was `automations-store.ts`) | Mixed                    | automations, runs, templates of events, subscriptions and routines → `automations.*`, `routines.*`, `eventSubscriptions.*` (L18) through the query cache; tab, the open dialog and drafts stay UI; the offer of L26 §5.7 is remembered in the window                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | M7 (done)            |
| 12  | `features/automations/store/view-store.ts`                              | UI                       | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                    |
| 13  | `features/chat/store/chat-store.ts`                                     | Mixed                    | messages from `messages.list` + `sessions.events`; `phase` derived from the head run and `queue` = queued runs (L06 §9); send/stop/retry/removeQueued/sendQueued → `sessions.send`, `runs.*`; reactions/delete → `messages.react/delete`; `updateBlock` → the one command L06 §5.11.1 names for the block's id (`toolInputs.answer`, `approvals.answer` (including "Did this happen?"), the L15 elicitation command, `secrets.submitRequested`; core#32, there is no `blocks.answer`); effort and auto-compact → `conversations.update`, control → `conversations.switchModel`, focus → `context.compact` (L07); scripted timers removed; `draft`, `replyTo` stay UI. Delivered (R-b): the streaming text is applied once per animation frame (L27 B6, B7); an answered decision, approval or form is final in the Core (the first answer wins, L06 §5.11.1), so the renderer holds it for the 5-second undo window and sends it when the window closes or the person leaves (R-c: Undo and Edit work again; a Secure Form is sent at once); Undo after Stop in the status bar is `runs.retry`; "Send now" on a queued message is `runs.promote`; Enter queues and ⌘↵ steers (`delivery`); M4 uploads use native grants or byte transfers, and read committed files through `messages.around` (R365); Fork and Rewind are in the message menu (the mock Core serves `conversations.fork` and `sessions.rewind` too, R-c); the header search is `messages.search` | M3 (done)            |
| 14  | `features/code/store/changes-store.ts`                                  | Mixed                    | `diffMode`, `wrap`, `fileView`, `activeWorktree`, commit `messages` stay UI; `staged`, `removed`, `commits`, `flow`, `openedPulls` → `code.sourceControl` + `code.stage/unstage/discard/commit/push/createPull`; notes → `code.listNotes/addNote/deleteNote/sendNotes` (L20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | M6                   |
| 15  | `features/code/store/review-store.ts`                                   | Core                     | `code.merge/setAutoMerge/submitReview/replyThread/resolveThread/requestReview/rerunChecks/cancelPipeline/assignIssue` (L20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M6                   |
| 16  | `features/inbox/store.ts`                                               | Mixed                    | items, read, snoozed → `inbox.list/counts/markRead/markAllRead/snooze/unsnooze`; a decision shows the options of its approval and answers with the chosen one through `approvals.answer` (L09, L25); the answer is held for the undo window of L06 §5.11.1 (clamped to the approval's expiry) and Undo cancels it inside that window only; the actions of an item run their own command (L25 §5.2.1); `filter`, `selectedId`, `showRead` stay UI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | M7 (done)            |
| 17  | `features/integrations/store.ts`                                        | Mixed                    | data and actions → `integrations.*`, `mcp.*` (L16, L15); drawer, connect dialog, log and prefill state stay UI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | M5                   |
| 18  | `features/providers/store.ts`                                           | Mixed                    | data → `providers.*` (L04); `saveKey` → Secure Form (`secrets.createForm` + `secrets.submitRequested`) then `providers.addCredential({ secretFormId })` (L03 §5.4, L04); the key never enters the store, nor does a revealed one (`secrets.reveal`, shown only in the field for 30 s); `tab`, `selectedId`, `addOpen`, `drawerModelId` stay UI, and `authView` (the sign-in method the web mock's demo toggle shows) is UI that a real Core never reads                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | M2 (done)            |
| 19  | `features/reports/lib/reports-store.ts`                                 | Mixed                    | `range`, `filters`, `metric`, `basis`, dialog stay UI; `budgetUsd` → `guardrails.setBudget`, `alerts` → `usage.setAlertRule` (L21, done)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | M8                   |
| 20  | `features/search/store.ts`                                              | Device                   | `recents` stay in `koda.search`; results from L25 search queries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | M1 (done, `cea6d6f`) |
| 21  | `features/settings/lib/settings-store.ts`                               | Core                     | projection of `settings.all` + `settings.set` (L26); `persist` removed, legacy key deleted (§5.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | M1 (done, `f1483b0`) |
| 22  | `features/sidebar/lib/create-dialog-store.ts`                           | UI                       | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                    |
| 23  | `features/sidebar/lib/drag-store.ts`                                    | UI                       | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                    |
| 24  | `features/sidebar/lib/sidebar-store.ts`                                 | Mixed                    | layout stays device-local in `koda.sidebar` v2; conversation `pinned`, `muted` → `conversations.update`, `archived` → `conversations.archive/reopen`, `readOverride` → `conversations.markRead/markUnread` (L06, L25)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | M1 (done, `65ca404`) |
| 25  | `features/tasks/store/tasks-store.ts` (removed)                         | Core                     | `tasks.*` with optimistic moves; `applyTrigger` removed (L17); drafts of a change in `pending-store.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | M7 (done)            |
| 26  | `features/tasks/store/view-store.ts`                                    | UI                       | unchanged (L17: collapsed columns are view state)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | —                    |
| 27  | `features/tasks/store/workflow-store.ts` (removed)                      | Core                     | `workflow.get` + workflow commands (L17)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | M7 (done)            |
| 28  | `shared/agents/live-store.ts`                                           | Core (stream projection) | fed only by `agents.live`; `setAgentLive`/`settleAgent` removed (L06, L10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | M3 (done)            |
| 29  | `shared/git-profiles/store.ts`                                          | Core                     | `code.listGitProfiles` + profile commands; pure rules in `lib.ts` reused by the Core (L20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | M6                   |
| 30  | `shared/layout/layout-store.ts`                                         | Device                   | unchanged, `koda.layout`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                    |
| 31  | `shared/layout/tabs-store.ts`                                           | UI                       | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | —                    |
| 32  | `shared/preferences/preferences-store.ts`                               | Core                     | projection of `settings.all` (device + workspace keys) with `settings.set`; `persist` removed, legacy key deleted; writes `koda.boot`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | M1 (done, `f1483b0`) |

At the M3 integration, 12 rows have completed migration work, including four UI or device
rows. Counting all 14 UI or device rows once and the eight Core or mixed rows delivered so far
gives 22 of 32 accounted for. A device-only store can still display content served in a later
milestone. The call-site count in §5.6 tracks a separate obligation.

The M4 agent integration delivers row 9 through the Core and keeps the artifact
viewer in row 3 UI-only. This accounts for 23 of 32 rows without double counting
device and UI stores (R389).

M5 row 17 reads catalogue, server inventory, grants, activity and account details through
queries. The store holds only drawer, account focus, connection mode, log and dialog state.
For a new server edit, wait for any invalidated detail to refresh before binding
the draft. When a change arrives during an outstanding server read, discard that
reply and fetch the updated detail. A later invalidation preserves an open draft
if the hash stays the same. A different hash requires reopening the editor (R2257).

This accounts for 24 of 32 rows (R1141). Command failures leave the last confirmed grant
in place. Sign-in completion refreshes the account list before offering an agent picker.

M6 row 29 uses `code.listGitProfiles` and the account and project queries directly.
The former store only projects editable fields. Undoing a removal redeems the server's
snapshot token, and undoing a project selection sends the previous explicit id or null.
A Code command invalidates affected projections instead of replacing entities by external
ids. Discard reads overtaken by a feed event and clear a cursor error on a successful
retry (R2880–R2881). For row 14, Changes keeps view preferences, the active checkout and
message drafts in the renderer. Core snapshots and commands own the index, commits, branch
progress, notes and opened pull requests (R2885–R2886). An unlinked checkout uses the shared
open and draft pull request pages. Stop pagination on a matching branch. Create requires
complete, successful reads of both lists (R4043). For row 15, only the preferred merge method
remains in the review store.
Review actions, job status and issue assignments come from Core. This accounts for 27
of 32 rows (R2890–R2892).

Test each Code route and Git profile settings against both capability states on desktop.
An absent procedure produces “Coming soon” without a request. With the procedure present,
a removed project shows the missing-project state and an empty profile list offers creation.
Neither state may substitute demo data (R3297).

Until a row's milestone, its store keeps reading through the legacy adapter: on the web target it
gets mock data as today; on the desktop it gets `unavailable` and the screen shows "Coming soon".
A store's Core-backed part migrates in one change together with its feature's tests.

Load simulator fixtures with imports that work in both the web build and the
Node contract runner. The mock uses the same fixture ID lookup in either
environment. Only the renderer adapter checks the build target. It leaves
IDs unchanged on desktop and PWA (R3310).

### 5.10 `localStorage` migration

Runs once per window load after boot (§5.8 step 4), local principal only (desktop and web-mock;
the PWA has no legacy keys). Settings go through the one Core call of §5.10.1:

| Key                                 | Action                                                                                                                                                                                                                                                                                                                  | On success                                               | On failure                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------- |
| `koda.preferences`, `koda.settings` | imported once through `settings.importLegacy` (R65, §5.10.1), then deleted                                                                                                                                                                                                                                              | keys deleted                                             | keys kept; retried at the next window load (the import is idempotent)       |
| `koda.sidebar` v1                   | for each conversation key: `pinned` → `conversations.update({ pinned: true })`, `muted` → `({ muted: true })`, `archived` → `conversations.archive`, `readOverride` → `markRead`/`markUnread`; ignore ids the Core does not know; repo `pinned`/`archived` flags → `repoFlags`; sections, `expanded`, `unreadOnly` kept | write v2 (zustand `persist` `version: 2` with `migrate`) | commands that fail are dropped (the flag is cosmetic); v2 is written anyway |
| `koda.layout`, `koda.search`        | none                                                                                                                                                                                                                                                                                                                    | —                                                        | —                                                                           |

#### 5.10.1 `settings.importLegacy` (R65)

Before the logic phase the UI kept the user's choices in two zustand `persist` keys. They are
carried over once so nobody who used a UI-phase build loses them.

- **Where the values come from** (core4#14). On the desktop the renderer's own `localStorage`
  (origin `app://koda`, L03 §5.8) never holds the UI-phase keys, so the desktop path is in main:
  at the first boot of a logic build, main enumerates the Electron `Local Storage` leveldb of the
  previous origins under the same `userData` (`file://` and the dev server's
  `http://localhost:*` origins; the leveldb is read with a bundled read-only reader, never
  written), extracts the two keys' JSON values, and answers the Core's bridge call
  `legacy.readUiSettings()` → `{ preferences?: string, settings?: string, origin }` (L01 §3.6).
  The Core checks `settings.legacyImportedAt` before asking main. Safe mode and an existing
  marker skip the call, including on restart. With no marker, the Core calls main during
  settings initialization, parses each value with `JSON.parse` inside a try (an
  invalid value is `invalid`), and runs the import below as the `system` principal with the same
  rules; main deletes nothing from the old leveldb. The web build (mock transport) and a
  development profile whose renderer still sees the keys keep the renderer path: the renderer
  sends what it finds, and deletes the keys after either answer.
- **Read-only snapshot.** The worker follows CURRENT and the live manifest in Local Storage.
  It checks fragment and block checksums, applies table and log sequence numbers, and honors
  tombstones for both user keys and origin metadata. A new metadata write cannot undo a clear.
  Keep the highest origin deletion sequence across tables and logs. Only user keys written
  after that sequence survive (R463). Select the eligible origin with the most
  recent surviving preference write. Never combine data from different origins. A missing or
  unstable file, unsupported encoding, invalid record, link or exceeded bound yields no import.
  Read at most 64 MiB from 256 files, decode at most 128 MiB and 250,000 entries and stop after
  two seconds. Never open Chromium's lock, create files or send other keys to the Core.
  The Electron test compares every original journal, manifest and pointer before the first
  app navigation and after two shutdowns. Chromium may create its own LOG and LOCK when
  opening a session. The reader-only fixture separately checks the entire directory listing.
- **Call.** `settings.importLegacy({ preferences?: unknown, settings?: unknown })` →
  `{ applied: { key, value }[], skipped: { key, reason: 'default' | 'invalid' | 'review' | 'unknown' }[],
alreadyImported: boolean }`; command, local-only (L26 §3 owns the procedure; this section owns
  the mapping). The renderer sends the parsed JSON of each key's `state` as it finds it; the Core
  validates field by field with each target key's Zod schema (L26 §2), never the blob as a whole,
  so one bad field skips only itself (`invalid`).
- **Only real choices.** A `persist` blob holds every field, including untouched defaults, so a
  field is applied only when it differs from the UI-phase default (`settingsDefaults` and the
  preferences `defaults`, frozen in `src/contracts/legacy-settings.ts`) and from the target key's
  current value; otherwise `default`.
- **Idempotent.** The first successful call writes `kernel_meta` `settings.legacyImportedAt`; any
  later call (another window, a retry) applies nothing and returns `alreadyImported: true`, and the
  renderer then deletes the keys. Device-scope keys (D) are written for `local-desktop` on both
  paths (the legacy keys only ever belonged to this machine's window; settings#7), also when main's
  path runs the import as `system`.
- **Nothing that widens power or acts on the OS is applied silently.** `permissionMode` other than
  `ask`/`plan`, a `workspaceFolder` or `worktreePath` other than the default (both decide where
  agents write) are `review`: Settings shows a one-time card "Settings
  from an earlier version" with each such value and **Apply** (an ordinary `settings.set`, with its
  usual validation) or **Dismiss**. `telemetry` is not imported (R65's crash upload is a separate,
  explicit opt-in) and is skipped with reason `unknown`; `storeLocally` has no target (`unknown`).
  General settings shows the previous values per field. Refresh the pending list before
  acting. Apply, reset and dismiss remove only the resolved keys. A refused change stays
  visible until the user dismisses it or explicitly writes another value (R370).

| Legacy field (`koda.preferences`)                                                                                                                        | Target key (L26)                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `theme`, `density`, `locale`, `reduceMotion`, `animateMascots`, `usageDisplay`, `statusBarDetail`, `sendWith`, `fontSize`, `chatWidth`, `activityDetail` | same name                             |
| `notifications.{needsYou, finished, failed, mentions, sounds}`                                                                                           | `notifications.<same>`                |
| `telemetry`                                                                                                                                              | — (never imported; skipped `unknown`) |

| Legacy field (`koda.settings`)                                                     | Target key (L26)                                                                                           |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `landingPage`, `confirmClose`, `keepAwake`, `dateFormat`, `timeFormat`, `timezone` | same name                                                                                                  |
| `launchAtLogin`                                                                    | — (`default`: `true` was the UI-phase default and had no effect; `false` is the current value; settings#6) |
| `permissionMode`, `workspaceFolder`                                                | same name; `review` when wider than the default (above)                                                    |
| `doNotDisturb`, `dndFrom`, `dndTo`                                                 | `notifications.doNotDisturb { enabled, from, to }` (one value; `from`/`to` floored to the hour)            |
| `badge`                                                                            | `notifications.badge`                                                                                      |
| `branchPrefix`, `autoFetch`, `draftPrs`, `coAuthor`                                | `git.<same>`                                                                                               |
| `worktreePath`                                                                     | `git.worktreePath`; `review` when not the default (above)                                                  |
| `shortcutOverrides`                                                                | `shortcuts.overrides`, each entry through `settings.setShortcut`'s checks (conflicts → `invalid`)          |
| `storeLocally`                                                                     | — (`unknown`)                                                                                              |

Sections in v2: built-in sections (`agents`, `channels`, `projects`) list items by default; a
conversation, agent or repo not placed in any section appears in its kind's built-in section; items
whose entity no longer exists are hidden and pruned on the next write. The sidebar is rebuilt from
`agents.list`, `conversations.list` and `code.listRepos` (when available) plus this layout. Before
`koda.sidebar` holds a layout the renderer starts from its own default (`defaultSidebarLayout`):
the three built-in sections, empty, which placement then fills (DMs → `agents`, channels →
`channels`, repos → `projects`; coding sessions stay under their repo). The web build starts from
the fixture layout instead, so the demo keeps its "Launch" section.

Origin note: the desktop renderer moves from `file://` to `app://koda` (L03 §5.8), which has an
empty `localStorage`. The settings keys are therefore read by main from the previous origins'
leveldb (§5.10.1); the cosmetic sidebar migration above serves the web build and development
profiles only.

### 5.11 `domain/` → `src/contracts`

State at the start of M0 implementation (commit `a23007d`): `src/contracts/views/*.ts` holds the
former `domain/*.ts` types (1 463 lines); `src/contracts/index.ts` is `export type * from
'./views'`; `src/renderer/src/domain/index.ts` is `export type * from '@koda/contracts'`; alias
`@koda/contracts` exists in `tsconfig.web.json` paths and `vite.shared.ts`. The 608 renderer imports
of `@/domain` stay as they are, permanently (reason: zero churn, and the re-export can only carry
types).

Remaining layout of `src/contracts/`:

| Path             | Content                                                                                                                                                       | Runtime value? | Who may import values    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------ |
| `index.ts`       | `export type *` of `views`, `entities`, `rpc`, `events`, `errors`                                                                                             | no             | —                        |
| `views/`         | UI DTOs (L00 §4.7)                                                                                                                                            | no             | —                        |
| `entities/`      | normalised row types                                                                                                                                          | no             | —                        |
| `schemas/`       | Zod schemas for entities, views, inputs                                                                                                                       | yes (Zod)      | core, main, tests        |
| `rpc/`           | oRPC contract (`@orpc/contract` + schemas)                                                                                                                    | yes (Zod)      | core, main, tests        |
| `meta.ts`        | `meta: Record<Path, ProcedureMeta>` with the fields of L01 §3.2 (`kind`, `access`, `scope`, `topics(input)`, `sensitive`, `heavy`, `idempotent`, `frozen`, …) | yes, zod-free  | everyone, incl. renderer |
| `errors.ts`      | error code list and `KodaError` type                                                                                                                          | yes, zod-free  | everyone                 |
| `topics.ts`      | topic tables and parser, generated from L01 §5.8 and L00 §4.6                                                                                                 | yes, zod-free  | everyone                 |
| `events.ts`      | domain event names and payload types; schemas in `schemas/events.ts`                                                                                          | types only     | —                        |
| `settings.ts`    | settings registry (L26 §5.1)                                                                                                                                  | yes (Zod)      | core, main, tests        |
| `host-bridge.ts` | main bridge messages (L01 §3.6)                                                                                                                               | yes (Zod)      | core, main               |
| `version.ts`     | `CONTRACT_VERSION`                                                                                                                                            | yes, zod-free  | everyone                 |

A contract test asserts `Object.keys(meta)` equals the set of procedure paths in `rpc/` and that
every `kind`/`access` pair matches.

### 5.12 Configuration changes

| File                        | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tsconfig.core.json` (new)  | extends `tsconfig.base.json`; `lib: ["ES2023"]`, `types: ["node"]`, `exactOptionalPropertyTypes: true`; `paths` `@koda/contracts`, `@koda/contracts/*`; `include: ["src/core", "src/contracts", "test"]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `tsconfig.node.json`        | add the same two `paths` (main imports `host-bridge`, `meta`, `version`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `tsconfig.web.json`         | unchanged (already includes `src/contracts`; `views` must compile under both configs)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `tsconfig.json`             | add reference `./tsconfig.core.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `vite.shared.ts`            | `define: { __KODA_TARGET__: JSON.stringify(process.env.KODA_PWA ? 'pwa' : 'web') }` in `rendererConfig`; alias unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `electron.vite.config.ts`   | `main.build.rollupOptions.input = { index: 'src/main/index.ts', core: 'src/core/host/electron-entry.ts', 'core-cli': 'src/core/host/node-entry.ts' }` → `out/main/core.js` (forked by main with `utilityProcess.fork`); `main.resolve.alias` `@koda/contracts`; `renderer: { ...rendererConfig, define: { __KODA_TARGET__: '"desktop"' } }` (from M1; settings#2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `vite.web.config.ts`        | dev-only plugin `kodaAttach()` serving `/__koda/attach` (§5.1 rule 2); PWA manifest, service worker and `/pair` route when `KODA_PWA=1` (L24)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/renderer/src/env.d.ts` | `declare const __KODA_TARGET__: 'desktop' \| 'web' \| 'pwa'` (`'pwa'` produced from M10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `vitest.config.ts`          | `test.projects`: `web` = today's config (jsdom, root renderer, setup file, `src/**/*.test.{ts,tsx}`, `define __KODA_TARGET__ = 'web'`); `node` = `environment: 'node'`, root repo, `include: ['src/core/**/*.test.ts', 'src/contracts/**/*.test.ts', 'src/main/**/*.test.ts', 'test/contract/**/*.contract.ts']`, alias `@koda/contracts`, `pool: 'forks'` (native `better-sqlite3`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `package.json` scripts      | `typecheck` adds `&& tsc --noEmit -p tsconfig.core.json`; `dev:core` = `electron-vite build --mode development && node scripts/dev-core.mjs`, which creates `.koda-dev-data/` with the marker file `.koda-dev` (L01 §5.13) and runs `out/main/core-cli.js serve --dev-attach --data-dir .koda-dev-data` (the main build gains a third input `core-cli: src/core/host/node-entry.ts`; run it next to `pnpm dev:web` in a second terminal); `test:contract` = `vitest run --project contract` (mock leg); `test:contract:real` = `build`, `build:web`, then `vitest run --project contract-real` (the same suites with `KODA_CONTRACT_REAL=1`: mock and real-Core legs and the bundle checks; CI job `contract`); `contract:top-commands` runs `scripts/contract-top-commands.ts` (L28 §5.4); `build:pwa` = `node scripts/build-pwa.mjs`, which sets `KODA_PWA=1`, builds `vite.web.config.ts` into `out/pwa` and takes another folder as an argument (R4912); `e2e:pwa` runs `e2e/pwa/` against that bundle and a real headless Core |
| `e2e/fixtures.ts`           | new option `transport: 'mock' \| 'attach'` (`attach` runs the web e2e against the dev-attach Core, L28 §5.1; settings#11; the Electron suite of L28 uses its own fixture); keeps `live: 'off'`; adds `seed` option passed as `?seed=`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/preload/index.ts`      | forwards `koda:core-port` from `ipcRenderer` to the page with `window.postMessage` (L01 §3.1); `KodaBridge` (`window.koda`) is `{ platform, requestPort(), quit(), onAnswerFlush(handler) }` (L01 §5.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

ESLint (`eslint.config.js`):

1. A second `boundaries` block for `src/{contracts,core,main,preload}/**` with elements
   `contracts` (`src/contracts/**`), `core-kernel` (`src/core/kernel/**`), `core-api`
   (`src/core/api/**`), `core-module` (`src/core/*`, capture `module`), `main`, `preload`.
   Policies: `contracts` → `contracts`; `core-module` → own module, `core-kernel`, `contracts`, other
   `core-module` only through its `index.ts` or `ports.ts` (`boundaries/entry-point`); `core-api` →
   `core-*`, `contracts`; `main` → `main`, `contracts`; `preload` → `preload`, `contracts` (types).
2. External imports: `src/contracts/**` may import only `zod` and `@orpc/contract`; `src/core/**`
   may not import `electron`, `react`, or anything under `src/renderer` (`no-restricted-imports`).
3. Renderer block: element `contracts` added (`src/contracts/**`, matched through the alias);
   `domain` → `domain`, `contracts`; `services` → `services`, `mocks`, `domain`, `contracts`.
   `@typescript-eslint/no-restricted-imports`: every `@koda/contracts` path is type-only
   (`allowTypeImports: true`) except the Zod-free value-import list `@koda/contracts/meta`,
   `ids`, `code-meta`, `connection-meta`, `integration-summary` (R730), `mcp-settings` (R2182), `context-data-meta`, `errors`, `topics`, `version`, `desktop-ipc`, `legacy-settings`, `shortcuts`, `providers/brands`, `lib/fuzzy`,
   `lib/git-profiles`, `lib/attachment-input`, `lib/form-answer`, `lib/usage-cost`, `security/credential-check`, `security/ip`, `security/media-host`, `security/frame-csp` and
   `security/deep-link` (R213, R429). The ID schemas in `schemas/ids` and
   `schemas/id-schema` remain type-only. The OS handler and renderer accept the three L06 §5.18
   chat targets with an exact conversation id and at most one typed session or message
   selector. Unknown routes never dispatch commands. There is a
   plain ban on `zod`,
   `@orpc/server` and `@koda/contracts/host-bridge`; `@orpc/*` is type-only except the
   `@orpc/client` runtime under `services/transport/**`.
4. `no-restricted-imports` in features keeps banning `@/mocks`. The mock Core is its own
   `boundaries` element (`services/mock-core/**`) that only `services` may depend on, so app,
   shared, feature and entry files, tests included, cannot import it. The rules are tested in
   `test/lint/eslint-rules.test.ts`.
5. ESLint cannot see transitive imports, so CI's bundle check (§10 criterion 1) greps the built
   renderer assets for `ZodError` and the mock sentinel.

The slash menu observes the conversation, tools, skills and agent changes. Skill commands
show the library description, while built-ins carry message keys. The mock mirrors all
public tool definitions and clears memory records and revisions on agent deletion. Empty
memory scopes still invalidate. Shared prefix validation uses the schema-free ID module (R424).

At M6 the local PTY registry supplies zero and an empty port list when idle. A missing
source stays unknown (L22 §5.4). Git tools can take the native catalogue beyond the first
page. Compare every page, including each public input schema, in the real and scripted
clients (R3265).

### 5.13 Blobs on the PWA

`koda-blob://`, `koda-artifact://` and `koda-frame://` do not exist in a browser (L24 §5.12,
edge#23). Components never put a `koda-blob://` ref in `src` directly; they call `useBlobUrl(ref)`.

- Desktop uses the validated protocol URL. The web mock uses the same bounded reader as
  the PWA for uploaded bytes, since the browser cannot resolve a private protocol (R342).
  The shared services expose `readBlob` for downloads and `resolveBlobUrl` for media.
  Chunk replies bypass the query cache. A zero-length reply before the end, a change of
  MIME or total size, and a range larger than requested abort the read. The URL cache
  belongs to the data layer and is cleared on sign-out, replacement or disposal. Locking
  the device also cancels pending reads and discards responses already in flight. A mounted
  `useBlobUrl` hides the old reference while locked and reacquires bytes after unlock.
- PWA: parses `koda-blob://<blb_id>[?d=<derivative>]`, reads the bytes with L14's `blobs.read { blobId,
derivative?, offset, length }` (R43) in chunks of at most 256 KiB, at most 2 blob reads in flight,
  builds a `Blob` with the row's content type and returns `URL.createObjectURL(blob)`.
- Object URLs live in an LRU keyed by `(blobId, derivative)` with a total of 64 MiB; eviction
  calls `URL.revokeObjectURL`. A single blob larger than 64 MiB is not cached: images show their
  placeholder, files are offered as a download that streams the chunks to a `Blob` once.
- HTML artifacts and `mcp-app` blocks render on the PWA through one component, `SrcdocFrame`
  (`src/renderer/src/components/frames/`), per L24 §5.12, L15 §5.13 and L14 §5.9:
  1. The HTML bytes are read with `blobs.read` through the same chunked reader (for an HTML
     artifact, the one self-contained document `artifacts.content { purpose: 'viewer' }` returns
     to a device, `{ kind: 'page', blobId, omitted }` of L14 §5.9, with "Some files of this page
     open only on your computer" shown when `omitted` is not empty; for an `mcp-app` block, the
     block's stored resource blob); nothing is fetched from the relay or any other origin (R51). An `mcp-app` block renders
     only while the setting `labs.mcpApps` is on (L15 §5.13); otherwise the text result and the
     notice key `mcp.app_available_off` show.
  2. The document = a first element `<meta http-equiv="Content-Security-Policy" content="…">` whose
     content is exactly L03's exported string (`frameCsp(domains)` for an `mcp-app` block, with the
     domains the resource declared and the user allowed for that server; `ARTIFACT_CSP` for an
     HTML artifact; L03 §5.10), then, for an `mcp-app` block, L15's WebRTC-removal bootstrap, then
     the stored HTML unchanged. The renderer never builds or edits a policy text itself. On the phone
     the list of domains is always empty and the card says so (R4921).
  3. The app of the phone gives the document to the static `frame.html` of its shell, whose script
     puts it into a frame of its own (`HostedFrame`, L24 §5.12, R4920); dev attach in a browser uses
     `srcdoc`. `sandbox="allow-scripts"` exactly, on both frames: no `allow-same-origin`, `allow-top-navigation`,
     `allow-popups`, `allow-forms`, `allow-modals` or `allow-downloads`, so the frame has an opaque
     origin and reaches neither the PWA's storage, keys and IndexedDB nor its window.
  4. The parent accepts `postMessage` only from that iframe's `contentWindow`, checks each
     message (≤ 256 KiB) against L15's bridge message shapes (the Core validates the resulting
     call again, §7) and answers others with JSON-RPC `-32601`; a
     `tools/call` becomes `mcp.appToolCall` with a one-use `gestureToken` issued for a click or key
     press inside the frame in the last 5 s (L15 §5.13); a link request goes through the PWA's link
     confirmation. HTML artifacts get no bridge.
  5. "Open on your computer" stays available on both; `frame-src 'none'` of `frame.html`
     refuses a navigation of the document itself.
- The cache is in memory only and is cleared on sign-out, on `unpaired`, and on a `dataEpoch`
  change.

## 6. Failure and recovery

| Failure                                         | User sees                                             | Recovery                                                                                                                                                    |
| ----------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core restarts (desktop)                         | "Reconnecting…" after 1 s                             | new port; hello; feed resume or resync (§5.5)                                                                                                               |
| Core stays down (supervisor `failed`, L01 §4.1) | main's crash screen (L01)                             | user restarts or opens logs                                                                                                                                 |
| WebSocket drops (PWA, dev attach)               | banner after 1 s                                      | backoff reconnect; resume                                                                                                                                   |
| Feed position pruned                            | brief skeletons on refetched screens                  | resync refetch (§5.5 step 4)                                                                                                                                |
| Data set replaced (wipe, restore, import)       | window reloads to `#/`                                | `instanceId` / `dataEpoch` check (§5.5)                                                                                                                     |
| Computer asleep, Koda quit or offline (PWA)     | "Last seen <time>", read-only cache, actions disabled | reconnect with backoff when the computer is back (§4.1)                                                                                                     |
| PWA shell older or newer than the Core          | one automatic reload                                  | new service worker activated before any call (§4.1)                                                                                                         |
| Blob read fails or is out of scope (PWA)        | the image or file placeholder with Retry              | retry on click (§5.13)                                                                                                                                      |
| Command fails                                   | value snaps back, toast with the error's message      | user retries; a sent command whose connection dropped stays pending (`unconfirmed`) until the link returns, then is resent once with the same key (§4.2)    |
| Edit conflict (`db.conflict`)                   | "Changed elsewhere" with Reload / Overwrite           | Reload refetches; Overwrite resends with the new `rev`                                                                                                      |
| Query fails 4 times                             | the screen's error state with Retry                   | manual retry                                                                                                                                                |
| Procedure not built yet (desktop)               | "Coming soon" empty state                             | ships in its milestone                                                                                                                                      |
| Contract mismatch                               | blocking screen / "Update Koda on this device"        | update                                                                                                                                                      |
| Sidebar v1 flag command fails                   | that conversation loses the flag (cosmetic)           | none; v2 is written anyway                                                                                                                                  |
| A page throws while it renders                  | "This page stopped working" in the place of the page  | the frame stays; Try again renders the page anew, Reload loads the window, another page opens as usual; a throw of the frame shows the same for all (R5735) |
| Mock Core throws (bug)                          | error state                                           | test failure in CI (`?fail` is the only intended failure)                                                                                                   |

## 7. Security

- The renderer never receives secret values: secret fields arrive as `SecretRef` + hint and are
  write-only (L03 §5.3); `runCommand` marks `sensitive` procedures (from `meta`) so their inputs
  are never kept in pending patches, toasts or error details, and are sent without an
  `idempotencyKey` and never resent automatically (§5.4 rule 1; the Core stores nothing for them,
  L01 §5.10).
- Port acceptance checks `event.source` and `event.origin` (§5.1 rule 3); a page that is not
  `app://koda` never receives a Core port.
- The mock Core cannot ship in desktop or PWA bundles (sentinel check); the dev-attach token is
  served only by the Vite dev server, only to same-origin requests with a loopback `Host`, and
  never placed in a URL; the Core checks `Origin` and allows one connection (L01 §5.13, core#45).
- PWA object URLs are revoked on eviction and on sign-out; blob bytes are never written to the
  service-worker cache or `localStorage` (§5.13).
- Server- or model-supplied HTML runs on the PWA only inside the opaque-origin frame of `frame.html` with
  `sandbox="allow-scripts"`, a policy without a network and L03's exported CSP as its first element
  (§5.13).
- Zod and the oRPC contract runtime are excluded from renderer bundles (ESLint + bundle grep), so
  the renderer cannot accidentally become a validator of record; the Core validates every input
  (L01 §5.10).
- `localStorage` holds only presentation data (§2.3); it is cleared by wipe and by PWA sign-out.

## 8. Performance

| Budget                             | Target                                              | Technique                                                    |
| ---------------------------------- | --------------------------------------------------- | ------------------------------------------------------------ |
| Boot to first paint with Core data | one RPC after Core ready; total per L27 B3          | `system.boot` bundle, `koda.boot` before mount, seeded cache |
| Feed item → refetch issued         | ≤ 50 ms debounce + request                          | per-key coalescing                                           |
| Concurrent refetches on resync     | ≤ 6                                                 | priority by recent use                                       |
| Token delta → paint                | ≤ 1 frame                                           | per-message slice, rAF batching                              |
| Optimistic patch visible           | same frame as the action                            | synchronous cache patch before the call                      |
| Cache memory                       | ≤ 500 entries, released entries dropped after 5 min | LRU + GC                                                     |
| Mock Core reply (latency 0)        | ≤ 5 ms p95 for list queries over the default seed   | in-memory tables, structured clone                           |

## 9. UI mapping

The desktop integrations page, agent tools editor and settings summary
read the capabilities of the active connection. Test both an older Core
without those procedures and a current Core that serves the lists. Neither
path may consult the legacy fixtures or leave a pending loader (R767).

Connection UI state holds only navigation and in-progress flow references.
MCP review, transitions and logs use their own data-layer calls. Client
registration uses the authorization flow ID,
which can differ from the outer account connection flow (R762).

**Account connection forms (R3820–R3822).** Read `integrations.connectMethods`
for the selected entry and mode only when the connection can start and track a
flow. A missing procedure or unavailable method does not authorize a fallback
request. While disconnected, remove the input controls and show connection
status. Recreate a clean form on return. Require the local Secure Form procedures
for credential fields. Only nonsecret choices may enter local component state.
In particular, send PostgreSQL TLS, timeout and an explicit destination
acknowledgement in `startConnect` alongside a Secure Form ID. Use the refreshed
account for the completed flow and render its transport observations (L16 §9).
If that read fails, offer to retry the read. Keep the old transport details hidden
and do not submit credentials again.

| UI                                                     | Source / change                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every screen using `useResource(() => services.x.y())` | unchanged until its row in §5.9 migrates; then `useQuery('x.y', input)`                                                                                                                                                                                                                                                                                                             |
| Shell                                                  | new "Reconnecting…" banner (`common.core_reconnecting`); "Coming soon" empty state (`common.coming_soon`) for unavailable procedures                                                                                                                                                                                                                                                |
| PWA                                                    | "Last seen <time>" banner (`common.core_last_seen`), disabled actions while unreachable, lock screen in `locked`, unpaired screen; images and attachments through `useBlobUrl`                                                                                                                                                                                                      |
| Agent editor, task detail, automation editor           | "Changed elsewhere" notice (`common.changed_elsewhere`) with Reload / Overwrite                                                                                                                                                                                                                                                                                                     |
| Settings rows                                          | saved tick and rollback per L26 §4.2                                                                                                                                                                                                                                                                                                                                                |
| Sidebar                                                | rows from `agents.list`, `conversations.list`, `code.listRepos`; layout from `koda.sidebar` v2                                                                                                                                                                                                                                                                                      |
| Chat transcript                                        | paged `messages.list` + `sessions.events` slices (L06, L27)                                                                                                                                                                                                                                                                                                                         |
| `src/renderer/src/app/activity/*`                      | removed at M3; simulator lives in `services/mock-core/simulator/`                                                                                                                                                                                                                                                                                                                   |
| `features/chat/lib/canned-replies.ts`                  | moves to `services/mock-core/simulator/replies.ts` at M3                                                                                                                                                                                                                                                                                                                            |
| View types                                             | additions requested by owners, applied in `src/contracts/views` with their milestone: `Agent` (L10 §11), `MemoryEntry` (L11), `Skill` (L12), `KnowledgeItem` (L13), `MessageAttachment.url`, `ArtifactContent` image `src`, `Artifact.currentVersion` (L14), `FormField.kind: 'secret'`, `koda-blob://` sources (L08), `User.avatarUrl`, `Shortcut.context/scope`, `labelKey` (L26) |

## 10. Acceptance criteria

Every criterion runs on `linux-ci` (Vitest `web`/`node` projects or the web e2e) unless tagged
otherwise (core#42).

1. The desktop renderer bundle (from M1) and the PWA bundle (from M10) contain no
   `KODA_MOCK_CORE_SENTINEL` and no `ZodError`; the web bundle contains the sentinel and no
   `ZodError`. A desktop build loaded without the preload stays in `reconnecting` and issues no
   query to a mock (settings#2).
2. The contract suite (`test/contract/*.contract.ts`) passes against the mock Core wrapped in the
   validating client and against a real Core: same output shapes, error codes and feed topics for
   every procedure in `mock-core/implemented.ts` (L28 §5.4); a procedure outside that list is
   absent from the mock's `capabilities`, and a web e2e call to it fails the coverage check.
3. With the web target and no parameters, the transport is `mock`; with `?core=ws://x` the
   transport is still `mock` (only `?core=attach` selects `ws`); the desktop target ignores `?core`.
4. A port message from an origin other than `app://koda`, or with `event.source !== window`, is
   ignored; a port with a lower `coreEpoch` than the current one is closed.
5. Closing the current port rejects in-flight calls with `core.unavailable`, and a call issued
   while no port is open resolves after a new port arrives (DynamicLink).
6. Two components calling `useQuery('agents.get', { id })` produce one request; unmounting both and
   remounting within 5 min shows cached data and refetches if stale. A frame URL
   remains bound to its version while mounted and must be renewed after its own
   ten-minute lifetime on remount. Opening a second viewer after eleven minutes
   obtains a fresh snapshot and preserves the first viewer's edits (L14 §5.9).
7. A feed item `{ topic: 'agents', entityId: 'agt_1', op: 'upsert' }` refetches mounted
   `agents.list` and `agents.get({ id: 'agt_1' })` once within 100 ms, and not `agents.get` of
   another id.
8. A command returning `changeSeq = 10` for `agt_1` causes feed items with `seq ≤ 10` for `agt_1`
   to be ignored and an item with `seq = 11` to refetch.
9. `runCommand` with a failing command restores the exact previous cache value and shows one toast
   with the translated `error.message.key`; a `rpc.invalid_input` error shows no toast.
10. A retryable command interrupted by a port close is resent once after reconnect with the same
    `idempotencyKey`, and the Core applies it once. A command whose port closes after it was sent,
    with the reconnect taking 8 s, shows no failure toast, is resent once with the same
    `idempotencyKey` after hello and ends `confirmed` with the Core having applied it once (desktop
    and PWA; settings#1). The same holds when the Core restarted after committing the command: the
    resend returns the earlier boot's stored result (L01 §5.10) and nothing is applied twice.
11. Two commands on the same entity run in call order; the second starts only after the first is
    confirmed or rolled back.
12. After a simulated Core restart with the feed position still held, only ordinary queries
    with matching feed items refetch. Client-bound page grants must be issued again on demand
    (§5.5). Already loaded pages keep their documents through a reconnect to
    the same data set. With the position pruned (`resync`), every mounted query is refetched with at
    most 6 in flight.
13. A `hello` with a different `instanceId`, or the same `instanceId` and a different `dataEpoch`,
    clears the cache, discards pending commands without resending them, and navigates to `#/`.
14. The "Reconnecting…" banner is not shown for a reconnect that completes in < 1 s and is shown
    for one that takes 1.5 s (`?fail=core` in the web e2e).
15. On the desktop target and on the mock, a query whose procedure is absent from `capabilities`
    renders the "Coming soon" state and issues no request.
16. Renderer path (web build, mock transport): with `koda.preferences` and `koda.settings` present,
    the first load after boot makes exactly
    one `settings.importLegacy` call carrying both and no other `settings.*` command, then deletes
    both keys (R65); with neither present it makes no call.
17. `koda.sidebar` v1 with a pinned, a muted, an archived and a read-overridden conversation
    produces the matching four commands once and a v2 value without those flags.
18. With `?live=off`, the mock Core emits no `agents.live` change for 10 s of fake time; with
    `?live=on`, it emits at least one.
19. In the mock Core, `sessions.send` produces `run.started`, at least one text delta, a block
    snapshot and `run.completed`, and `chat-store` ends with the reply text and `phase = 'idle'`.
20. The `useResource(` call-site count never exceeds the recorded baseline (ratchet test).
21. ESLint fails on: a renderer value import from `@koda/contracts/rpc`; any renderer import of
    `zod`; an `electron` import under `src/core`; a core module importing another module's
    internal file; a `src/contracts` file importing outside `src/contracts` except `zod` and
    `@orpc/contract`.
22. `pnpm typecheck` checks `tsconfig.core.json` (a deliberate `exactOptionalPropertyTypes`
    violation in a fixture under `src/core` fails it).
23. `pnpm test` runs both Vitest projects; a `src/core` test runs in the `node` environment
    (`typeof window === 'undefined'`), a renderer test in `jsdom`.
24. `Object.keys(meta)` equals the procedure paths of the oRPC contract.
25. The matcher, fed `{ topic: 'memory', entityId: 'agent:agt_1' }`, marks stale an entry with
    topic `memory:agent:agt_1` and the collection entry `memory`, and not `memory:agent:agt_2` or
    `memory:workspace`; `{ topic: 'terminals', entityId: 'trm_1' }` matches `terminal:trm_1`; every
    `meta[path].topics` output in the contract parses with `@koda/contracts/topics`.
26. The `kodaAttach` plugin answers `/__koda/attach` with 403 when `Sec-Fetch-Site` is `cross-site`
    or missing, or when `Host` is not loopback, and with the token read from `dev-attach.token`
    otherwise.
27. PWA (`useBlobUrl` with a fake `blobs.read`): a 600 KiB image is read in 3 chunks of ≤ 256 KiB
    and yields one object URL; loading images totalling 70 MiB evicts the least recently used and
    revokes its URL; sign-out revokes all.
28. PWA with the connection `reconnecting`: `runCommand` rejects at once with `core.unavailable`,
    applies no patch and queues nothing; the "Last seen" banner shows `lastSeenAt`.
29. PWA whose shell `buildId` differs from the handshake's `coreBuildId` activates the waiting
    service worker and reloads before issuing any call (shared with L24 criterion 26).
30. A call failing `remote.verification_required` moves the connection to `locked`; a successful
    `remote.verify` returns it to `ready` without a reload.
31. `settings.importLegacy` with `koda.preferences` holding `theme: 'light'` and `koda.settings`
    holding `branchPrefix: 'feat/'`, `badge: true` (the old default) and
    `permissionMode: 'full-access'` applies `theme` and `git.branchPrefix`, skips `badge` as
    `default`, returns `permissionMode` as `review` without changing it, and writes
    `settings.legacyImportedAt`; a second call applies nothing and returns `alreadyImported`; the
    renderer deletes both keys after either answer; a field of the wrong type is `invalid` and
    the rest still apply; `telemetry: true` is never applied; `worktreePath: '~/wt'` is returned
    as `review` and not applied; `launchAtLogin: true` is skipped with reason `default`
    (settings#6).
32. `[linux-ci]` Electron, fixture `userData` (core4#14): a `userData` whose `Local Storage`
    leveldb holds the `file://` origin's `koda.preferences` (`theme: 'light'`) and `koda.settings`
    (`permissionMode: 'full-access'`) yields, after the first boot of the logic build with no
    renderer involvement, `theme` applied and `permissionMode` in the review card; the leveldb is
    unchanged and a second boot imports nothing; `settings.all` called by `local-desktop` returns
    `theme: 'light'` in `device` (settings#7).
33. PWA `SrcdocFrame` (jsdom, fake `blobs.read`): for an HTML artifact and for an `mcp-app` block
    the iframe is `frame.html` and its `sandbox` is exactly `allow-scripts`; it gets its document only
    after its own window said that it is ready; the first element of the document is a CSP meta
    whose content equals `ARTIFACT_CSP` and `frameCsp([])` respectively, and an app with approved
    domains says that its network works on the computer only (imported from
    `src/contracts/security/frame-csp.ts`); a `postMessage` from another window is ignored; a
    `tools/call` without a gesture in the last 5 s is not sent; with `labs.mcpApps` off the block
    shows the notice and no blob is read.
34. Stalled window (core6#3), on the mock and on a real Core over `MessagePort` and WebSocket: the
    client sends `streams.ack` within 250 ms or 100 applied frames and, while visible, on each
    heartbeat; with
    `sessions.events` subscribed and the store's apply step blocked (no ack), the Core sends no more
    than 2 000 items or 1 MiB past the last acknowledged cursor, then `lagged`; after unblocking,
    the client re-subscribes from `resumeAfter` within 100 ms and the message text is complete.
35. Sensitive commands (storage#1): `runCommand` for `vault.unlock` and `secrets.set` sends no
    `idempotencyKey`; when the port closes after sending and a new port arrives, it is not resent,
    the entry is rolled back and refetched and one toast shows; a non-sensitive command in the same
    window is resent once.
36. An `unconfirmed` command followed by a `hello` with a different `dataEpoch` ends `rolled-back`
    without a toast and the window reloads to `#/`; a restore or an import changes `dataEpoch` and
    not `instanceId`, and both trigger the reload (storage#14).
37. The 33rd command queued on one entity rejects locally with `rpc.rate_limited`, a code listed
    in §3 (settings#16).

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied in the closing pass: L24 §11 (PWA renderers for HTML artifacts and `mcp-app` blocks,
§5.13). The requests this document made of L28 (contract suite on `mock-core/implemented.ts`, the
validating wrapper, bundle checks, ratchet baseline), L29 (renderer bundle checks, `out/main/core.js`,
`scripts/dev-core.mjs`, `.koda-dev-data/`) and L26 (`settings.importLegacy`,
`settings.legacyImportedAt`) are satisfied there and were removed. Open:

- Round 6, answered: L01 §3.6 lists the bridge call `legacy.readUiSettings`; L29 §5.2 lists the
  read-only leveldb reader as a production dependency of main (coordinator: `package.json`); §5.13
  reads L14 §5.9's device page document.
- Round 8 (final fix round): settings#1 (`unconfirmed` state, §4.1, §4.2, §5.5, §6, §10 #10),
  settings#2 (`__KODA_TARGET__` from M1, §5.1, §5.12, §10 #1), settings#6/#7 (§5.10.1, §10 #31,
  #32), settings#11 (§5.12), settings#13 (§5.2), settings#16 (§3, §5.3, §5.9), core6#3 (§5.7
  acknowledgement, §10 #34), storage#1 (§5.4 rule 1, §10 #35), storage#14 (§4.1, §10 #36),
  code-remote#6 (§4.1 `locked` row follows L24 §5.9's per-device `verifiedUntil`). Requests: L01
  §3.3 `streams.ack` (applied there); L28 §5.1 names the `attach` e2e fixture value; L26 §10 #22
  drops `launchAtLogin` from the `review` list (settings#6, owned by L26).
- **Standing rule** (every owner document whose procedure has a `topics` function): list it in
  `meta.ts` so cache invalidation works; a query without topics is refreshed only on resync.

### Contracts (coordinator, at the owning milestone)

- Root `AGENTS.md`: `pnpm test:contract` and `pnpm dev:core` are new commands (M1).
- The frozen UI-phase defaults in `src/contracts/legacy-settings.ts` (M1).
- `src/contracts/security/frame-csp.ts` (L03 §5.10), imported by `SrcdocFrame` (M4; PWA at M10).
- Dev/test-only inputs of the dev-attach Vite plugin: `KODA_ATTACH_PORT` (default 7317) and
  `KODA_DATA_DIR` (§5.1 rule 2), set per Playwright worker by L28 §5.1's real-Core web suite.
