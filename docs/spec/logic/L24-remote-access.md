# L24 — Remote access: paired devices (inbound)

## 1. Purpose and scope

Covers controlling this Koda from a phone or another computer's browser: the remote server that
lives in the Core, the five ways it can be reached (this computer, Tailscale, a tunnel, the local
network, a self-hosted relay), how each is protected (TLS, Origin/Host allow-list, no CORS), pairing
by QR code, devices with static keys, scopes, expiry and revocation, optional on-device biometric
confirmation, rate limits, application-layer encryption and exactly what it protects, the blind
relay (`packages/relay`) with one complete working scenario, the per-procedure remote policy,
approvals answered from devices, delivery of blobs and push notifications to devices, and the
threat model.

Not covered: the RPC contract, dispatcher and change feed (L01), the authorisation engine,
approval kinds, `answerableBy` and expiry (L09; this document supplies the device principal, the
policy tags and the device-side confirmation), the mode cap and approval expiry of device-started
runs (L09 §5.1, §5.14: attended, capped at `auto-edit`, R47), the vault and Secure Forms (L03), when a needs-you item escalates to a device (L25 §5.11;
this document only delivers the push), the chunked blob read `blobs.read` and blob access rules
(L14, R43), the PWA transport and caches (L30),
inbound webhooks (L18's listener, a separate server; this document only carries them through the
relay's opt-in ingress, §5.8.1), outbound SSH hosts (L24b).

Screens served: **new** Settings section "Remote access" (switch, reach mode, address, devices,
relay, keep awake), the pairing dialog with QR code, the remote PWA (the same renderer bundle with
the `ws` transport, L30), approval `decision` blocks and inbox items answered from a device.

## 2. Data model

### 2.1 `remote_devices`

| Column                  | Type    | Null | Default    | Notes                                                                                                                                         |
| ----------------------- | ------- | ---- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | TEXT    | no   | —          | PK, `dev_`                                                                                                                                    |
| `name`                  | TEXT    | no   | —          | user-editable, 1–60 chars, from the device's report ("Pixel 9 · Chrome")                                                                      |
| `platform`              | TEXT    | no   | —          | `ios` \| `android` \| `macos` \| `windows` \| `linux` \| `other`                                                                              |
| `public_key`            | BLOB    | no   | —          | device static X25519 public key, 32 bytes; unique index                                                                                       |
| `origin`                | TEXT    | no   | —          | the origin the device paired through (`https://…`); §5.2                                                                                      |
| `scopes`                | TEXT    | no   | —          | JSON array, §5.6                                                                                                                              |
| `state`                 | TEXT    | no   | `'active'` | `active` \| `expired` \| `revoked`, §4.3                                                                                                      |
| `notifications`         | INTEGER | no   | 1          | bool; per-device push switch (L25 §5.11 pushes only when 1)                                                                                   |
| `confirm_on_device`     | INTEGER | no   | 0          | bool; on-device biometric confirmation, §5.9; set only by the desktop                                                                         |
| `webauthn_cred_id`      | BLOB    | yes  | NULL       | platform credential id; set only during pairing or in a desktop-opened window (§5.9, R53)                                                     |
| `webauthn_public_key`   | BLOB    | yes  | NULL       | COSE public key of that credential                                                                                                            |
| `webauthn_sign_count`   | INTEGER | no   | 0          | last seen signature counter                                                                                                                   |
| `webauthn_window_until` | INTEGER | yes  | NULL       | end of a one-use registration window opened at the desktop (§5.9); NULL = closed                                                              |
| `paired_at`             | INTEGER | no   | —          |                                                                                                                                               |
| `host_id`               | TEXT    | yes  | NULL       | the autonomous host whose own room the device joined (R4482); NULL for this computer                                                          |
| `expires_at`            | INTEGER | no   | —          | the end the person chose: `now + days` (1–365), or 8 640 000 000 000 000, the last moment a date can name, for one that never ends (ADR 0203) |
| `last_seen_at`          | INTEGER | yes  | NULL       |                                                                                                                                               |
| `last_source`           | TEXT    | yes  | NULL       | last client address, or `relay`, or `tunnel`; only the last value kept                                                                        |
| `revoked_at`            | INTEGER | yes  | NULL       |                                                                                                                                               |

There is no bearer token: the device's static key, proven in the Noise handshake (§5.5) on every
connection, is the credential. Revocation and expiry act on the key.

### 2.2 `remote_pairings`

| Column               | Type    | Null | Default  | Notes                                                                                |
| -------------------- | ------- | ---- | -------- | ------------------------------------------------------------------------------------ |
| `id`                 | TEXT    | no   | —        | PK, `pai_`                                                                           |
| `token_hash`         | BLOB    | no   | —        | SHA-256 of the one-time pairing token; unique                                        |
| `scopes`             | TEXT    | no   | —        | JSON array chosen at start                                                           |
| `expires_in_days`    | INTEGER | yes  | NULL     | device lifetime to grant, 1–365; NULL: it has no end                                 |
| `state`              | TEXT    | no   | `'open'` | §4.2                                                                                 |
| `claimed_public_key` | BLOB    | yes  | NULL     | device key presented on claim                                                        |
| `claimed_name`       | TEXT    | yes  | NULL     |                                                                                      |
| `claimed_platform`   | TEXT    | yes  | NULL     |                                                                                      |
| `sas`                | TEXT    | yes  | NULL     | 6-digit short authentication string, §5.4                                            |
| `webauthn_json`      | TEXT    | yes  | NULL     | credential registered during pairing (§5.4 step 3); copied to the device on approval |
| `device_id`          | TEXT    | yes  | NULL     | FK `remote_devices.id`, set on approval                                              |
| `host_id`            | TEXT    | yes  | NULL     | the host the device pairs with (R4482); NULL for this computer                       |
| `created_at`         | INTEGER | no   | —        |                                                                                      |
| `expires_at`         | INTEGER | no   | —        | `created_at + 5 min`                                                                 |

Rows older than 24 h are deleted by the daily job.

### 2.3 `remote_push_subscriptions`

| Column       | Type    | Null | Default | Notes                                         |
| ------------ | ------- | ---- | ------- | --------------------------------------------- |
| `device_id`  | TEXT    | no   | —       | PK, FK `remote_devices.id` ON DELETE CASCADE  |
| `endpoint`   | TEXT    | no   | —       | Web Push endpoint URL, `https:` only (§5.10)  |
| `p256dh`     | BLOB    | no   | —       | subscription key, 65 bytes (§5.10)            |
| `auth`       | BLOB    | no   | —       | subscription secret, 16 bytes (§5.10)         |
| `created_at` | INTEGER | no   | —       |                                               |
| `last_ok_at` | INTEGER | yes  | NULL    |                                               |
| `fail_count` | INTEGER | no   | 0       | 410/404 from the push service deletes the row |

### 2.4 `remote_blocks`

In-memory counters are authoritative for rate limits; blocks are persisted so a restart does not
lift them.

| Column    | Type    | Null | Default | Notes                                                       |
| --------- | ------- | ---- | ------- | ----------------------------------------------------------- |
| `subject` | TEXT    | no   | —       | PK; `src:<address>` or `pairing` (global); never a loopback |
| `until`   | INTEGER | no   | —       |                                                             |
| `reason`  | TEXT    | no   | —       | `handshake_failures` \| `pairing_failures`                  |

**In-memory state (never persisted, round 8).** Per device: `verifiedUntil` (§5.9) and the
remote-input grants `(deviceId, terminalId, until)` of §3.4. Both are lost on a Core restart, which
therefore starts every opt-in device locked and ends every grant.

### 2.5 Vault entries (L03)

`remote.core_static_key` (X25519 private key, generated on first enable), `remote.tls_key`
(`lan` mode), `remote.vapid_private_key` (Web Push), `remote.relay_room_key` (32 random bytes,
`relay` mode).

### 2.6 Settings keys

The keys this module reads are declared, with type, default and range, only in the L26 registry
(L26 §5.1, R42): `remote.enabled`, `remote.reach` (§5.1), `remote.port`, `remote.publicOrigin`,
`remote.tunnelClientHeader` (§5.7), `remote.relay.url` (§5.8), `remote.keepAwake` (§5.11) and
`remote.deviceLifetimeDays` (§5.4). Escalation timing (`notifications.escalateAfterMinutes`,
`notifications.idleSeconds`) is not a remote setting: L25 §5.11 owns when to escalate; this module
only delivers (§5.10).

## 3. Contract

### 3.1 Procedures

| Name                                       | Shape                                | Input → Output                                                                                                                                                            | Principal                                                                                                      | Errors                                                                                                                                                      |
| ------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `remote.status`                            | query                                | `{}` → `{ enabled, state, reach, urls: string[], tls: {fingerprint?, expiresAt?}, relay?: {url, roomId?, state}, connections, vapidPublicKey? }`                          | remote-allowed (`read`)                                                                                        | —                                                                                                                                                           |
| `remote.configure`                         | command                              | partial settings §2.6 → status                                                                                                                                            | local-only                                                                                                     | `remote.tls_required`, `remote.port_in_use`, `remote.tailscale_unavailable`, `remote.invalid_origin`, `remote.relay_unreachable`, `remote.room_not_allowed` |
| `remote.enable` / `remote.disable`         | command                              | `{}` → status                                                                                                                                                             | local-only                                                                                                     | as above                                                                                                                                                    |
| `remote.pairing.start`                     | command                              | `{ scopes, expiresInDays? }` → `{ pairingId, qr: string, url, expiresAt }`                                                                                                | local-only                                                                                                     | `remote.disabled`, `remote.pairing_locked`                                                                                                                  |
| `remote.pairing.claim`                     | command (over the encrypted channel) | `{ token, name, platform }` → `{ pairingId, sas }`; the device key is the handshake's static key                                                                          | `pairing` pseudo-principal, only this procedure, `remote.pairing.registerWebauthn` and `remote.pairing.result` | `remote.pairing_invalid`, `remote.pairing_expired`, `remote.rate_limited`                                                                                   |
| `remote.pairing.approve`                   | command                              | `{ pairingId, sasConfirmed: true, scopes, expiresInDays }` → `DeviceView`                                                                                                 | local-only                                                                                                     | `remote.pairing_invalid`                                                                                                                                    |
| `remote.pairing.reject`                    | command                              | `{ pairingId }` → `{ ok }`                                                                                                                                                | local-only                                                                                                     | —                                                                                                                                                           |
| `remote.pairing.result`                    | stream                               | `{ pairingId }` → `{ state, deviceId? }`; resumable from any connection proving the claimed key                                                                           | `pairing`                                                                                                      | —                                                                                                                                                           |
| `remote.devices.list`                      | query                                | `{}` → `DeviceView[]`                                                                                                                                                     | remote-allowed (`manage`)                                                                                      | —                                                                                                                                                           |
| `remote.devices.update`                    | command                              | `{ id, name?, scopes?, notifications?, confirmOnDevice? }` → view                                                                                                         | local-only; a device may set its own `notifications`                                                           | `remote.device_not_found`, `remote.webauthn_missing`                                                                                                        |
| `remote.devices.renew`                     | command                              | `{ id, days? }` → view (`expires_at = now + days`, state `active`; `days: null` takes the end away, and without `days` the default of `remote.deviceLifetimeDays` counts) | local-only                                                                                                     | `remote.device_not_found`, `remote.device_revoked`                                                                                                          |
| `remote.devices.revoke`                    | command                              | `{ id }` → `{ ok }`                                                                                                                                                       | local-only; a device may revoke **itself** remotely                                                            | `remote.device_not_found`                                                                                                                                   |
| `remote.devices.registerWebauthn`          | command                              | `{ credentialId, publicKey (COSE), clientDataJSON, attestationObject }` → `{ ok }` (for the calling device)                                                               | remote-allowed (self) only while its desktop-opened window is open and no credential is set (§5.9, R53)        | `remote.webauthn_invalid`, `remote.webauthn_exists`, `remote.webauthn_not_allowed`                                                                          |
| `remote.pairing.registerWebauthn`          | command (over the encrypted channel) | same input → `{ ok }`; stored on the pairing until approval                                                                                                               | `pairing`, after claim and before approval                                                                     | `remote.webauthn_invalid`, `remote.pairing_invalid`                                                                                                         |
| `remote.devices.allowWebauthnRegistration` | command                              | `{ id }` → view; opens a one-use 5-min window for that device (§5.9)                                                                                                      | local-only                                                                                                     | `remote.device_not_found`, `remote.webauthn_exists`                                                                                                         |
| `remote.devices.clearWebauthn`             | command                              | `{ id }` → view; deletes the credential and sets `confirm_on_device = 0`                                                                                                  | local-only                                                                                                     | `remote.device_not_found`                                                                                                                                   |
| `remote.verify`                            | command                              | `{ challengeId, assertion }` → `{ ok, verifiedUntil }` (§5.9)                                                                                                             | remote-allowed (self, `confirm_on_device = 1`)                                                                 | `remote.verification_failed`, `remote.desktop_confirm_only`                                                                                                 |
| `remote.push.subscribe`                    | command                              | `{ endpoint, p256dh, auth }` → `{ ok }`; checks of §5.10                                                                                                                  | remote-allowed (self)                                                                                          | `remote.push_invalid`                                                                                                                                       |
| `remote.push.unsubscribe`                  | command                              | `{}` → `{ ok }`                                                                                                                                                           | remote-allowed (self)                                                                                          | —                                                                                                                                                           |
| `remote.push.test`                         | command                              | `{ deviceId }` → `{ delivered: boolean }`                                                                                                                                 | local-only                                                                                                     | —                                                                                                                                                           |
| `remote.endInputGrant`                     | command                              | `{ terminalId, deviceId? }` → `{ ended: number }`; "Stop remote input" (§3.4); without `deviceId` ends every grant on the terminal                                        | local-only                                                                                                     | —                                                                                                                                                           |

`DeviceView = { id, name, platform, scopes, state, notifications, confirmOnDevice,
webauthnRegistered, pairedAt, lastSeenAt, lastSource, expiresAt, current: boolean }`. `expiresAt` is null for
a device without an end.

Port offered to other modules (`core/remote/ports.ts`): `RemotePush.push({ itemId, titleKey,
titleParams, href }) → { delivered: number }` (L25 calls it; §5.10), `RemoteVerify.check(deviceId,
approvalId, userVerification) → boolean` (L09 calls it, §5.9) and
`RemoteDevices.revokeAll() → { revoked: number }` (used by "Delete all data", L26 §5.6),
`RemoteInput.grantFor(deviceId, terminalId) → { until } | null` and
`RemoteInput.listForTerminal(terminalId) → { deviceId, deviceName, until }[]` (L20 calls them, §3.4),
and `RemoteDevices.sealRestore(currentDb | null, nextDb) → { revoked: number }` (L02 §4.4 sealing
calls it on a restore, §5.13).

### 3.2 Domain events

Emitted: `remote.server_started`, `remote.server_stopped`, `remote.pairing_started`,
`remote.pairing_claimed`, `remote.device_paired`, `remote.device_renewed`,
`remote.device_expired`, `remote.device_revoked` (`{ deviceId, reason: 'user' | 'self' |
'restore' }`, §4.3, §5.13), `remote.handshake_failed` (source, reason), `remote.connection_opened`, `remote.connection_closed`, `remote.push_sent`,
`remote.webauthn_registered` (`{ deviceId, via: 'pairing' | 'desktop' }`) and
`remote.webauthn_cleared` (§5.9). Consumed:
`approval.requested`, `approval.resolved` (to refresh device views), `settings.changed`
(`remote.*`), `network.changed` (from main via L01; rebind in `lan` mode).

### 3.3 Error codes (owned here)

`remote.desktop_confirm_only`, `remote.call_expired`, `remote.call_denied`, `remote.verification_required`,
`remote.verification_failed`, `remote.webauthn_invalid`, `remote.webauthn_missing`,
`remote.webauthn_exists`, `remote.webauthn_not_allowed`, `remote.room_not_allowed` (relay),
`remote.tls_required`, `remote.port_in_use`, `remote.tailscale_unavailable`,
`remote.invalid_origin`, `remote.relay_unreachable`, `remote.disabled`, `remote.pairing_locked`,
`remote.pairing_invalid`, `remote.pairing_expired`, `remote.rate_limited`,
`remote.device_not_found`, `remote.device_revoked`, `remote.push_invalid` (an endpoint that is
not `https:`, a key of the wrong length, or an endpoint the SSRF guard refuses, §5.10).
`remote.verification_required` carries `params: { challengeId, challenge }` (§5.9). A `device:` principal
calling a `local-only` procedure gets L01's `rpc.forbidden` with `params.reason = 'local_only'`
(L01 §5.9; R33 retired `remote.local_only`). Approval expiry, "already answered" and answering an
approval the device may not answer are L09's (`approval.expired`, `approval.already_resolved`,
`approval.forbidden_principal`).

### 3.4 Per-procedure remote policy

Every procedure in `src/contracts/rpc` carries one tag (L00 §4.2). The L01 dispatcher checks it
before the handler runs; the check is table-driven and covered by a matrix test (§10). For a
`device:` principal the refusal is `rpc.forbidden` with `reason: 'local_only'` (L01 §5.9).

| Tag                    | Device behaviour                                                                                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local-only`           | rejected with `rpc.forbidden` (`local_only`) for every `device:` principal, whatever its scopes                                                                                                                                                                                                                       |
| `remote-allowed`       | allowed when the device holds the scope the procedure names (defaults below)                                                                                                                                                                                                                                          |
| `remote-with-approval` | the call is parked: a `remote_call` approval (L09) describing the exact call is created with `answerableBy: 'local-desktop'`. It runs after a "yes" at the desktop, or — only on a device with `confirm_on_device = 1` — after that same device confirms with a fresh biometric assertion (§5.9). Expiry follows L09. |

**Desktop-confirm only.** For `code.createTerminal`, `code.restartTerminal` and `code.writeTerminal` (L20), on-device
confirmation is never offered: the `remote_call` approval is answerable at `local-desktop` only, and
a device answering it gets `remote.desktop_confirm_only` from `approvals.answer` (the assertion
travels there, §5.9; `remote.verify` with a challenge of such an approval gets the same code).
Creating or restarting a terminal requires one approval per call.

**Remote-input grant (round 8).** Allowing a device's `code.writeTerminal` `remote_call` at the
desktop creates an in-memory grant `(deviceId, terminalId)` valid for 8 h; later writes from that
device to that terminal run without parking while the grant lives. The grant ends earlier when the terminal exits or is restarted (L20 §4.3, same `trm_` id, new shell), the last connection of the device closes, the device loses a scope, is revoked or expires (§4.3), the kill switch is engaged, the Core restarts (never persisted, §2.4), or the user chooses "Stop remote input"
on the terminal header (`remote.endInputGrant`), which shows the device name while a grant is live
(L20 `TerminalView.remoteInput`). Nothing else creates or extends a grant; a denied or expired
approval creates none. A run a device starts
is attended for approval expiry and its effective mode is capped at `auto-edit` (L09 §5.1, §5.14;
R47), so no device call runs at `full-access`; selecting `full-access` itself is local-only (L06,
L09).

The [terminal owner](../../adr/0169-terminal-input-grants.md) checks
the live process and device lifetime on dispatch. The eight hours start at
the first desktop authorization. Neither a later write nor another pending
answer extends that interval. A pending answer belongs to one operation.
Stopping input cancels matching requests even when no grant has begun.
A device answer to a desktop-only request leaves the request pending.
Input ends with the last connection because a phone that is put away is no longer in the hand of
the person who asked (R4754). Every write asks again whether the grant holds.

**Default scope per procedure** (a document may name a stricter one for its procedure): queries and
streams `read`, except live computer-use frames (L23) and terminal output (L20), which need
`observe`; session and run commands (send, steer, stop, pause, resume, fork, take over), create,
comment on, start and stop a task, run, test and cancel an automation, and every channel and worker
command `chat`; answering tool approvals, `form` and `decision` blocks and `tasks.resolvePush`
`approve`; every other `remote-allowed` command `manage` (R4119).

Assignments decided here (other documents tag their own procedures; these are binding minimums):

| Never remote (`local-only`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Remote with approval                                                                                                                                                                                                                               | Remote allowed                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| reveal or export a secret; **submitting any Secure Form** (`secrets.submitRequested`, R14); add/replace provider keys and integration credentials; vault backup/restore/re-key; `remote.*` configuration, pairing, device scope, renewal and biometric changes; creating, editing or confirming guardrail rules (including a device's pending "Always allow"); releasing the kill switch (L09); selecting `full-access`; hosts create/update/host-key confirm (L24b); folder trust (L20); Settings → Privacy (export, delete all, clear memory); backup restore; update install; app quit; MCP server create/enable (stdio commands); agent import; desktop computer-use session start (L23) | `code.createTerminal`, `code.restartTerminal`, `code.writeTerminal` (desktop-confirm only); git push, merge, PR close (L20); deleting agents, tasks, automations, conversations; "Run now" on an automation; enabling an integration grant `write` | reading everything else (with the redactions of L22 §3.2 for status); sending messages, steer, stop, pause, resume; answering tool approvals, `form` and `decision` blocks (`approve`); cancelling a Secure Form (`secrets.cancelRequested`); creating tasks; `computer.stop`; live frames and terminal output (`observe`) |

Whether a `device:` principal may message a given agent is decided by that agent's `audience`
(L09 owns the field); this document only guarantees the principal reaching L09 is the device's.

## 4. State machines

### 4.1 Server

| State \ Event | enable             | listening / attached | bind/TLS/relay error | `network.changed` (`lan`) | disable                                | cert renewed           | cert expired |
| ------------- | ------------------ | -------------------- | -------------------- | ------------------------- | -------------------------------------- | ---------------------- | ------------ |
| `off`         | `starting`         | —                    | —                    | —                         | —                                      | —                      | —            |
| `starting`    | —                  | `listening`          | `error`              | —                         | `off`                                  | —                      | —            |
| `listening`   | —                  | —                    | `error`              | `starting` (rebind)       | `stopping`                             | `listening` (hot swap) | `error`      |
| `error`       | `starting` (retry) | —                    | —                    | `starting`                | `off`                                  | —                      | —            |
| `stopping`    | —                  | —                    | —                    | —                         | `off` (after connections close, ≤ 2 s) | —                      | —            |

In `relay` mode `listening` means the Core's outbound socket is attached to the relay (§5.8);
relay disconnects go `listening → error → starting` with the backoff of §6. Triggers:
enable/disable — `local-desktop`; the rest — `system`. On Core boot, `remote.enabled` true →
`starting`.

In `tailscale` mode `error` with a reason of §5.1.1 looks again with the Core clock. It stays `error`
without a change of the state until nothing is in the way, and goes to `starting` then (R5904).

### 4.2 Pairing

| State \ Event         | claim (valid token)                                                   | SAS approved | rejected   | 5 min elapse | claim with bad token      | reconnect with claimed key        |
| --------------------- | --------------------------------------------------------------------- | ------------ | ---------- | ------------ | ------------------------- | --------------------------------- |
| `open`                | `claimed`                                                             | —            | `rejected` | `expired`    | `open` (counts a failure) | —                                 |
| `claimed`             | — (second claim → `remote.pairing_invalid`)                           | `approved`   | `rejected` | `expired`    | —                         | `claimed` (result stream resumes) |
| `approved`            | terminal; the device authenticates with its key as an `active` device |
| `rejected`, `expired` | terminal                                                              |

Claim — the device over the wire (`pairing` principal); approve/reject — `local-desktop` only.
Only one pairing may be `open` or `claimed` at a time; starting another expires the previous. A
phone that sleeps or switches apps during the SAS comparison loses nothing: whether it reconnects
before or after the desktop approves, its static key either resumes the `claimed` result stream or
authenticates it as the new device.

### 4.3 Device

| State \ Event | handshake with its key              | `expires_at` passes | renew (desktop) | revoke (desktop or self) | restore sealing (L02 §4.4 step 7, §5.13) |
| ------------- | ----------------------------------- | ------------------- | --------------- | ------------------------ | ---------------------------------------- |
| `active`      | `active` (`last_seen_at` set)       | `expired`           | `active`        | `revoked`                | `revoked` when §5.13 selects it          |
| `expired`     | told `expired` in the channel, 4401 | —                   | `active`        | `revoked`                | `revoked` when §5.13 selects it          |
| `revoked`     | told `revoked` in the channel, 4401 | —                   | —               | —                        | —                                        |

A device has no end unless the person chose one: `remote.deviceLifetimeDays` is null by default, and the
pairing dialog and the row of a device offer Never, 1, 7, 30, 90 and 365 days (ADR 0203). Such a device ends
only by a revocation. A device that was paired before keeps the end it has until somebody changes it.

Expiry and revoke close the device's open connections within 1 s and end its remote-input grants
(§3.4); revoke also deletes its push subscription. A restore's sealing step revokes a device with no
command (written into `koda.db.next` before the swap; the Core restarts on the restored database,
so no connection of the old database survives); its key is refused at the next handshake. An expired device keeps its key, scopes and subscription (no push is sent to it) so
renewal needs no re-pairing.

### 4.4 Connection

`tcp/tls open → upgraded (Host/Origin checked) → handshaking (Noise IK, ≤ 5 s) → authenticated
(device) | pairing (unknown key, only pairing procedures) → closed`. Any check failure closes with
WebSocket code 4401 (auth) or 4403 (policy) and no detail; too many connections close with 4429. A
device that lost its access hears why inside the encrypted channel, never in the close (R4788, §5.5).

## 5. Rules and limits

### 5.1 Reach modes and binding

- The server runs in the Core (`core/remote`), using `node:https`/`node:http` and `ws`. It never
  runs in main or the renderer. Off by default.

| `remote.reach` | Listener                                                   | Origin the device uses                                              | TLS terminated by                     | Installable PWA, push, biometrics                    |
| -------------- | ---------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| `local`        | `127.0.0.1` and `::1`, plain HTTP                          | `http://localhost:<port>`                                           | none (same machine only, development) | no                                                   |
| `tailscale`    | loopback; `tailscale serve` proxies the tailnet name to it | `https://<machine>.<tailnet>.ts.net`, with a port when 443 is taken | Tailscale (public CA certificate)     | yes                                                  |
| `tunnel`       | loopback; the user's tunnel client connects to it          | `remote.publicOrigin`                                               | the tunnel provider (§7)              | yes                                                  |
| `lan`          | `0.0.0.0`/`::`, HTTPS with a self-signed certificate       | `https://<hostname>.local:<port>`                                   | the Core                              | no (browsers refuse service workers on such origins) |
| `relay`        | none: the Core connects outbound to the relay              | `<remote.relay.url>/r/<roomId>/`                                    | the relay's TLS front (§5.8)          | yes                                                  |

- **Refusal rule:** the server never listens on a non-loopback address without TLS. Only `lan`
  binds a non-loopback address and it always uses TLS. No setting, flag or environment variable
  overrides this; `remote.configure` returns `remote.tls_required` for any input that would.
- `tailscale`: Koda adds a `tailscale serve` mapping from the machine's tailnet HTTPS name to the
  loopback listener when the server starts and removes only that mapping when it stops. §5.1.1 says
  how. What is in the way gives `remote.tailscale_unavailable` with a reason and never with the text
  of the CLI (R4623). A Funnel can also come later (R5313): a request that Tailscale marks with
  `Tailscale-Funnel-Request` gets `403` at once, and each day and each time the network changes Koda
  looks again and goes to `error` with that reason.
- `lan`: the origin and the only certificate SAN are `<hostname>.local`, never an IP address, so
  a DHCP change or a network move does not change the origin, the certificate or the device's
  stored keys. `network.changed` rebinds the listener. Renaming the computer changes the origin:
  devices paired through the old name must pair again (stated in Settings).
- The same server serves the PWA shell (static files of the `pwa` build, L30 §5.12, immutable,
  hashed names) and the WebSocket endpoint `/rpc`. Nothing else is served: no directory listing,
  no source maps in production, `404` for everything else.

#### 5.1.1 The user's Tailscale (ADR 0214)

- **The program.** `tailscale` on the `PATH`, then the places of the installers: on macOS
  `/usr/local/bin`, `/opt/homebrew/bin` and the program inside `Tailscale.app`, on Windows
  `C:\Program Files\Tailscale`. A place that is there and fails does not end the search, and one that
  says `Running` wins (R5900).
- **Its environment** is `PATH`, `LC_ALL`, `HOME`, `USER`, `LOGNAME` and `TMPDIR`, plus
  `TAILSCALE_BE_CLI=true` and `TERM=dumb`. The program of the Mac app is the window and the command line
  in one and reads these to choose. Each command has a limit (5 s for the status, 10 s for the rest), and
  a program that passes it is killed.
- **The address** is the tailnet name with the first of the ports 443, 8443, 9443, 10443 and 11443 at
  which the user serves nothing, on no path and in no terminal. A port other than 443 is a part of the
  origin, the pairing link and the QR code. Koda keeps the port for the next start (R5902).
- **What Koda made** is the key `remote.tailnet` in `kernel_meta`: the name, the port and the target. It
  is written before the mapping is made. A mapping that is exactly this one, or that leads to the
  listener of now, is Koda's and is replaced or removed. Every other one stays (R5903). After each
  `serve` Koda reads the configuration again, because the program also ends well when it did nothing.
- **Certificates.** Without HTTPS in the tailnet, `serve` names a page that turns it on. Its address goes
  into `params.url` when it is one of `login.tailscale.com` or `console.tailscale.com` (R5901). Once the
  mapping exists Koda asks for the certificate with `tailscale cert --cert-file=-`, which writes no key
  anywhere, so that the phone does not wait for it (R5905).

| Reason           | What it means                                         | Looked at again                           |
| ---------------- | ----------------------------------------------------- | ----------------------------------------- |
| `missing`        | no program at any place                               | every 5 s for ten minutes, then each 60 s |
| `not_running`    | a program, and nothing answers it                     | the same                                  |
| `stopped`        | the person turned it off                              | the same                                  |
| `starting`       | it is not ready yet                                   | the same                                  |
| `signed_out`     | no account                                            | the same                                  |
| `needs_approval` | an admin of the tailnet has to approve this computer  | the same                                  |
| `outdated`       | older than 1.52, which brought `serve --bg`           | the same                                  |
| `https_disabled` | the tailnet has no certificates, or the name has none | the same                                  |
| `no_answer`      | the program passed its limit                          | the same                                  |
| `in_use`         | something of the user is at all five ports            | each 60 s                                 |
| `not_allowed`    | this account of the computer may not change Tailscale | each 60 s                                 |
| `failed`         | anything else                                         | each 60 s                                 |
| `funnel`         | the address of Koda is open to the internet           | not by time: the person has to see it     |

- **The switch stays on** for these reasons, also when `remote.enable` or `remote.configure` meets one:
  the state is `error`, and what is missing happens outside of Koda. A look reads the status and changes
  nothing. When nothing is in the way any more Koda opens the address (R5904). "Retry", a change of the
  network and a start try at once, for every reason, and look for a Funnel each time.
- At a start with remote access off or with another way in, Koda removes a mapping that an earlier Core
  left.

### 5.2 Certificates

| Mode        | Certificate                                                                                       | Notes                                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tailscale` | managed by Tailscale for `tailscale serve`, asked for when the address opens (§5.1.1)             | Koda stores no key                                                                                                                                                                            |
| `tunnel`    | the tunnel provider's                                                                             | `publicOrigin` required; the provider serves the shell (§7)                                                                                                                                   |
| `lan`       | ECDSA P-256 leaf generated by the Core, 397 days, SAN `<hostname>.local`; key in the vault (§2.5) | the user compares the SHA-256 fingerprint shown on the QR page and the desktop with the one the browser shows; renewed 30 days before expiry and when its time did not begin yet, hot-swapped |
| `relay`     | the relay operator's (public CA, required, §5.8)                                                  | the relay serves its own bundled shell, never the Core's (§5.8, R51)                                                                                                                          |

A device row's `origin` is the origin it paired through. Changing `remote.reach` or the relay URL
does not delete devices, but a device can only connect through its own origin (its keys live in
that origin's IndexedDB); Settings lists the devices the change strands. The Core holds to it too:
at another origin the key of a paired device is the key of a stranger, because whoever served the
first origin could have read it (§7, R5310). A device of the room of a host (L24b §5.18.1) is known
there by its relay, and the desktop names to the host only those of the relay of now.

### 5.3 Request checks (every HTTP request and WebSocket upgrade)

1. `Host` must equal one of the **allowed hosts** for the current mode: `local` —
   `localhost:<port>`, `127.0.0.1:<port>`, `[::1]:<port>`; `tailscale` — the tailnet name, with its port when that is not 443;
   `tunnel` — the `publicOrigin` host; `lan` — `<hostname>.local:<port>`. Otherwise `421` and the
   connection is closed (DNS-rebinding defence).
2. On upgrade, `Origin` must be present and equal the mode's origin. Otherwise `403`.
3. No CORS: the server never emits `Access-Control-Allow-*`; `OPTIONS` returns `405`.
4. Response headers on every response: `Content-Security-Policy` (the desktop renderer's, L03,
   with `connect-src 'self'`, `manifest-src 'self'` for the web manifest, R4915, and
   `frame-src 'self'` for `frame.html`, which has a policy and an `X-Frame-Options` of its own,
   §5.12),
   `Strict-Transport-Security: max-age=31536000` (TLS origins),
   `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
   `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`,
   `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on `/` and `/pair`.
5. The shell is public code; every API call happens over `/rpc` after the handshake.
6. The order is fixed (R4615): address of the peer, `Host`, method and path, `Origin`, the limit of
   a blocked source (§5.7), handshake, device, scope. Nothing of a later step is read before the
   earlier one passed. The last four answer after the upgrade, with 4401 or a refusal of the API
   (R4786). In every mode except `lan` a peer that is not loopback is cut without an answer.

The Core takes the files of the shell from the folder `pwa` of its resources and reads them once,
when the first phone asks (R4912). `/` and `/pair` are both `index.html`. Without the folder the
server runs, and a phone finds nothing at a direct address.

The relay applies the same headers and the same `Origin` check to the files and sockets it serves
for a room (§5.8).

### 5.4 Pairing by QR

1. Desktop `remote.pairing.start` → 32-byte random token; QR encodes
   `<origin>/pair#v=1&t=<token b64url>&k=<core X25519 pub b64url>&f=<cert sha256, lan only>`.
   The fragment never reaches the server, the relay or any proxy log.
2. The device opens the URL, generates its static X25519 key pair (`@noble/curves`), stores the
   private key in IndexedDB wrapped by a non-extractable AES-GCM `CryptoKey` (and asks the browser once
   it is paired not to clean that storage away, `navigator.storage.persist`), connects to `/rpc`
   and runs the handshake (§5.5) with the Core key from the QR — a man in the middle that
   substituted its own key fails here.
3. The device calls `remote.pairing.claim`. The Core verifies the token hash, stores the
   handshake's static key as `claimed_public_key` and computes the digits:
   the first 8 bytes of HKDF-SHA256 (handshake hash, no salt, info `koda-sas`) as a big-endian
   number modulo 1 000 000, with leading zeros. `packages/noise` has the one function for both.
   Optionally, while the SAS is shown, the PWA offers "Use Face ID / fingerprint to confirm
   actions" and registers a platform credential with `remote.pairing.registerWebauthn` (§5.9); it
   is stored on the pairing row and becomes the device's only when the desktop approves.
   The device computes the digits as well and goes on only when the Core names the same ones (R4897).
   It takes the code out of its address bar as soon as it has read it.
4. Both screens show the SAS. The desktop dialog shows device name, platform, source and the scopes
   to grant — `read` and `chat` checked, `approve`, `manage` and `observe` unchecked — and the
   lifetime (default `remote.deviceLifetimeDays`, which is Never).
   The user confirms the digits match → `approve`.
5. The Core creates the device with `public_key = claimed_public_key`. Nothing is sent back except
   the state change on `remote.pairing.result`; from then on the device's key authenticates it.
6. The pairing token is single-use; a second claim, an expired token or a token hash mismatch
   fails.

### 5.5 Application-layer encryption

- Handshake: `Noise_IK_25519_ChaChaPoly_SHA256` (Noise Protocol Framework, revision 34), built from
  `@noble/curves` X25519, `@noble/ciphers` ChaCha20-Poly1305 and `@noble/hashes` SHA-256. The
  implementation runs the published Noise test vectors (the `cacophony` vector set) for this
  pattern in CI. The prologue is `koda-remote-v1` plus the origin, so a handshake cannot be
  replayed across origins.
- The device is the initiator and knows the Core's static key (from the QR). The Core learns the
  device's static key from message 1 and looks it up in `remote_devices.public_key` (`active` →
  device principal; matching an open or claimed pairing's key → `pairing` principal; unknown key →
  `pairing` principal limited to `remote.pairing.claim`, or 4401 while no pairing is open).
- The key in message 1 proves nothing yet: a recorded message 1 can be sent again. The Core treats
  the peer as the device or as the claimed phone only after its first transport message arrived
  (R4614). Until then the connection has no device slot, no access to the API and a limit of 5 s, so
  a device sends something at once, for example the first call of the shell.
- **What a refused device hears (R4788).** Before the first transport message every refusal is 4401
  without a reason, so nobody who recorded a message 1 learns more than that its key is or was one of
  a device: the key of an `expired` or `revoked` device gets the same message 2 as an active one, and
  after 5 s the same close. When its first transport message proves the key, the Core sends one more
  text in the channel, `{"refused":"expired"}` or `{"refused":"revoked"}`, and closes with 4401. A
  device that is connected when it is revoked or expires gets the same text before the close. No
  message of the API has the field `refused` without an `i` (`RefusedTextSchema` in the contracts), and an app takes this text out before
  its API client, which throws on it. A close carries no reason, because a
  tunnel or a relay can read and write it. An app wipes its keys only after the text. A 4401 without
  it says nothing, and the app tries again later.
- The handshake's message 2 payload carries `{ coreBuildId, contractVersion }` so a PWA with an
  older shell updates itself before calling anything (§6). It never says that a key was refused.
- Transport: Noise transport messages (≤ 65 535 bytes each, nonces implicit and strictly
  increasing per direction); a failed decryption — which includes a replayed, reordered or
  modified message — closes the connection. RPC messages up to the L01 limit (4 MiB) are split
  into transport messages with a continuation flag. Each direction calls Noise `Rekey()` after
  every 2^20 messages.
- The same encryption runs on every connection — local, Tailscale, tunnel, LAN or relay — so there
  is one code path.
- **What it protects:** confidentiality and integrity of RPC traffic against the relay operator's
  logs and memory, the tunnel provider's passive logging, and any network hop between TLS
  termination and the Core. **What it does not protect:** whoever serves the PWA shell (the Core,
  a tunnel provider, the relay) can ship modified JavaScript that reads keys. TLS on the shell is
  therefore mandatory and the residual risk is stated in Settings for `tunnel` and `relay` (§7).

### 5.6 Device scopes

| Scope     | Grants                                                                                                                                                                                        |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read`    | all `remote-allowed` queries and streams except those needing `observe`                                                                                                                       |
| `chat`    | send, steer, stop, pause, resume, fork, take-over done, create, comment on, start and stop tasks, run, test and cancel automations, channel and worker commands (R4119), cancel a Secure Form |
| `approve` | answer tool approvals (L09 `answerableBy: 'any'`), `form` and `decision` blocks, a held task push (`tasks.resolvePush`); never Secure Forms (local-only, R14)                                 |
| `manage`  | `remote-allowed` commands that create or edit agents and automations, edit tasks, settings rows that are not `local-only`                                                                     |
| `observe` | live computer-use frames (L23), terminal output streams (L20)                                                                                                                                 |

Defaults at pairing: `read`, `chat`. A device without `approve` sees approvals read-only with
"Answer on your computer". A device can never create, edit or confirm guardrail rules or release the
kill switch (L09), whatever its scopes. A device without `chat` has a note in the place of the
composer, "This phone may only read", before anybody types (R5567). The app reads its scopes from its
own row (R4911). Until it has read them once it shows the composer, and the Core refuses the message.

### 5.7 Rate limits and lockout

The **source** of a connection is its peer address, except: a loopback peer is never counted or
blocked; in `tunnel` mode the source is the value of `remote.tunnelClientHeader` when set (read only
when the peer is loopback, otherwise ignored) and none when unset; in `tailscale` mode there is no
source (the tailnet is the boundary); in `relay` mode all streams are one
source, `relay`, because the relay tells no address (R4894).

| Subject                                                       | Limit                                    | On exceed                                                                                         |
| ------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Pairing claims per source (or per relay stream)               | 5 / min                                  | `remote.rate_limited`                                                                             |
| Failed pairing claims, global                                 | 20 / hour                                | all pairing disabled (`remote.pairing_locked`) until the user starts a new pairing on the desktop |
| Handshakes with an unknown, expired or revoked key per source | 10 / 10 min                              | source blocked 15 min (`remote_blocks`) for everybody but active devices                          |
| Same, per relay room                                          | 30 / 10 min                              | the source `relay` is blocked for 15 min in the same way. A new pairing on the desktop ends it    |
| First messages per blocked source                             | 20 / s, burst 40                         | closed with 4401, unread                                                                          |
| Same, per relay room                                          | 100 / s, burst 200                       | closed with 4401, unread                                                                          |
| Channels of a pairing that claimed nothing                    | 8 total, 3 per source                    | the oldest of the busiest source closes with 4429                                                 |
| Concurrent connections, total                                 | 8                                        | new connection refused (4429)                                                                     |
| Concurrent connections of one device                          | 3                                        | the oldest closes with 4429: after a tunnel or a lift it is a dead socket (R5312)                 |
| Inbound transport messages per connection                     | 50 / s sustained, burst 200              | connection closed                                                                                 |
| RPC message size                                              | 4 MiB (L01); blob chunks 256 KiB (§5.12) | connection closed                                                                                 |
| Unauthenticated connection lifetime                           | 5 s                                      | closed                                                                                            |
| Relay device sockets per room (enforced by the relay, §5.8)   | 4 verified + 4 unverified                | unverified: closed after 5 s, the oldest evicted by a new one; a 5th verified stream is closed    |
| New device sockets per address (enforced by the relay, §5.8)  | 20 / s in a room                         | closed with 4429, and the Core never hears of them                                                |

A connection that nobody knows yet waits in the room of its step, for 5 s in all from the TCP
connection on (R4785). No step can push out one of a later step.

| Room       | Who                                                          | Places | Per source | Kept at least |
| ---------- | ------------------------------------------------------------ | ------ | ---------- | ------------- |
| `silent`   | TCP and TLS, before a valid upgrade                          | 64     | 32         | —             |
| `upgraded` | a WebSocket before message 1, or a phone that did not claim  | 256    | 64         | 1 s           |
| `named`    | message 1 named a device or the phone that claimed, unproven | 256    | 64         | 1 s           |

A new connection without a place takes the one of the oldest: of its own source when that has its
share, else of the source that holds the most. While the oldest did not have its time, the new one is
cut instead. In the modes without a source everybody is one source and may use the whole room. So a
phone that has its WebSocket is never cut in its first second, whatever others open.

An IPv6 source is its `/64`. All link-local addresses (`fe80::/10` of one network card, and
`169.254.0.0/16`) are one source each, because everybody on the link can take any of them (R4787). The
counters hold at most 1,024 sources (R4617).

**A block is for strangers (R4786).** A blocked source may still open a WebSocket. Its first messages
are read at a bounded rate, and only the key of an `active` device goes on. Everybody else gets 4401
without a word: also a phone that wants to pair, and an expired or revoked one. Nothing is counted
or written while the block lasts. The limits of a pairing do not change.

**Over a relay (R4894)** the Core cannot tell the addresses of the devices apart, so the relay does
the part that needs them. The rooms above are for sockets that come to this computer, and a stream of
a relay has no place in them. Its room is the pool of four strangers at the relay (§5.8), where the
oldest socket of the busiest address goes. The Core reads 100 first messages a second from a blocked
relay, and the relay lets one address open 20 device sockets a second. So one address, or two or three,
can take neither the places nor the reading time that a paired phone needs. Counters, blocks and rates
belong to one source each, so what comes over a relay changes nothing for a phone on a direct way, and
the other way round.

What this does not solve:

- Somebody who shares the source of a phone can keep that phone out for as long as they go on, with
  more than 20 first messages in a second while the source is blocked, or with more than 64
  WebSockets in a second. On a LAN that is everybody with the same IPv6 prefix. They can also keep a
  new phone from pairing over that prefix.
- In `tailscale` mode, and in `tunnel` mode without a header, the same holds for anybody who opens
  more than 256 WebSockets in a second.
- Before its WebSocket a phone can be pushed out by 32 new sockets of its source, or 64 of all, within
  the milliseconds of its TLS handshake.
- Somebody on a LAN who takes many IPv4 addresses or announces many IPv6 prefixes has a budget with
  each of them.
- Over a relay somebody with four addresses or more can push a phone out of the pool of strangers before
  the Core knows it, for as long as they go on. Behind a proxy that does not name its client one
  address is enough. Strangers can also keep a new phone from pairing over the relay: after a new
  pairing begins, 30 bad handshakes block it again.
- From a blocked source a recorded message 1 of an active device gets an answer and every other one
  does not, so there it still tells whether the device is active.

A device that is connected is never touched by any of this.

| WebSocket code | Meaning                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------- |
| 4401           | refused, with no reason. An owner of a key hears `refused` in the channel before (§5.5)   |
| 4403           | policy                                                                                    |
| 4429           | too many connections, or more messages than the limit, or pushed out of a pairing         |
| 1012           | the server stops or moves, or a scope was removed. The device connects again              |
| 1013           | the device does not read: more than 16 MiB wait for it                                    |
| 1009           | a message above the limit that could not be answered with `rpc.payload_too_large` (R4618) |
| 1000           | the pairing ended                                                                         |

Lockout never applies to a known device key: a paired device on a blocked network address connects
within the limit for first messages, and a device key is never suspended by failures of other parties.

A phone that pairs is no client in the sense of L01 §3.5 until it is a device: `client.connected` and
`client.disconnected` are not written for the principal `pairing`, because anybody who saw a code can
open one channel after the other (R4790). `remote.pairing_claimed` and `remote.device_paired` say
what a pairing did.

### 5.8 The relay (`packages/relay`) — the supported scenario

**Scenario.** Koda runs at home behind NAT with no Tailscale and no tunnel account. The user runs
the relay on a machine with a public name and a public-CA certificate (a small VPS), sets
`remote.reach = relay` and `remote.relay.url = https://relay.example.org`, pairs a phone by QR, and
from then on chats, answers approvals and receives push notifications from anywhere.

- **Package.** A standalone Node 24 service, MIT, a file of each release of Koda and an
  image on `ghcr.io` (L29 §5.7), and not yet a package of npm (R5483). `pnpm build:relay` makes it: one JavaScript file with `ws` in it, the shell, the
  licences and a `Dockerfile`, with nothing to install. It writes no file, and the image starts it
  with Node's `--permission`, which refuses a write (R4896). Options: `--port`, `--tls-cert`/`--tls-key` (serves HTTPS itself), or
  `--behind-proxy` (binds `127.0.0.1` only and expects a TLS reverse proxy in front). It refuses to
  start on a non-loopback address without TLS. The README has the settings of Caddy and nginx, and a
  test runs those very lines with the image (R5484). `--host` names the address, and `SIGHUP` reads the
  certificate again. **Allowed rooms (edge3#18):** the relay serves only
  the room ids it was started with (`--room <roomId>`, repeatable, ≤ 100; the desktop's relay setup
  prints the exact command with this Core's room id). An id that begins with a dash is read as an id
  (R5740). A Core attaching with a key whose room id is
  not listed gets close code 4403 (`remote.room_not_allowed` in the Core's status), and any request
  for an unlisted `/r/<roomId>/` gets `403`. Strangers can neither create rooms nor exhaust
  room or socket slots.
- **Setup.** `remote.status` has `relay: { url, roomId?, state }` while an address is set, also before
  the relay is used (`state: 'off'`). The owner of the relay needs the room id for `--room` before
  the first connection can work, so it is told without one. It is absent until the vault was open
  once, because the key of the room is made there (R4892).
- **The Core's side.** The Core dials the relay through the proxy of the user and checks its
  certificate like any other; there is no switch for a private one. It waits 10 s for the
  connection and 10 s for `attached`, and connects again after 60 s without a sign of life, and
  sooner when the network comes back or the computer wakes. When the user turns the relay on, the
  first failure is the answer. After a start of the Core it goes on trying and shows why.
- **Room.** `roomKey = base64url(HMAC-SHA-256(remote.relay_room_key, <origin of the relay>))` and
  `roomId = base64url(SHA-256(roomKey))` (43 chars each). The relay reads the room key, so each relay
  has one of its own: one that the user left, or whose address was typed by mistake, can open nothing
  at the next one, and going back to a relay gives the same room again (R5310). A new address
  therefore needs its own `--room`. A relay has no path: `remote.configure` refuses one with
  `remote.invalid_origin` (R5312). The room id appears in URLs and is not a secret. The Core attaches with `WS /v1/core` and proves the room by sending the
  room key over TLS in its first message; the relay hashes it and keeps the room while the socket
  lives. A second valid core attachment replaces the first (Core restart). An attacker who learns
  the room id can neither attach as the Core (no key) nor complete a handshake with a device (no
  Core static key, §5.5).
- **Shell (R51).** The relay never serves JavaScript or HTML supplied by a Core. The PWA shell is
  one static `pwa` bundle shipped **inside the relay release** (same version as the Koda release
  that built it), identical for every room. The relay serves it at `/r/<roomId>/…` with the
  headers of §5.3 (`403` for an unlisted room, R4891); the service worker scope is `/r/<roomId>/`. The
  relay only forwards encrypted frames; a Core sends no files to it. The files are in `shell/` next
  to the program, with `shell.json`: the SHA-256 of each one. They are read once at the start, only
  the listed ones, and the relay does not start when one is missing or different (R4896).
- **Storage per room.** All rooms share the relay's origin, so the shell stores the device's wrapped
  static key, its `CryptoKey` and its push subscription in IndexedDB under a key namespaced by
  room id (`koda:<roomId>:…`). Because every page on the origin is the relay's own shell, no
  Core-supplied script can read another room's keys; the residual is the relay operator (§7).
- **Version skew.** The shell checks the handshake's `contractVersion` (L01): a different major shows
  "Update the relay" (relay older) or "Update Koda on your computer" (Core older) instead of
  connecting; a minor difference works, with features the older side lacks hidden.
- **Traffic.** `WS /r/<roomId>/rpc` is a device socket. Frames from a device go to the core socket
  tagged with a relay-assigned stream id; frames from the core carry the stream id. The relay
  forwards Noise transport messages it cannot read, forge or replay (§5.5); it can drop or delay
  them and see timing and sizes.
- **Verified and unverified streams (edge5#7).** The room id is not a secret, so a slot cap applied
  before any handshake could be held by strangers. The Core sends the control frame
  `{ type: 'stream-verified', streamId }` on the core socket once that stream's Noise handshake
  (§5.5) completes with an `active` device key, and also for the stream whose static key equals the
  `claimed_public_key` of the one `claimed` pairing (its token was proven, §5.4): at most one such
  pairing stream at a time (a newer one replaces it), and it counts in the verified pool, so the
  device keeps its socket while the user compares the SAS or answers the biometric prompt. The relay keeps two pools per room: **verified**
  streams (≤ 4; the cap that bounds a room's paired traffic) and **unverified** streams (≤ 4, each
  closed by the relay 5 s after it opened unless the Core verified it; when the pool is full a new
  socket evicts the oldest unverified one of the address that holds the most, so a flood from one
  address pushes itself out, R4890; one address may open 20 sockets a second in a room, and one more
  is closed with 4429 before the Core hears of it, R4894). A stream moves from the unverified to the verified pool
  only on `stream-verified`; when four verified streams are already live, the relay closes that
  stream instead. Strangers who know the room id can therefore occupy only the unverified
  pool, and each of their sockets lives at most 5 s or until a newer socket evicts it, so a paired
  device always gets a slot within one eviction. The Core's own 5 s unauthenticated lifetime (§5.7)
  still applies on its side.
- **Close codes.** `RELAY_CLOSE` in `packages/relay/src/protocol.ts`. 1012: come back (the relay
  stops, the Core is away, nobody proved a key in time). 1013: the other end does not read. 4429:
  too many. 4400: a frame that does not read or another version. Only a Core hears 4403 (the relay
  was not started with the room of its key, L24's "403" for an attachment) and 4409 (the same key
  attached again). A person who knows only the room id gets none of these two.
- **Limits.** Frames ≤ 65 535 bytes + 16 bytes of header; 100 frames/s per device socket: the relay
  reads no more from a faster one until the second is over. A device may leave 16 MiB unread and a
  stranger 256 KiB (1013); above 1 MiB that waits for the Core the relay reads no device until it
  is sent. A socket on `/v1/core` proves its room within 5 s, and 16 of them may wait. A device
  socket gets `503` instead of an upgrade while no Core is attached (R4893). Pings every
  25 s, idle close 60 s. The relay stores nothing on disk and logs only counts and errors, never
  payloads or room keys.
- **Push** works because the shell has a public-CA origin with a service worker; the Core sends Web
  Push directly to the push service (§5.10), not through the relay.
- **Webhooks** are carried only through the opt-in ingress of §5.8.1; without it the relay forwards
  only this room's encrypted RPC and serves only its own shell.

#### 5.8.1 Relay webhook ingress (R69, opt-in)

For a user without a tunnel, the relay can receive vendor webhooks for L18 (setting
`automations.relayWebhooks`, off by default, local-only; the switch shows
`automations.relay_webhooks_risk`: the relay operator can read webhook bodies in transit).

- **Announce.** The Core includes `ingress: true` in its `WS /v1/core` attach message only while the
  setting is on; the relay keeps that flag with the room and drops it when the core socket closes.
  Turning the setting off re-sends the attach message without it. With the flag the Core sends
  `ingressPaths: string[]`, the lowercase hex `SHA-256` of each live ingress path (the `<path>` of
  the grammar below, without the `/w/<roomId>/` prefix), at attach and again, as a control frame
  `{ type: 'ingress-paths', ingressPaths }`, whenever L18 creates or removes a webhook token or
  subscription token (edge4#14). The relay keeps the set in memory with the room (≤ 1 000 entries;
  a larger list is refused and ingress stays off for that room) and drops it with the core socket.
  The relay therefore learns how many paths exist but not the tokens.
- **Path grammar (the single definition; L18 §5.5 quotes it).** `POST /w/<roomId>/<path>` where
  `<roomId>` is the room id of §5.8 and `<path>` is exactly `hooks/<token>` or `events/<token>`,
  `<token>` = 43 characters of base64url without padding (32 random bytes, L18 §2), no query
  string, no trailing slash, no percent-encoding. Anything else is `404`.
- **Endpoint.** Checks run in this order, each answering before anything later is counted:
  (1) method not `POST` → `405`; (2) path not matching the grammar, or an unlisted room → `404`;
  (3) a listed room whose Core is not attached → `503` with `Retry-After: 60` for every
  grammar-valid path (the relay holds no flag or path set then), not forwarded, at most 30 such
  answers per second per room (beyond that the connection is closed without an answer), so the
  vendor retries later instead of disabling the hook; (4) room without `ingress`, or
  `SHA-256(<path>)` not in the room's announced set → `404` (not forwarded, not counted against any
  limit, logged only as a count); (5) over a limit (below) → `429` with `Retry-After`.
- **Forwarding.** The relay sends the request on the core socket as frames of type `ingress`
  (distinct from device stream frames, so a delivery can never be read as an RPC frame):
  `{ ingressId, method, path, headers, bodyChunk, last }`. Headers are an allow-list (`content-type`,
  `user-agent`, and the signature, timestamp and delivery-id headers of L18's schemes, together
  ≤ 16 KiB, else `431`); the body is ≤ 1 MiB (else `413`; a larger WhatsApp batch needs a tunnel, R4467), split
  into frames of ≤ 65 535 bytes. The Core hands
  the reassembled request to L18's listener in process (no port of this computer is open for it; at
  most 32 MiB wait there, above it the answer is `503`), which runs every check of L18 §4.3
  (`reachability: 'relay'`) and answers a status; the relay returns that status, with no body, to
  the vendor within 10 s, else `504`.
- **Limits.** Only requests to announced paths count. Per path 10 requests/s; per room 30
  requests/s and 120 in flight; over either → `429` with `Retry-After: <seconds until a slot>`
  (at least 1). Ingress has its **own frame budget** on the core socket, separate from the 100
  frames/s of device streams: up to 200 ingress frames/s per room, sent only when the socket has no
  RPC stream frame waiting (stream frames always go first); an ingress request whose frames cannot
  be sent within its 10 s answer window gets `504` and its remaining frames are dropped, never
  queued without bound. So a flood on announced paths delays at most other deliveries, never a
  device's RPC (an `approvals.answer` included). The relay logs only counts and statuses, never
  paths, headers or bodies.
- **What the relay can do.** Read bodies (the stated risk), drop or delay deliveries, replay them
  (L18's replay window and dedup drop replays) — it cannot forge one, because signatures are
  verified on the desktop with secrets the relay never sees.

### 5.9 Approvals from devices and on-device confirmation

- Approvals, their kinds, `answerableBy`, expiry and first-answer-wins are L09's. A device with
  `approve` may answer approvals with `answerableBy: 'any'`; it sees others read-only.
- "Always allow" answered from a device lets the single action proceed and creates a **pending
  rule** that `local-desktop` confirms (R23, L09); the device cannot confirm it.
- A `remote_call` approval (§3.4) is answerable at `local-desktop`. If the device that made the
  call has `confirm_on_device = 1` and the call is not desktop-confirm only, that device may answer
  it: the Core issues a challenge `SHA-256(approvalId ‖ callDigest ‖ random 16 bytes)`, the PWA
  runs `navigator.credentials.get` with `userVerification: 'required'` and sends the assertion as
  `approvals.answer({ approvalId, answer, userVerification: { challengeId, assertion } })` (L09
  §5.8). L09 hands it to this module's port `RemoteVerify.check(deviceId, approvalId,
userVerification)`, which checks the signature against `webauthn_public_key`, the RP ID hash of
  the device's origin, the UV flag and a signature counter that increased (or is 0 on both sides),
  and, in `clientDataJSON`: `challenge` equals the challenge issued for that `challengeId`, that
  challenge is unused and unexpired (single use, 2 min; consumed by the first check, pass or fail),
  `type` is `webauthn.get`, and `origin` equals the device row's `origin`. With synced passkeys the
  counter stays 0, so the single-use challenge is the replay defence. Other devices cannot answer
  it.
- **How the device gets the challenge.** The `remote_call` approval view sent to the device that
  made the call carries `deviceChallenge: { challengeId, challenge, expiresAt }` (never for a
  desktop-confirm-only call, §3.4, L09 §5.8.3); when it expires or
  is consumed the Core issues a new one and the view is refreshed (L09 `approval` topic). For idle
  re-verification the challenge travels in the refusal (below).
- When the `remote_call` approval expires (L09: 10 min) the parked call fails with
  `remote.call_expired`; when it is denied, with `remote.call_denied`. Neither is retried.
- **Enabling it (R53, edge3#19).** A credential is registered only (a) during pairing, with
  `remote.pairing.registerWebauthn` after the claim and before the desktop approves (§5.4 step 3),
  or (b) from the desktop: `remote.devices.allowWebauthnRegistration` (local-only) opens a one-use
  window of 5 min for that device, during which the device may call
  `remote.devices.registerWebauthn` once. Outside these, registration is refused
  (`remote.webauthn_not_allowed`), and it is always refused while the device already has a
  credential (`remote.webauthn_exists`): the device can never replace its own credential.
  Replacing one requires `remote.devices.clearWebauthn` at the desktop, which also sets
  `confirm_on_device = 0`; the user then opens a new window. Registration requires
  `authenticatorAttachment: 'platform'` and `userVerification: 'required'`, and the Core rejects a
  registration whose authenticator data lacks the UV flag (`remote.webauthn_invalid`); with
  attestation `none` the Core cannot prove the authenticator is a platform one (residual, §7).
  After registration the desktop turns on "Confirm on this device with biometrics" (local-only).
  If the browser does not offer WebAuthn on the device's origin (for example in `lan` mode with a
  certificate exception), the option stays unavailable and the device is desktop-confirm only.
- **What a registration signs (R4751).** The Core gives no challenge for a registration. Both ends
  compute it: `base64url(SHA-256("koda-remote-webauthn" ‖ handshakeHash))`, with the hash of the
  handshake of the connection that carries the call. An answer for another connection is refused.
  Algorithms are ES256, EdDSA and RS256. CBOR is read with limits on size, depth and count, and
  bytes after the end are refused. The window of 5 min is used up by one call, also by one that
  fails.
- **What a device sees of questions that it may not answer (R4755).** All of them, read-only:
  `approvals.list` and `approvals.get` give the same view to everybody, with `deviceChallenge` only
  for the device that made the call. A decision in `inbox.list` and `inbox.latest` has an empty list
  of `options` for a device that may not answer it, so that no app shows a button that fails.
  `needsYou.*` and `search.home` hold no options. A device without the scope `approve` gets none
  either.
- **Idle re-verification (per device, round 8).** The state is per device, in memory:
  `verifiedUntil` (§2.4). For a device with `confirm_on_device = 1`, a command other than
  `remote.verify` is refused with `remote.verification_required { challengeId, challenge }` (single
  use, 2 min) unless `now < verifiedUntil`; a successful `remote.verify` or a biometric
  `approvals.answer` sets `verifiedUntil = now + 15 min`, and each accepted command extends it to
  `now + 15 min`. A read, `streams.ack` and `streams.cancel` neither need it nor extend it. A command that waited for the person is not asked for it again. Every connection of the device reads the same value: a new connection inherits it
  and never resets it, and a Core restart starts the device locked. The PWA shows a lock screen.
  It lies over everything of the page, open dialogs and toasts too. What is beneath stays mounted with
  its state and is `inert`: no finger, key, shortcut or screen reader gets to it, also not to what
  comes up later. Unlocking gives it back as it was, with the focus (R5571).
  Devices without the opt-in cannot confirm anything themselves, so they carry no lock.
- **Signing out (R5427).** `remote.devices.revoke` is a command, so a phone that rested is asked for
  the person and revokes again after it. The Core closes the line of a device that it forgot before
  the answer is out: its last word `revoked` counts as the answer. In every case the phone deletes its
  key and all that it kept. When the computer did not hear of it (no connection, a refusal, or the
  person did not confirm), the phone keeps only a mark of that, and its first screen says, also after
  a reload, that the computer still lists it and where to revoke its access. The mark goes with the
  next pairing.
- The answering principal is recorded on the approval and in the event log; a device answer that
  loses the race gets `approval.already_resolved` and shows who answered.

### 5.10 Push delivery

- L25 §5.11 decides when a needs-you item escalates and calls `RemotePush.push`. L24 delivers it to
  every `active` device with `notifications = 1` and a subscription, at most 1 push per device per
  2 min (later items in the window are coalesced into the next one).
- Payload `{ itemId, titleKey, titleParams, href }` as L25 defines it (`titleParams` holds at most
  the agent name), encrypted per RFC 8291 and VAPID-signed by the Core: the push service sees only
  ciphertext, size and timing. The service worker shows a localized notification from the key and
  opens `href` on tap; content is fetched over the encrypted channel.
- A message is one record and its body at most 4,096 bytes (R4794). A `href` that does not fit is
  replaced by `/inbox`, where the item is.
- 404/410 from the push service deletes the subscription. Another failure is not tried again.
- Of the items of the two minutes the newest one that still waits is sent when they are over, and
  nothing when none does. `remote.push.test` does not wait and does not count. Nothing is sent while
  remote access is off (R4756). The wait is never longer than the two minutes, also when the clock was
  set back since the last push (R5312).
- The VAPID key pair is made when the server listens and the vault is open. Until then
  `remote.status` has no `vapidPublicKey` and a phone cannot subscribe.
- **Endpoint checks (round 8).** The endpoint comes from a device, not from the user's
  configuration. `remote.push.subscribe` refuses with `remote.push_invalid` unless `endpoint` parses
  as an `https:` URL on port 443, `p256dh` is 65 bytes and `auth` is 16 bytes. Every send goes
  through `net.guardedFetch('push', …)` (L03 §5.11 consumer row: `https` on port 443 only, no
  redirects, 5 s connect / 10 s total, 4 KiB response), so an
  endpoint resolving to a loopback, private, link-local or metadata address is refused; at subscribe
  the Core resolves the host once and refuses such an endpoint with `remote.push_invalid`, and a send
  the guard refuses later deletes the subscription as a 404 would.

### 5.11 Sleep, wake and keep awake

- Remote access works only while the computer is awake and Koda is running; Settings → Remote
  access says so when nothing keeps it awake.
- By default the computer stays awake for as long as Koda is open (`keepAwake`, L01 §5.6), so a phone
  reaches it at any time and Remote access has nothing to ask. When a person turns that off,
  `remote.keepAwake` (default off) shows here. It asks main to hold an app-suspension blocker while
  the server is `listening`; it never prevents display sleep. The Core sends `Activity.keepAwake` for
  the blocker and `Activity.remoteListening` for the question whether the app may quit.

### 5.12 Blobs, images and artifacts on devices

R952. Device reads of MCP App HTML require both the originating agent message and
a live grant for its exact step and blob. The same Core check runs on every chunk.
The relay never supplies a connect list. On the phone no list has an effect (R4921).

- `koda-blob://`, `koda-artifact://` and `koda-frame://` do not exist in a browser. Devices fetch
  bytes over the encrypted `/rpc` channel with `blobs.read` (L14 owns the procedure, its chunk size
  and its access check, R43); this module only states that it is `remote-allowed` with device scope
  `read`. The PWA's resolver (L30) turns the chunks into object URLs kept in an LRU of 64 MiB.
- **HTML artifacts and MCP App blocks** render on devices in a frame of a static page of the shell,
  `frame.html` (R4920). Its bytes are the same for every room and every build, and nothing of a
  Core is in it. The app frames it with `sandbox="allow-scripts"`; `allow-same-origin`,
  `allow-top-navigation`, `allow-popups`, `allow-forms` and `allow-downloads` are never there, so it
  has an opaque origin, cannot read the PWA's storage or keys and cannot navigate the app.
  - The Core and the relay send it with a policy of its own, `FRAME_PAGE_CSP`: `sandbox
allow-scripts`, `default-src 'none'`, inline scripts and styles, images and media from `data:` and
    `blob:`, fonts from `data:`, `connect-src 'none'`, `frame-src 'none'`, `base-uri 'none'`,
    `form-action 'none'`, `frame-ancestors 'self'`, with `X-Frame-Options: SAMEORIGIN`. Every other
    answer keeps the policy of the shell, which has `frame-src 'self'` and no inline script,
    because its origin holds the keys of the device.
  - The page says `{ kodaFrame: 'ready' }` to its parent. The app answers its own frame only, with
    `{ kodaFrame: 'document', title, html }`. The page takes one document, only from
    `parent`, and puts it into a second frame, `srcdoc` with `sandbox="allow-scripts"`. After that it
    only hands messages on between the app and that frame, and drops every one with `kodaFrame`.
  - The document has a window and an opaque origin of its own, so it reaches neither the script of
    the page nor its parent. It inherits the policy of the page, and `frame-src 'none'` of the page
    around it refuses each navigation of the document itself, also to the server that sent the
    shell. An address would carry what the document shows, and the relay must not read that.
  - The document starts, as on the desktop, with a `<meta http-equiv="Content-Security-Policy">`
    equal to L03's frame CSP and with `FRAME_BOOTSTRAP`. Both policies apply.
  - The viewer has no round clip around the frame on a phone: Chromium with the profile of a phone
    hands no touch to an isolated frame inside one.
  - The HTML arrives with `blobs.read` over the encrypted channel; the relay serves none of it (R51).
    Artifacts need scope `read`. A device must have scope `chat` to check the current step and blob
    with `mcp.appAvailable`. Remove the frame when that binding expires. MCP App tool calls go
    through `mcp.appToolCall` with scope `chat` and L15 §5.13's rules (same server, gesture, tainted).
  - **No network for an MCP App on the phone (R4921).** A fixed header cannot carry the approved list
    of each app. The app shows as it does without a list, and its card says that its network access
    works on the computer only (key `pwa.app_network`). "Open on your computer" stays available.
- **Network side channels.** The frames of a device (artifacts and MCP Apps) start with L03 §5.10's
  single exported `FRAME_BOOTSTRAP` (beside `frameCsp` and `ARTIFACT_CSP`), which removes the WebRTC
  constructors and DNS hints, as on the desktop; the PWA's own DNS resolution is the residual of §7
  and L03 T4.

**The home screen.** What a phone shows there is the logo of Koda, the bot on a dark ground that is also
the icon of the desktop app (`scripts/icon.ts`, R5776). All its pictures are opaque PNG, because iOS draws
what is transparent black.

- `apple-touch-icon` of 180 px is a link of the page, relative like every address, so it is right at the
  address of the Core and inside the room of a relay. iOS takes it first.
- The manifest lists 192 and 512 px twice: as `any`, and as `maskable` with a smaller bot, which every
  shape of a launcher leaves whole. No entry has both purposes, because Safari passes over an icon that is
  also maskable, and a list with an SVG gives Safari no icon at all
  ([WebKit 256429](https://bugs.webkit.org/show_bug.cgi?id=256429),
  [notes on iOS 15.4](https://firt.dev/ios-15.4b), both read on 2 January 2027). The SVG is a link of the
  page only, for the tab (R5875, R5876).
- The manifest is asked for with the cookies of the person (`crossorigin`), or a tunnel with a sign-in
  would answer with its own page. The Core and the relay need none: they serve every file of the shell to
  anyone who knows the address.
- A phone keeps the icon from the day it was added. After a change the person removes the app from the
  home screen and adds it again. It may have to be paired again then, because on some phones an app on
  the home screen has a storage of its own.

### 5.13 Backup restore and devices (round 8)

A revocation is a security action that a restore must not undo. L02 §4.4's restore sealing calls
`RemoteDevices.sealRestore` on `koda.db.next`: every `remote_devices` row of the backup whose id is
absent from the current database, or `revoked` there, or has another `public_key` or `origin` there
(R4792), is set `revoked` in `koda.db.next` (`revoked_at = now`, event `remote.device_revoked` with
reason `restore` after the swap) and its
push subscription is deleted; when the current database cannot be read, every device of the backup
is revoked. `remote_pairings` is emptied. The restore confirmation states the count ("N devices will
have to be paired again", keys `remote.restore_revokes_one` and `remote.restore_revokes_other`,
param `count`), and `sealRestore` returns
that count for L02's `storage.lastImportReport.devicesRevoked` and `storage.restored`. A current
database that opens but fails `quick_check` counts as one that cannot be read (R4627).

What was taken from a device that stays is not given back either (R4757). For each device in both
databases `sealRestore` keeps the scopes that both have, the earlier `expires_at`, the higher
signature counter, `confirm_on_device` and `notifications` only when both have them, and the
credential only when both have the same one. A credential that was removed or replaced after the
backup is deleted and the opt-in with it. An open window to register is closed. A push subscription
stays only when the current database has the same one: an address that the device gave up or replaced
gets nothing, and the app subscribes again when it opens (R4793). What a device was given after the
backup is not in the backup, so it is gone. The confirmation does not count these devices: they stay
paired.

## 6. Failure and recovery

| Failure                                     | User sees                                                                                                                                                                                         | Recovery                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Vault locked at the start of the Core       | Settings error `vault.locked`                                                                                                                                                                     | the server starts by itself when the vault is unlocked (R4625)                                     |
| Port in use                                 | Settings error `remote.port_in_use`                                                                                                                                                               | pick another port                                                                                  |
| Something missing in Tailscale              | `remote.tailscale_unavailable` with a reason of §5.1.1: its own sentence and, where a page of Tailscale solves it, the button to that page                                                        | Koda looks again by itself (§5.1.1); "Retry" looks at once                                         |
| The tailnet name or the mapping is gone     | the new address in Settings; devices of the old one must pair again                                                                                                                               | the daily look and each network change open it again                                               |
| `lan` certificate expired                   | server `error`; devices show "certificate expired"                                                                                                                                                | renewal is automatic 30 days before; "Retry" beside the error in Settings starts it with a new one |
| Certificate made while the clock was ahead  | devices refuse it until it is renewed                                                                                                                                                             | the next start or daily check makes another one (R4791)                                            |
| Network changes (`lan`)                     | nothing (origin is `<hostname>.local`)                                                                                                                                                            | listener rebinds                                                                                   |
| Relay unreachable or room lost              | server `error`, status bar remote item amber; PWA "Can't reach your computer"                                                                                                                     | reconnect with backoff 1 s → 60 s, ±20 % jitter                                                    |
| Device expired                              | PWA "Access to this computer expired. Renew it on your computer."; keys kept                                                                                                                      | `remote.devices.renew` on the desktop                                                              |
| Device revoked                              | PWA "This device was removed. Pair again." and wipes its keys and every `koda.*` key (L30)                                                                                                        | re-pair                                                                                            |
| Phone loses the socket during pairing       | PWA reconnects and resumes `remote.pairing.result` with its key                                                                                                                                   | automatic                                                                                          |
| Computer asleep, Koda quit or unreachable   | PWA shows the last-seen time and its read-only cache; it queues no commands and answers no approvals offline                                                                                      | reconnect when the computer is back                                                                |
| PWA shell older or newer than the Core      | handshake payload `coreBuildId` differs from the shell's: the PWA activates the new service worker and reloads before any call; if the contract still differs, "Update Koda on this device" (L01) | automatic                                                                                          |
| Relay shell and Core contract majors differ | the shell refuses to connect and shows "Update the relay" or "Update Koda on your computer" (§5.8)                                                                                                | update the older side                                                                              |
| Core restarts                               | PWA reconnects, resubscribes with `after: changeSeq` (L01); `resync` → refetch                                                                                                                    | automatic                                                                                          |
| Push endpoint returns 404/410               | subscription deleted                                                                                                                                                                              | PWA resubscribes on next open                                                                      |
| Opt-in device idle 15 min or Core restarted | `remote.verification_required` with a challenge; PWA lock screen                                                                                                                                  | biometric `remote.verify`                                                                          |
| Relay ingress while the Core is detached    | vendor gets `503` with `Retry-After: 60` (§5.8.1)                                                                                                                                                 | vendor retries                                                                                     |
| Device registers an invalid push endpoint   | `remote.push_invalid`; no subscription stored                                                                                                                                                     | PWA shows "Notifications unavailable"                                                              |
| WebAuthn assertion fails or credential lost | `remote.verification_failed`; approval stays pending for the desktop                                                                                                                              | answer on the desktop; re-register the credential                                                  |
| Clock skew on the device                    | not relevant: no timestamps are trusted from devices                                                                                                                                              | —                                                                                                  |

## 7. Security — threat model

| Adversary / threat                                          | Control                                                                                                                                                                                                                                                                                                                                               | Residual risk                                                                                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Any web page in the user's browser calls `localhost:7319`   | Origin allow-list, no CORS, Noise handshake with a paired static key                                                                                                                                                                                                                                                                                  | none known                                                                                                                                     |
| DNS rebinding                                               | Host allow-list (`421`)                                                                                                                                                                                                                                                                                                                               | none known                                                                                                                                     |
| Attacker on the LAN/Wi-Fi                                   | TLS required off loopback; encrypted channel; device key; failures of others never block a device (§5.7)                                                                                                                                                                                                                                              | `lan` mode relies on the user's fingerprint check; a flood above the rates of §5.7                                                             |
| Attacker brute-forces pairing tokens                        | 256-bit token, 5-min lifetime, single use, rate limit, global lockout, SAS confirmation on the desktop                                                                                                                                                                                                                                                | none known                                                                                                                                     |
| Stolen or unlocked phone                                    | `approve` not granted by default; `remote_call` approvals need the desktop unless biometric opt-in; desktop-confirm-only calls; an expiry when the person sets one (ADR 0203); revoke from desktop; 15-min idle lock per device (survives reconnects, §5.9); remote-input grant ≤ 8 h, ended by revoke, expiry, restart or "Stop remote input" (§3.4) | until revoked or expired, the holder can chat and answer tool approvals within the granted scopes                                              |
| Malicious relay operator                                    | E2E encryption with keys from the QR; room key never in URLs; the shell is the relay release's own static bundle, never Core-supplied (R51)                                                                                                                                                                                                           | an operator who modifies the relay can ship modified JavaScript that defeats E2E — stated in Settings when `relay` is chosen; traffic analysis |
| Strangers using a relay as a room host or phishing host     | only room ids passed with `--room` are served; no Core can upload files to the relay (§5.8)                                                                                                                                                                                                                                                           | —                                                                                                                                              |
| Device holder replaces the biometric credential             | registration only during pairing or in a desktop-opened one-use window; refused while one exists; clearing is local-only and turns confirmation off (§5.9, R53)                                                                                                                                                                                       | attestation `none` cannot prove a platform authenticator                                                                                       |
| Tunnel provider                                             | TLS to the provider; E2E protects data from passive logging                                                                                                                                                                                                                                                                                           | an active provider can modify the shell it serves and defeat E2E — stated in Settings when `tunnel` is chosen                                  |
| Compromised device JS (XSS)                                 | strict CSP, no `unsafe-inline`, no third-party code, Markdown sanitised (L03); HTML artifacts and MCP Apps only in opaque-origin frames of the static `frame.html` (§5.12)                                                                                                                                                                            | —                                                                                                                                              |
| Remote privilege escalation through RPC                     | per-procedure tags checked before handlers; matrix test                                                                                                                                                                                                                                                                                               | —                                                                                                                                              |
| Secret exfiltration or injection via remote                 | reveal, export and Secure Form submission are local-only (R14); a device may only cancel a Secure Form                                                                                                                                                                                                                                                | —                                                                                                                                              |
| Device registers an internal push endpoint (SSRF)           | `https:` only, key lengths, `net.guardedFetch('push')` with no redirects (§5.10)                                                                                                                                                                                                                                                                      | —                                                                                                                                              |
| Restore brings back a revoked device                        | restore sealing revokes devices absent, revoked or with another key or origin in the current database and empties pairings (§5.13)                                                                                                                                                                                                                    | a device paired after the backup is absent after the restore and pairs again                                                                   |
| Replay of a captured WebAuthn assertion                     | single-use 2-min challenge checked in `clientDataJSON` with `type` and `origin` (§5.9)                                                                                                                                                                                                                                                                | —                                                                                                                                              |
| Push service learns content                                 | RFC 8291 encryption; payload limited to item id, key, agent name, route                                                                                                                                                                                                                                                                               | push service sees timing and size                                                                                                              |
| Replay of captured frames                                   | Noise implicit nonces, ephemeral keys, origin in the prologue                                                                                                                                                                                                                                                                                         | —                                                                                                                                              |
| Unauthenticated flooding through a tunnel or relay          | per-source limits only where a real source exists; per-room limit; loopback never blocked; a room for each step before the handshake; a block is for strangers (§5.7)                                                                                                                                                                                 | a flood can stop pairing from that source for 15 min, and one above the rates of §5.7 can keep a phone out while it goes on                    |
| Strangers holding a room's device slots (edge5#7)           | verified and unverified streams in separate pools; an unverified stream closes after 5 s and a new one evicts the oldest; only the Core's `stream-verified` admits a stream to the verified pool (§5.8)                                                                                                                                               | strangers can delay a new pairing by seconds, never cut off paired devices                                                                     |
| Artifact or MCP App frame on a device leaking what it shows | opaque origin, no storage or keys reachable, no network, no navigation of itself (`frame-src 'none'` of the page around it, §5.12)                                                                                                                                                                                                                    | a browser that does not ask the page around a frame before it navigates; checked in Chromium only                                              |
| Relay operator reading or replaying webhooks                | opt-in with the risk stated; signatures and replay windows checked on the desktop (L18); bodies never logged (§5.8.1)                                                                                                                                                                                                                                 | the operator can read, drop or delay webhook bodies while the opt-in is on; it cannot forge one                                                |
| Strangers flooding relay webhook ingress (edge4#14)         | only announced paths (`SHA-256` set) are forwarded or counted, others `404` before anything; per-path 10 req/s and per-room limits with `429 Retry-After`; ingress has its own frame budget behind device RPC frames (§5.8.1)                                                                                                                         | a stranger who learns a live token can delay deliveries to that path, never device RPC                                                         |

## 8. Performance

- Handshake ≤ 300 ms on a LAN, ≤ 1 s over the relay (one round trip).
- Encryption overhead ≤ 5 % of RPC CPU; frames are batched by the change-feed coalescer (L01) at
  ≤ 20 per second per stream for token deltas.
- The server costs 0 CPU when no client is connected (no timers besides the daily certificate
  check and, in `relay` mode, the relay ping).
- The PWA shell is precached by the service worker; a warm open renders the shell from the
  precache in ≤ 1 s and the inbox once connected (L27 B20).
- Blob chunks stream at ≥ 2 MiB/s on a LAN; the PWA blob LRU is 64 MiB.

## 9. UI mapping

| UI                                         | Feed / change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **New** Settings → Remote access           | `remote.status`, `remote.configure`, `remote.enable/disable`; rows: Allow remote access (switch), Reach this Koda via (This computer only / Tailscale / Tunnel / Local network / Relay), Port, Public address (tunnel), Client address header (tunnel, advanced), Relay URL (relay), Certificate fingerprint and expiry (local network), Keep this computer awake, Device lifetime; notes "works only while this computer is awake" and, for tunnel and relay, the shell-serving risk. The webhook public address row (L18) appears in this section but is L18's setting.                                                                                                                                                             |
| **New** Settings → Remote access → Devices | `remote.devices.list`; each row: name, platform icon, scopes, last seen, source, expiry, biometric badge, ⋯ menu (Rename, Change access, Renew, Confirm on device, Revoke); devices stranded by a reach change are marked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **New** pairing dialog                     | QR (rendered by the renderer from `qr` string), expiry countdown, then SAS digits with Allow/Deny, scope checkboxes (`read`, `chat` checked) and lifetime                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Remote PWA                                 | `pwa` build (`build:pwa`, L30 §5.12), transport `ws` with the §5.5 handshake; reconnect backoff per L30 §4.1; the last word `revoked` or `expired` in the channel → unpaired state, while a bare 4401 or 4403 says nothing about the device and is tried again (R4788); "Sign out" = revoke this device and clear every `koda.*` key (L30, §5.9); expiry banner in the last 3 days, from the device's own row (R4911); below 700 px the layout of a phone (ADR 0204, `01-shell.md`): one bar, five places at the thumb, the conversations as a page; before the pairing the three steps to the code, with a field for its address folded under them; lock screen for opt-in devices; "Set up biometric confirmation" in the user menu |
| Approvals                                  | `decision` blocks and inbox show "Answered on <device>"; `remote_call` cards on devices show "Confirm on your computer" or the biometric button                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Status bar                                 | **new** remote item (antenna glyph) only when enabled: `N devices`, amber on error; popover says how many are connected and lists the paired devices, the one seen last on top: the Core counts the connections and does not say whose they are (R4934) (L22)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

A phone shows the screens of the desktop, and there "this computer" would name the phone. When the app
of the phone starts, every text of both languages says "your computer" instead (`phoneWords`, R5618).
What a person or an agent wrote is not changed.

## 10. Acceptance criteria

1. No combination of `remote.*` settings, command-line flags or environment variables makes the
   server listen on a non-loopback address without TLS (property test over the settings space);
   an input that would gets `remote.tls_required` and nothing listens.
2. A WebSocket upgrade with `Origin: https://evil.example` gets `403`; with
   `Host: attacker.example` gets `421`.
3. No response from the server or the relay carries an `Access-Control-Allow-Origin` header
   (crawl of all routes).
4. A connection that does not complete the handshake within 5 s is closed with code 4401.
5. Every procedure in the contract has exactly one tag; a matrix test calls every `local-only`
   procedure as a `device:` principal with all scopes and gets `rpc.forbidden` with
   `reason: 'local_only'`; a device calling `blobs.read` without scope `read` is refused.
6. A pairing token claimed twice fails the second time; a token claimed after 5 min (fake clock)
   fails with `remote.pairing_expired`.
7. 21 failed pairing claims within an hour set `remote.pairing_locked` until a new pairing is
   started on the desktop.
8. A handshake where the Core presents a different static key than the QR's fails on the device
   side.
9. The Noise implementation passes the published `Noise_IK_25519_ChaChaPoly_SHA256` test vectors;
   a replayed or reordered transport message closes the connection.
10. Revoking a device closes its connections within 1 s and its key is rejected afterwards;
    passing `expires_at` (fake clock) does the same with the word `expired` in the channel
    (R4788), and `renew` restores it without re-pairing.
11. A device paired without changing the defaults has scopes `read` and `chat` and a lifetime without
    an end: years later its key still opens a connection. `renew` gives it an end and takes one away, and a
    default that is changed counts for the next pairing and for a `renew` without `days`.
12. A device that closes its socket after claiming and reconnects after the desktop approved
    authenticates as the new device with its key; one that reconnects before approval resumes the
    result stream.
13. A device calling a `remote-with-approval` procedure creates a `remote_call` approval with
    `answerableBy: 'local-desktop'`; the same device without biometric opt-in cannot answer it
    (`approval.forbidden_principal`, L09).
14. With `confirm_on_device = 1`, a valid WebAuthn assertion (test authenticator, UV set) on the
    challenge confirms the device's own `remote_call`; an assertion without UV, with a stale
    counter or for another device's call fails; for `code.writeTerminal` the attempt gets
    `remote.desktop_confirm_only`. A `remote_call` left unanswered for 10 min (fake clock) fails the
    parked call with `remote.call_expired`.
15. An opt-in device idle for 15 min (fake clock) gets `remote.verification_required` with
    `{ challengeId, challenge }` on its next command until it verifies; after 15 idle minutes a new
    connection of that device is still locked; after a Core restart the device is locked; a
    challenge used once, or after 2 min, fails `remote.verify`.
16. `secrets.reveal` and `secrets.submitRequested` (L03) from any device return `rpc.forbidden`
    (`local_only`); `secrets.cancelRequested` from a device with `chat` succeeds.
17. "Always allow" answered from a device lets the action run once and leaves a pending rule that
    only `local-desktop` can confirm.
18. Two answers to one approval from desktop and device: exactly one succeeds; the other gets
    `approval.already_resolved`.
19. `RemotePush.push` sends one Web Push per eligible device; its decrypted payload contains only
    `itemId`, `titleKey`, `titleParams` (agent name) and `href`; a device with
    `notifications = 0` receives nothing; a second item within 2 min is coalesced.
20. Behind a tunnel, eleven failed handshakes from loopback without `remote.tunnelClientHeader`
    block nothing; with the header set, the tenth from one header value blocks only that value, and a
    paired device still connects from it (R4786).
21. `lan` mode: the certificate's only SAN is `<hostname>.local`; a simulated `network.changed`
    rebinds without changing the origin or the certificate.
22. Relay scenario (R32): a real relay process with a test-CA certificate, a Core in `relay` mode
    and the real `pwa` bundle under Playwright mobile emulation complete pairing by QR URL, a chat
    with a streamed reply from the fake model, an approval answered from the desktop, and a Web
    Push to a test push endpoint; the relay's byte log of every forwarded frame contains no
    plaintext method name or canary string, and nothing was written to the relay's disk.
23. An attacker socket that knows the room id cannot attach as the Core without the room key and
    cannot complete a handshake with a device.
24. Playwright mobile emulation of the real `pwa` bundle (direct `tunnel`-style origin, test CA)
    pairs, stores its key wrapped in IndexedDB, reloads, and reconnects with the stored key.
25. A device fetches an image attachment through chunked blob reads and renders it from an object
    URL; an HTML artifact renders only inside the opaque-origin frame of `frame.html` (§5.12, criterion 34).
26. A PWA whose shell `buildId` differs from the handshake's `coreBuildId` reloads with the new
    service worker before its first call.
27. With `keepAwake` (L01 §5.6) off: with `remote.keepAwake` on and the server listening, main holds
    an app-suspension blocker; with it off, it does not (fake power bridge).

28. A relay started with `--room A` refuses a Core attaching with room B's key and answers `403` for
    `/r/B/`; the bytes served at `/r/A/` equal the relay release's bundled `pwa` files, and a Core
    attach message carrying a file manifest is ignored (no Core-supplied file is ever served)
    (R51, edge3#18).
29. The PWA served under room A stores its wrapped key under `koda:A:` in IndexedDB and does not
    read keys stored under `koda:B:`.
30. A paired device without a credential calling `remote.devices.registerWebauthn` gets
    `remote.webauthn_not_allowed`; after `allowWebauthnRegistration` at the desktop it succeeds
    once; a second registration from the device (in or out of a window) gets
    `remote.webauthn_exists` and the new credential cannot confirm a `remote_call`; after
    `clearWebauthn`, `confirm_on_device` is 0 (R53, edge3#19).
31. A credential registered during pairing (`remote.pairing.registerWebauthn`) belongs to the device
    only after approval; on rejection it is discarded.

32. With `automations.relayWebhooks` off, `POST /w/A/hooks/<t>` on the relay answers `404`; with
    it on and the Core attached, a signed fixture delivery reaches the L18 listener with
    `reachability: 'relay'` and the vendor receives the listener's status; with the Core detached
    the relay answers `503` with `Retry-After`; a 2 MiB body gets `413`; the relay log contains no
    path, header or body (log scan).
33. Relay ingress paths (edge4#14): a `POST` to a well-formed but unannounced
    `/w/<room>/hooks/<token>` answers `404` and the fake Core receives no frame and the room's
    counters do not change; after L18 creates a webhook token the Core sends `ingress-paths` and the
    same request is forwarded; a malformed path (`hooks/<token>/x`, a query string, an encoded
    slash) answers `404`; 11 requests in one second to one announced path give one `429` with
    `Retry-After`; during a flood of 1 MiB deliveries at the room limit, an `approvals.answer` from
    a paired fake device reaches the Core within the same time (± 100 ms on the fake clock) as
    without the flood. `linux-ci`
34. A device with scope `read` renders an HTML artifact inside `frame.html`, in iframes whose
    `sandbox` attribute is exactly `allow-scripts`, and the first element of the document is the CSP
    meta. A script of the artifact runs. A `fetch`, a picture from the network, a form, a download, a
    new window, a frame with an address and a navigation of the document, of its parent or of the
    app send no request; reading `parent.document`, `localStorage` or `indexedDB` inside it throws. A
    second document, a document from another window and a strange page around `frame.html` fail.
    `linux-ci` (Playwright on the PWA)
35. Relay slots (edge5#7): four stranger sockets on `/r/A/rpc` that never complete a handshake are
    each closed by the relay within 5 s of opening, and a fifth evicts the oldest; while strangers
    reopen sockets continuously, a paired fake device connects, receives `stream-verified` at the
    relay, and answers a pending approval; with four verified streams live, a fifth stream is closed
    by the relay when the Core verifies it; a claimed pairing stream (SAS shown, not yet approved)
    receives `stream-verified` and stays open for 60 s (fake clock) on the relay. `linux-ci`
36. Remote-input grant (round 8): after the desktop allows a device's first `code.writeTerminal`, a
    second write from that device to that terminal within 8 h runs without an approval; after the
    terminal's Restart, the device's revocation, a Core restart, 8 h (fake clock) or
    `remote.endInputGrant`, the next write parks again; `code.createTerminal` and `code.restartTerminal` park on every call. A
    device answering any of these `remote_call` approvals gets `remote.desktop_confirm_only` from
    `approvals.answer`.
37. WebAuthn replay: one valid assertion submitted twice (the second time with the same
    `challengeId`) is accepted once and refused once with `remote.verification_failed`; an assertion
    whose `clientDataJSON.type` is `webauthn.create`, or whose `origin` differs from the device's,
    fails; the `remote_call` approval view of the calling device carries `deviceChallenge`, and a new
    one after the first is consumed.
38. Relay ingress while detached: with the Core detached, `POST /w/A/hooks/<t>` for any
    grammar-valid token answers `503` with `Retry-After: 60` (not `404`); a 31st such request in
    one second gets no answer; an unlisted room still gets `404`. `linux-ci`
39. Push endpoint: `remote.push.subscribe` with `http://…`, `https://push.example:8443/…`, a
    `p256dh` of 64 bytes or an `auth` of 15 bytes returns `remote.push_invalid`; an endpoint on `127.0.0.1`, `10.0.0.5` or `169.254.169.254`
    returns `remote.push_invalid` and nothing is stored; a stored endpoint answering 302 is not
    followed.
40. Restore (round 8): a backup taken before a device was revoked, restored, leaves that device
    `revoked` and its key is refused (4401); a device paired after the backup does not exist after
    the restore; `remote_pairings` is empty; the confirmation shows the count; with an unreadable
    current database every restored device is `revoked`.
41. Tailscale, what is missing: a fake `tailscale` for each reason of §5.1.1, one that is the window
    without `TAILSCALE_BE_CLI`, and one that never ends. Each reason has its own sentence in both
    languages, the switch stays on, and once the reason is gone the address is there without a press.
    `linux-ci`
42. Tailscale, the address: with something of the user at 443 Koda opens 8443 and leaves the rest as it
    was. A phone opens the app, pairs and connects through a proxy that does what the one of Tailscale
    does. A Core that crashed and starts with another `remote.port` replaces its own mapping. `linux-ci`

Not verifiable on Linux CI (manual checklist, L28): `tailscale serve` against a real tailnet, iOS
Safari PWA install and push, WebAuthn with a real platform authenticator.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied: L18 §11 (relay ingress, §5.8.1) and L15 §11 (device rendering of MCP Apps, §5.12). The
requests this document made of L00 (`pairing` principal, §4.2), L03 (`remote.relay_room_key`,
§5.3; the one exported `frameCsp`, §5.10), L14 (`blobs.read`, §3.1, R43), L18 and L26 (webhook
listener keys, L18 §5.5, L26 §5.1) are satisfied there.

Round 8 requests satisfied by their owners: L03 §5.11 consumer row `push` (`https` on port 443,
no redirects, 5 s / 10 s, 4 KiB; §5.10 follows it); L03 §5.10 `FRAME_BOOTSTRAP`, also prepended by
the PWA's frame renderer (§5.12); L00 §4.2 (`pairing` principal procedures); L02 §4.4 step 7
(`RemoteDevices.sealRestore`, `remote.restore_revokes { count }`); L09 §5.8.3 (desktop-confirm-only
calls answered `remote.desktop_confirm_only`, `deviceChallenge`, `verifiedUntil`); L20 §3.5 (`TerminalView.remoteInput`,
"Stop remote input", desktop-confirm-only terminal commands).

### Contracts (coordinator, at the owning milestone)

- Frozen with contract 0.11: the 22 procedures of §3.1, the views of §9, the codes of §3.3, the 14
  events of §3.2, `userVerification` of `approvals.answer`, `deviceChallenge` of its view and
  `mcp.appToolCall` with the scope `chat`. The relay frames (`ingress`, `ingress-paths`,
  `stream-verified`) are types of `packages/relay`.
- The text `remote.restore_revokes` comes with the restore of the devices.

### Other documents

- **L30 §5.13:** the bullet "HTML artifacts and MCP App frames are not rendered on the PWA; the
  component shows the metadata and "Open on your computer"" becomes: they render in the
  opaque-origin frame of `frame.html` with L03's `frameCsp` (or `ARTIFACT_CSP`) as a meta element, per
  L24 §5.12; MCP App tool calls go through `mcp.appToolCall`. Owner: L30.
