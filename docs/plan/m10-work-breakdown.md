# M10: remote access and SSH hosts

Planning baseline `59b1d962` of `m8/ports`, read together with contract 0.8.0 on `m7/ports`. See the
[handoff](handoff.md), the breakdowns of [M7](m7-work-breakdown.md), [M8](m8-work-breakdown.md),
[M9](m9-work-breakdown.md) and [M11](m11-work-breakdown.md) for inherited work.
[L24](../spec/logic/L24-remote-access.md) owns the way in and
[L24b](../spec/logic/L24b-remote-hosts-ssh.md) the way out. Decisions R4458 to R4491 below enter the
[reconciliation log](../spec/logic/RECONCILIATION.md) with the contract freeze. All exit checks are
open.

## 1. Baseline and risk

| Measure  | State before M10                                                                                                                         | M10 target                                                                               |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Contract | 0.10.0 after M9 with 569 production paths. Scopes, access tags, 12 settings and the target `pwa` exist. No `remote.*` or `hosts.*` path. | 0.11.0 with 621. The link protocol is a second contract with its own count.              |
| Storage  | No table for hosts, links or devices. `host_id` is plain text in 20 tables. Mirror columns of sessions and usage exist.                  | Five additive migrations with 23 tables.                                                 |
| Server   | `createWsServer` serves dev attach. The kinds `remote` and `host-link` are declared.                                                     | Encrypted devices over five kinds of reach, and a link to a host Core.                   |
| Hosts    | The `Workspace` port, its contract suite, a POSIX supervisor in JavaScript and tests against one isolated `sshd`.                        | Agentless and remote Core on Linux and Windows, with "Run on its own".                   |
| Packages | One root package. No `helpers/`, `packages/` or PWA build.                                                                               | `packages/relay`, `packages/noise`, five helpers in C, two Core bundles and `build:pwa`. |
| CI       | `check` on three systems, `contract` and `smoke`. No job has a server of its own.                                                        | Three more jobs: `ssh`, `ssh-windows` and `helpers`.                                     |
| Criteria | 215 assigned: 210 in the [M6 table](m6-acceptance-evidence.md) and five from M9 (R4440). None has a test.                                | 215 with a test. Parts of four stay manual.                                              |

| Risk                                            | Response                                                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A stranger reaches the Core from a network.     | One property of the server: no listener without TLS outside loopback. Every device call goes through one encrypted channel and one access check. |
| The desktop trusts what a host says.            | Treat a host as an attacker in every C and D package. A page, an approval, a cost and a home call are checked against what the desktop sent.     |
| A secret reaches a host or stays there.         | Canaries in the command line, the environment, the files, the database and the link, in the container and on Windows.                            |
| A cut in the link runs work twice or loses it.  | A tool in the test cuts, freezes or delays the link after a chosen request. Each step of L24b §5.28 has a case.                                  |
| Two programs fire the same automation.          | The generation, the lease and the reconcile are the only way to change who fires. Packages E1 and E2 share no state outside them.                |
| The milestone is the largest one, 215 criteria. | Five waves with three owners. Each wave can ship on its own, and a gate keeps an unfinished mode closed (R4460).                                 |
| A fake passes where a real server fails.        | Section 4.3 names the criteria that count only in the container or on Windows.                                                                   |

## 2. Decisions

| #     | Topic                               | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4458 | Order                               | Three lanes run side by side. The way in is A1, A2 and A3. Agentless SSH is B1, B2 and B3. Helpers, the Linux bundle and the Windows driver are H. The host Core (C1) starts when B2 and H have merged. "Run on its own" is last, as L24b §1 asks.                                                                                                                                                                                                                                                                                                                                           |
| R4459 | Link protocol                       | It lives in `src/contracts/link` outside the RPC tree. The renderer cannot import it, and it never counts as a production path. Both ends are Koda Cores, so it uses `contractVersion` and has no version of its own.                                                                                                                                                                                                                                                                                                                                                                        |
| R4460 | Gates                               | `hosts.mode` accepts `remote-core` when D1 merges. The switch for "Run on its own" opens when E2 merges. Until then the first answers `host.mode_unavailable` and the second shows its reason. A test hook opens both for tests, and the release bundle has no such hook.                                                                                                                                                                                                                                                                                                                    |
| R4461 | Use of fakes                        | A fake can stand for a vendor, a vendor's CLI, a person's device or the owner's key. It never stands for the code that a criterion names. From C1 on, "a fake host" in a criterion means a real Core with a fake model and a clock of its own.                                                                                                                                                                                                                                                                                                                                               |
| R4462 | SSH library                         | Use `ssh2` in `core/hosts/ssh` only. The spike runs 2.0.0 and 1.17.0 against the same cases. Pin 2.0.0 if it passes and is at least 30 days old at the freeze, because it was 11 days old when this plan was written. Pin 1.17.0 otherwise. The install scripts of `ssh2` and `cpu-features` stay off, so M10 adds no native addon.                                                                                                                                                                                                                                                          |
| R4463 | Encryption                          | Use `@noble/curves`, `@noble/ciphers` and `@noble/hashes` on both sides, as L24 §5.5 says. WebCrypto has no ChaCha20-Poly1305, and two implementations of one handshake would need two reviews. The code is a private package, `packages/noise`, because contracts import nothing.                                                                                                                                                                                                                                                                                                           |
| R4464 | Small formats                       | Web Push encryption, the WebAuthn check, the certificate for the local network, the service worker and the reader of `~/.ssh/config` are own code over `node:crypto`. The libraries bring their own network calls, many dependencies or no list of what they ignore. A second implementation checks each one: the browser, `X509Certificate` and `ssh -G`.                                                                                                                                                                                                                                   |
| R4465 | QR code                             | Use `qr` in the renderer. It has no dependency and the author of the noble packages maintains it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| R4466 | Relay                               | `packages/relay` is a workspace package with one dependency, `ws`. It imports nothing from `src`. The Core imports only its frame types. It ships for Node 24, as L24 §5.8 says, and its tests run on the Node of the repository. `pnpm check` covers its types, lint and tests.                                                                                                                                                                                                                                                                                                             |
| R4467 | Relay limit                         | The body limit stays 1 MiB, because L24 AC 32 wants 413 for 2 MiB. A larger WhatsApp batch (R4138) needs a tunnel. The relay refuses it with 413, and the settings row says so.                                                                                                                                                                                                                                                                                                                                                                                                              |
| R4468 | Test server                         | Use both. An `ssh2` server inside the test process runs in `pnpm check` on all systems. An OpenSSH container runs in the job `ssh`. The Windows runner uses its own OpenSSH Server in `ssh-windows`. This changes L28 §5.3.                                                                                                                                                                                                                                                                                                                                                                  |
| R4469 | Container network                   | The container has no network. A listener of the test on 127.0.0.1 carries each connection in through `docker exec`. No test can reach the internet from there, no port of Docker is open, and the same listener cuts, freezes and delays the link.                                                                                                                                                                                                                                                                                                                                           |
| R4470 | Container image                     | Build one image from `debian:11-slim`, pinned by digest, with packages from a dated Debian snapshot. It has the glibc of the bundle limit. The image that L28 names is based on Alpine. A small wrapper over the `docker` command replaces Testcontainers, which brings a Docker client and a second `ssh2`.                                                                                                                                                                                                                                                                                 |
| R4471 | Host in a unit test                 | Two composed Cores run in one test process, each with its database, home folder and clock. The link between them is the real one through the `ssh2` server. This runs on Linux and macOS. On Windows the cases that need no POSIX shell run over the port fallback of L24b §5.14.                                                                                                                                                                                                                                                                                                            |
| R4472 | Clock of a host                     | The test build of the bundle takes its time from a control socket. The release build has no such socket, and the bundle check looks for it.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| R4473 | Core bundles                        | R4560 gives M10 the `linux-x64` bundle. Add `win32-x64`, because L24b AC 52 needs it. The build takes the official Node 24 binary with its published SHA-256, the Core and its natives. Downloads belong to the build step, never to a test.                                                                                                                                                                                                                                                                                                                                                 |
| R4474 | Helpers in C                        | M10 creates `helpers/` with `koda-hook` and `koda-netbridge` for `linux-x64`, and with `koda-hook`, `koda-winsup` and the Git credential helper for `win32-x64` (R4646). They share protocol fixtures with the JavaScript entry (R4563). M11 adds the other systems, the local use on the desktop and the signatures.                                                                                                                                                                                                                                                                        |
| R4475 | Signature without a release key     | Every install checks the size and the SHA-256 that the desktop build names. That is the unsigned track of L24b §5.13, and it is complete without M11. The check of minisign moves from M11 to M10 (R4565) and runs against a key pair made by the test. The build manifest has no `releasePublicKey` until the owner adds the key.                                                                                                                                                                                                                                                           |
| R4476 | `koda-desk`                         | M10 ships the protocol, the host session, the rules for spawned children and the program for Linux under X11. The app bundle for macOS and the program for Windows have no criterion that a runner can show. They go to the helper matrix of M11. Until then a host of these systems says that it has no desktop driver. The small program that drops the responsibility of a child on macOS is in M10, because the macOS runner can test it (L23 AC 32).                                                                                                                                    |
| R4477 | Host ids                            | `host_id` stays plain text without a foreign key, as the first migration of the engine says. SQLite cannot add one without a rebuild of 20 tables, and their history must outlive a host. New tables use real keys. Each owner checks the id when it writes. This replaces the sentence in the M6 breakdown and R2366.                                                                                                                                                                                                                                                                       |
| R4478 | Copied approvals                    | The checks of `approvals` accept neither `forwarding` nor the reason `mirror_detached`. A new table, `host_approvals`, holds the state of L24b §4.7, the queued answer and the outcome on the host. The approval itself ends as `answered`, `expired` or `cancelled`.                                                                                                                                                                                                                                                                                                                        |
| R4479 | One schema                          | The desktop and the host Core run the same migrations. The tables of the host side stay empty on a desktop, and the export leaves them out.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| R4480 | First credentials                   | C1 sends the credentials that a run needs to start. C2 owns refresh, expiry, the wipe from memory and the search for canaries.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| R4481 | Reconnect steps                     | The 11 steps of L24b §5.28 are entries in one ordered list. Each package registers its step with a number. No package edits the sequence, and a test compares the list with the document.                                                                                                                                                                                                                                                                                                                                                                                                    |
| R4482 | A device that answers a host        | L09 §5.20 and L09 AC 55 let a paired device answer a host while the desktop is away. L24 and L24b name no way to do it, and L24b §5.18 says that only the linked desktop can answer there. The host Core joins the same relay with a room and a static key of its own. The device pairs with that room by QR and digits, which the desktop starts and approves over the link. It gets `read` and `approve`, answers only kinds with `any`, and can engage the kill switch. The opt-in is local, off by default, and ends with autonomy. L24b §5.18 and §5.33 get this text before C4 starts. |
| R4483 | Wrong frame origin                  | L03 AC 41 names `secret.origin_mismatch`. L03 §5.4, L23 §5.9, L24b §5.20 and L23 AC 31 name `browser.credential_origin_mismatch`. The tool and the link answer with the second. The audit event keeps the first. The text of L03 AC 41 changes.                                                                                                                                                                                                                                                                                                                                              |
| R4484 | Push and the address rule           | The guarded client refuses loopback, and that stays so for tests. The push server of a test is reached through the injected dialer, after the address check.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| R4485 | Tags                                | Add the tag `[windows-ci]` to L24b AC 50, 51, 52 and 81, which name the job only in prose. The manual halves of L24b AC 60 and 109, L09 AC 81 and L23 AC 32 go to the checklist rows M15, M23 and M24. The coverage script learns the folders `test/ssh` and `packages`.                                                                                                                                                                                                                                                                                                                     |
| R4486 | Links to settings                   | `/settings/remote` opens with A1 and `/settings/hosts` with B1. The inbox may then link to them, and the test of R4103 changes with each.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| R4487 | A room for a host                   | R4482 is accepted. L09 AC 55 stays open without it, and a run that waits for an answer on an autonomous host is the case that §5.20 describes. It needs its own ADR before C4 starts, with the threat list: a stolen device, a hostile relay, a host that lies about its state and a device that was revoked while the desktop was away.                                                                                                                                                                                                                                                     |
| R4488 | Privileged container                | The container of L24b AC 60 runs systemd and may be privileged only in the hosted job `ssh`, where the machine is thrown away afterwards. It has no network and mounts nothing of the machine. The other cases use a container without extra rights.                                                                                                                                                                                                                                                                                                                                         |
| R4489 | Docker on the shared machine        | No daemon runs there. Use the server inside the test process for daily work. The exit run reads the evidence of the hosted jobs `ssh` and `ssh-windows`.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| R4490 | Work that moved between M10 and M11 | M10 takes the two bundles (R4473), the helpers in C for those systems (R4474) and the minisign check (R4475). M11 keeps `koda-desk` for macOS and Windows in its helper matrix (R4476) and names an owner for it in its brief.                                                                                                                                                                                                                                                                                                                                                               |
| R4491 | Review of own cryptography          | The WebAuthn check, the certificate, the Web Push encryption and the handshake get a separate adversarial review by somebody who did not write them, after the second implementation of R4464 agrees. The review reads the code against the text of each standard, not against the tests.                                                                                                                                                                                                                                                                                                    |

## 3. Freeze

### 3.1 Contract 0.11.0

- `remote.status`, `configure`, `enable`, `disable`, `verify` and `endInputGrant`.
- `remote.pairing.start`, `claim`, `approve`, `reject`, `result` and `registerWebauthn`.
- `remote.devices.list`, `update`, `renew`, `revoke`, `registerWebauthn`,
  `allowWebauthnRegistration` and `clearWebauthn`. `remote.push.subscribe`, `unsubscribe` and
  `test`.
- `hosts.list`, `get`, `sshConfigAliases`, `create`, `update`, `archive`, `abandon`, `owed`,
  `resolveDeferred`, `forget`, `test`, `trustKey`, `confirmProxyCommand`, `connect`, `disconnect`,
  `installCore`, `updateCore`, `job`, `probe`, `metrics`, `browse`, `reattachMirror`,
  `installRuntime`, `setAutonomy`, `autonomyStatus` and `takeOverAutomation`.
- `hosts.forwards.list`, `open` and `close`. `code.cloneOnHost`.
- Optional inputs for R4482: `devicePath` in `hosts.setAutonomy` and `hostId` in
  `remote.pairing.start`. `DeviceView` gains `hostId`.

These are 52 paths. Streams: `remote.pairing.result`, `hosts.job` and `hosts.metrics`. The access of
each path is that of L24 §3.1 and L24b §3.1. The topics `hosts` and `remote` exist already.

Link contract: the `system.v1.*`, `hostlink.*` and `home.*` rows of L24b §3.2, the challenge frames,
`RunBundleV1`, `AutomationSpecV1`, `PolicySnapshotV1`, `InstallDesiredV1`, `InstallObservedV1`,
`AutomationIntakeV1` and `WindowsCaps`. L24b §11 lists the fields. Views: `HostView`,
`HostDetailView`, `HostRuntimeView`, `HostOwedView`, `DeviceView` and the additions of L24b §9.

Domain events: the 12 of L24 §3.2, the 25 of L24b §3.3 and `usage.mirror_flagged`, which M8 left
out. Errors: L24 §3.3 and L24b §3.4. The build manifest gains `coreBundles` and `hostHelpers`.
Message keys: `host.portable_core_risk`, `hosts.autonomy.risk`, `hosts.autonomy.orphan_risk`,
`hosts.autonomy.device_path_risk` and `remote.restore_revokes`.

Relay frames are the types of `packages/relay/src/protocol.ts`: attach, stream, `stream-verified`,
`ingress` and `ingress-paths`.

### 3.2 Storage

The search of the migrations found none of the tables below. All six migrations only add. Their
prefixes follow the last one of M9.

| Migration                           | Content                                                                                                                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `remote_init` (L24 §2)              | `remote_devices`, `remote_pairings`, `remote_push_subscriptions`, `remote_blocks`                                                                                                   |
| `hosts_init` (L24b §2.1, §2.2)      | `hosts`, `host_forwards`                                                                                                                                                            |
| `host_link` (L24b §2.3, §2.4, §2.8) | `host_sync`, `host_runs`, `host_approvals` (R4478), `host_delegations`, `host_home_calls`                                                                                           |
| `host_autonomy` (L24b §2.8)         | `host_installs`, `host_vault_index`                                                                                                                                                 |
| `host_side` (L24b §2.7)             | `link_state`, `link_tombstones`, `link_dedupe`, `deferred_home_calls`, `worker_results`, `host_vault`, `autonomy_state`, `host_oauth_grants`, `link_installs`, `install_tombstones` |
| `link_runs` (L24b §2.7, §5.16)      | `link_runs`, `link_sessions`, `mirror_blobs`                                                                                                                                        |

Already present: `host_id` in 20 tables, among them sessions, runs, processes, approvals, usage,
tasks, automations, repositories, terminals and MCP servers. `mirror_of`, `sync_state` and
`last_seq` on sessions. `origin`, `mirror_flag` and `fallback_hop` on usage. `runs_on_host`,
`allow_on_hosts`, `integration_host_grants`, `runtime_installs`, `runtime_full_access_acks` and
`unsandboxed_targets`. The hold reason `home` and the job kinds for hosts exist too.

Restore and import: L24 adds `sealRestore`, L24b adds its part of `import.sanitize`, and both fill
the wipe steps that `storage` already declares. The export leaves out every table of `host_side`,
the devices and the pairings.

### 3.3 Dependencies

Checked in the npm registry on 2026-12-29.

| Package             | Version                 | License           | Released                  | Reason                                                                                                  |
| ------------------- | ----------------------- | ----------------- | ------------------------- | ------------------------------------------------------------------------------------------------------- |
| `ssh2`              | 2.0.0 or 1.17.0 (R4462) | MIT               | 2026-12-18 and 2025-08-20 | SSH client of L24b §5.1 and the server of the tests. Two small dependencies, `asn1` and `bcrypt-pbkdf`. |
| `@noble/curves`     | 2.5.2                   | MIT               | 2026-12-22                | X25519 on both sides                                                                                    |
| `@noble/ciphers`    | 2.5.0                   | MIT               | 2026-12-08                | ChaCha20-Poly1305 on both sides                                                                         |
| `@noble/hashes`     | 2.5.1                   | MIT               | 2026-12-18                | SHA-256 and HKDF on both sides                                                                          |
| `qr`                | 0.7.2                   | MIT or Apache-2.0 | 2026-09-28                | QR code of the pairing dialog                                                                           |
| `@types/ssh2` (dev) | 1.15.6                  | MIT               | 2026-09-02                | Types. A local file adds what 2.0.0 changed.                                                            |

None has a native part that is built. `ws` 8.23.2 and `tar` 7.5.24 stay as they are. Considered and
left out: `web-push`, `@simplewebauthn/server`, `@peculiar/x509`, `selfsigned`, `node-forge`,
`workbox-build`, `vite-plugin-pwa`, `ssh-config` and `testcontainers`. `fast-check` stays with the
property tests of M11. The settings of L24 AC 1 form a finite table, and its test runs all of it.

### 3.4 Ports

| Port                                        | Owner                                           | Consumer                             | Contract                                                                                                 |
| ------------------------------------------- | ----------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `RemoteChannel`                             | `core/remote` (A1)                              | api, relay client                    | One encrypted connection with a principal, a source and a close. It has the same frames for every reach. |
| `DeviceRegistry`                            | `core/remote` (A1)                              | access check, storage, host path     | Active key to device and scopes. `revokeAll` and `sealRestore`.                                          |
| `RemotePush`, `RemoteVerify`, `RemoteInput` | `core/remote` (A2)                              | notifications, guardrails, terminals | The three ports of L24 §3.1.                                                                             |
| `HostConnections`                           | `core/hosts` (B1)                               | workspace, link, install             | `need`, channels by class, forwards and the state of L24b §4.1. Two channels stay free for control.      |
| `HostDriver`                                | `core/hosts` (B2, H)                            | workspace, probe, install            | One command, one file call and one durable job. POSIX and both Windows tiers implement it.               |
| `Workspaces`                                | `core/workspace` (B2)                           | tools, engine, code, terminals       | `for(target)` returns the local or the SSH workspace.                                                    |
| `HostForwards`                              | `core/hosts` (B2)                               | computer, runtimes, status           | Open, close and list, with the owner of each forward.                                                    |
| `HostInstaller`                             | `core/hosts` (H)                                | link, D1                             | Upload, verify, unpack, start and stop one pinned bundle.                                                |
| `CoreLink`                                  | `core/hosts/link` (C1)                          | C2 to E2                             | Typed calls to one host Core, its state and the list of reconnect steps (R4481).                         |
| `HostRuns`                                  | `core/hosts/runs` (C1)                          | engine                               | The port of L06 §5.17.                                                                                   |
| `HomeServices`                              | `core/hosts/home` (C3)                          | link                                 | One handler for each `home.*` row, with the caller already checked.                                      |
| `DeferredWriteSource`                       | `core/hosts/home` (C3)                          | inbox                                | Writes that wait for a person.                                                                           |
| `HostVault`                                 | `core/hosts/vault`, `core/host-side/vault` (C4) | integrations, autonomy               | Put, delete and rotate on one side, scoped read on the other.                                            |
| `HostSeam`                                  | `core/work/hosts` (M7)                          | automations, tasks, channels         | Frozen in M7. E1 gives it the real producer.                                                             |

## 4. Work packages

### 4.1 Owners

| Owner | Wave | Folder                                                                                   | Criteria                                                                                                               | Count |
| ----- | ---: | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----: |
| A1    |    1 | `core/remote`: server, channel, pairing, devices. `packages/noise`                       | L24 AC 1, 2, 4 to 12, 16, 20, 21, 27, 40. L02 AC 38. L22 AC 30.                                                        |    18 |
| A2    |    2 | `core/remote`: push, on-device check, input grants                                       | L24 AC 13 to 15, 17 to 19, 30, 31, 36, 37, 39. L01 AC 25. L03 AC 56. L06 AC 66. L09 AC 19. L25 AC 24, 25, 32.          |    18 |
| A3    |    3 | `packages/relay`, `core/remote/relay`, the PWA in the renderer                           | L24 AC 3, 22 to 26, 28, 29, 32 to 35, 38. L28 AC 16. L30 AC 28 to 30, 33.                                              |    18 |
| B1    |    1 | `core/hosts`: registry, `ssh`, probe                                                     | L24b AC 1 to 6, 13, 14, 18, 19, 25, 49, 96, 97. L02 AC 31. L22 AC 28.                                                  |    16 |
| B2    |    2 | `core/hosts/posix`, `core/workspace/ssh`, forwards, terminals                            | L24b AC 7 to 12, 15 to 17, 20, 26, 48, 95. L08 AC 32, 37. L20 AC 34. L22 AC 27.                                        |    17 |
| B3    |    3 | `core/hosts/agentless`, host half of `core/runtimes` and `core/code`                     | L24b AC 21 to 24, 61, 67, 80, 89. L09 AC 48, 81. L20 AC 35. L23 AC 29. L28 AC 20.                                      |    13 |
| H     | 1, 2 | `helpers/`, bundle scripts, `core/hosts/install`, `core/hosts/windows`                   | L24b AC 27, 47, 50, 51, 66, 79, 81, 100. L08 AC 33, 40. L20 AC 41.                                                     |    11 |
| C1    |    3 | `core/hosts/link`, `core/hosts/runs`, `core/host-side/link`                              | L24b AC 28, 36, 41 to 44, 72, 78, 88, 94, 98. L06 AC 45. L25 AC 26.                                                    |    13 |
| C2    |    4 | `core/hosts/ledger`, `core/hosts/approvals`, `core/host-side/credentials`                | L24b AC 29 to 31, 34, 35, 45, 46, 83, 93, 104, 107. L04 AC 35, 36. L09 AC 41. L15 AC 32. L21 AC 24, 28 to 30, 32.      |    20 |
| C3    |    4 | `core/hosts/home`, `core/host-side/home`, delegation                                     | L24b AC 32, 33, 55, 70, 71, 87, 90, 92, 105, 106, 111. L06 AC 60, 62. L08 AC 31, 36, 38, 39. L09 AC 64, 75. L25 AC 31. |    20 |
| C4    |    4 | `core/hosts/vault`, `core/host-side/vault`, `core/host-side/autonomy`: opt-in and firing | L24b AC 40, 62, 64, 65, 68, 82, 112. L03 AC 31, 40. L09 AC 55.                                                         |    10 |
| D1    |    5 | `core/hosts/update`, `core/host-side/computer`, `helpers/desk`, managed runtimes         | L24b AC 37 to 39, 52, 53, 56, 84, 108 to 110. L03 AC 33, 41. L23 AC 28, 31, 32, 38.                                    |    16 |
| E1    |    5 | `core/hosts/installs`, `core/work/hosts`                                                 | L24b AC 54, 58, 63, 69, 73 to 75, 85, 86, 91, 102. L10 AC 29. L22 AC 26.                                               |    13 |
| E2    |    5 | `core/host-side/autonomy`: limits and boot service. `core/hosts/cleanup`                 | L24b AC 57, 59, 60, 76, 77, 99, 101, 103. L02 AC 35. L21 AC 27. L22 AC 25, 32.                                         |    12 |

The sum is 215. The coordinator owns contracts, migrations, dependencies, both build entries, the CI
jobs, composition, the router and the test means of R4468 to R4472. The test means merge before the
first wave. A package that has a screen also ships it, with both languages, the mock Core and the
three accessibility passes.

| Owner | Must read                                                                         |
| ----- | --------------------------------------------------------------------------------- |
| A1    | L24 §2 to §5.7, §5.13, §7. L01 §5 on the server. L02 §4.4.                        |
| A2    | L24 §3.4, §5.9, §5.10. L09 §5.8 and §5.1. L25 §5.11. L20 §5.13.2.                 |
| A3    | L24 §5.8, §5.8.1, §5.12, §6. L30 §4.1, §5.12, §5.13. L18 §5.5.                    |
| B1    | L24b §2.1, §4.1, §5.1 to §5.4, §5.8, §5.11, §5.29. L02 §5.10.                     |
| B2    | L24b §4.2, §5.5, §5.6, §5.9, §5.10. L08 §5.7. L20 §5.13.                          |
| B3    | L24b §5.2 on the system client, §5.7, §5.31. L05 §5.14. L09 §5.10. L20 §5.6.      |
| H     | L24b §2.6, §4.3, §5.6, §5.8, §5.13, §5.30. L29 §5.2, §5.6.                        |
| C1    | L24b §4.4 to §4.6, §5.12, §5.14 to §5.16, §5.24, §5.25, §5.27, §5.28. L06 §5.17.  |
| C2    | L24b §4.7, §5.10, §5.17, §5.18, §5.26. L09 §5.20. L21 §5.12. L04 on the fallback. |
| C3    | L24b §4.9, §5.19, §5.32. L08 §5.10. L19 §5.4. L25 §5.2, §5.13.                    |
| C4    | L24b §5.33.1 to §5.33.3. L03 §5.1.1. L16 §5.11. L09 §5.20. R4482.                 |
| D1    | L24b §4.3, §5.20, §5.22, §5.31, §5.34. L23 §5.8, §5.9, §5.11. L15 §5.15.          |
| E1    | L24b §4.8, §5.21, §5.33.4, §5.33.9. L18 §4.4, §5.13. L19 §5.4.                    |
| E2    | L24b §5.22, §5.23, §5.33.5 to §5.33.10. L22 §5.8. L02 on the wipe.                |

### 4.2 Evidence

Levels: **unit** has no I/O. **module** has one module with a temp database and the fake clock.
**composed** has a composed Core. **server** has a real listener on 127.0.0.1 and the real
encryption. **relay** has the real relay. **PWA** has the real bundle in Chromium with a phone
profile. **web** is jsdom. **fake SSH** has the `ssh2` server, which runs commands in a temp home.
**two Cores** has a desktop Core and a host Core over that server (R4471). **container** has OpenSSH
in Docker. **Windows** has OpenSSH Server on the hosted runner. **main** is the Electron main
process with fake windows. **process** starts one real child. **Chromium** has a real browser on
local pages. Where a row names two levels, both must pass.

**A1, the encrypted way in**

| Criterion   | Level          | Evidence                                                                                                 |
| ----------- | -------------- | -------------------------------------------------------------------------------------------------------- |
| L24 AC 1    | unit, server   | Every combination of the `remote.*` settings, flags and variables, then the sockets that are really open |
| L24 AC 2    | server         | Real upgrades and plain requests with a foreign `Origin` and a foreign `Host`                            |
| L24 AC 4    | server         | A silent socket, half a handshake and a wrong first message, on the fake clock                           |
| L24 AC 5    | server         | The tag matrix over every contract path, called through the encrypted channel with all scopes            |
| L24 AC 6, 7 | module         | One token claimed twice, the sixth minute, and claim 21 inside an hour                                   |
| L24 AC 8, 9 | unit           | The published IK vectors, another Core key, and a message replayed, reordered and altered                |
| L24 AC 10   | server         | Time from revocation to close, expiry on the fake clock, code 4401 and a renewal without pairing         |
| L24 AC 11   | server         | A pairing that changes no default                                                                        |
| L24 AC 12   | server         | The socket closes between claim and approval, then between approval and reconnect                        |
| L24 AC 16   | composed       | The three secret calls from a device with each scope                                                     |
| L24 AC 20   | server         | Eleven bad handshakes without the header, then with two header values                                    |
| L24 AC 21   | server         | The certificate read by `X509Certificate`, before and after a network change                             |
| L24 AC 27   | main, composed | A fake power bridge with the setting on and off, and a server that stops                                 |
| L24 AC 40   | composed       | A real backup, a revocation and a restore, once with an unreadable current database                      |
| L02 AC 38   | composed       | The same restore: push rows gone, the count in the confirmation and a refused handshake                  |
| L22 AC 30   | composed       | The snapshot before the first setup and with one device connected                                        |

**A2, what a device may do**

| Criterion | Level    | Evidence                                                                                                 |
| --------- | -------- | -------------------------------------------------------------------------------------------------------- |
| L24 AC 13 | composed | A handler spy that stays silent until the desktop answers, and a device without the opt-in               |
| L01 AC 25 | composed | Every `remote-with-approval` path of the contract parks once                                             |
| L24 AC 14 | composed | A software authenticator with real signatures: no UV, an old counter, another device's call, ten minutes |
| L24 AC 37 | composed | One assertion sent twice, a wrong type, a wrong origin and the challenge that follows                    |
| L24 AC 15 | composed | Fifteen idle minutes, a second connection, a restarted Core and a used challenge                         |
| L24 AC 17 | composed | One run of the action and a pending rule that the device cannot confirm                                  |
| L24 AC 18 | composed | Two answers that start together, in both orders                                                          |
| L24 AC 19 | module   | A push server that decrypts with the device key, a muted device and a second item inside two minutes     |
| L24 AC 30 | server   | Registration outside, inside and after the window, and after `clearWebauthn`                             |
| L24 AC 31 | server   | A credential of a pairing that is approved and of one that is rejected                                   |
| L24 AC 36 | composed | Each of the five ways a grant ends, then the next write, and the two calls that always ask               |
| L24 AC 39 | module   | Each refused form of the endpoint and of the keys, with no stored row, and a redirect                    |
| L03 AC 56 | module   | Loopback and private answers of the resolver, a redirect and a reply over 4 KiB                          |
| L06 AC 66 | composed | Steer and promote from a device into a `full-access` head and an `auto-edit` head                        |
| L09 AC 19 | composed | A valid assertion, `verifiedUntil` after it, and a terminal call that stays pending                      |
| L25 AC 24 | composed | Delays of 0, 3 and none, and the quiet hours, counted at the push server                                 |
| L25 AC 25 | composed | The view and the answer of a `local-desktop` approval as a device                                        |
| L25 AC 32 | composed | One run without credentials and two runs held by one budget: rows, items, notices and pushes counted     |

**A3, relay and PWA**

| Criterion | Level           | Evidence                                                                                                                                                                                                                                               |
| --------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L24 AC 3  | server, relay   | A crawl of every route of the Core server and of the relay : `src/core/remote/server.test.ts`, `packages/relay/src/server.test.ts`                                                                                                                     |
| L24 AC 22 | relay, PWA      | The packed relay as a process with a test CA. Its frame log and its folder are scanned for canaries . Relay half: `src/core/api/compose/m10-relay-packed.test.ts`                                                                                      |
| L24 AC 23 | relay           | A stranger with the room id tries to attach and to complete a handshake : `packages/relay/src/{rooms,server}.test.ts`, `src/core/api/compose/m10-relay.test.ts`                                                                                        |
| L24 AC 24 | PWA             | Pair, reload and reconnect with the key read back from IndexedDB in its wrapped form                                                                                                                                                                   |
| L24 AC 25 | PWA             | An image from blob chunks, and the frame of an HTML artifact                                                                                                                                                                                           |
| L24 AC 26 | PWA             | Two builds of the shell and a spy on the first call                                                                                                                                                                                                    |
| L24 AC 28 | relay           | Room B on a relay for room A, the served bytes against the package, and a manifest that is ignored : `packages/relay/src/{rooms,routes,server}.test.ts`, `src/core/remote/relay/server-relay.test.ts`, `src/core/api/compose/m10-relay-packed.test.ts` |
| L24 AC 29 | PWA             | Two rooms on one origin, with keys stored in both                                                                                                                                                                                                      |
| L24 AC 32 | relay, composed | Signed deliveries to the real L18 listener: off, on, detached and 2 MiB. A scan of the relay log : `packages/relay/src/{ingress,server}.test.ts`, `src/core/api/compose/m10-relay-webhooks.test.ts`                                                    |
| L24 AC 33 | relay, composed | Unannounced, announced and malformed paths, eleven requests in a second, and an answer during a flood : `packages/relay/src/{ingress,routes}.test.ts`, `src/core/api/compose/m10-relay-webhooks.test.ts`                                               |
| L24 AC 34 | PWA             | A fetch, `localStorage` and `indexedDB` from inside the frame                                                                                                                                                                                          |
| L24 AC 35 | relay           | Four strangers and a fifth, a paired device among them, a fifth verified stream and a claimed pairing : `packages/relay/src/rooms.test.ts`, `src/core/api/compose/m10-relay.test.ts`                                                                   |
| L24 AC 38 | relay           | Thirty-one requests to a detached room and one to an unlisted room : `packages/relay/src/{ingress,server}.test.ts`                                                                                                                                     |
| L28 AC 16 | PWA             | The installed shell pairs with a headless Core and answers an approval                                                                                                                                                                                 |
| L30 AC 28 | web             | A command while the state is `reconnecting`: refused at once, no patch, no queue                                                                                                                                                                       |
| L30 AC 29 | PWA             | The waiting service worker takes over before the first call                                                                                                                                                                                            |
| L30 AC 30 | web, PWA        | The state `locked` after an idle time and `ready` after the check, on the same page                                                                                                                                                                    |
| L30 AC 33 | web             | `sandbox`, the first element, a foreign message, a call without a gesture and the flag switched off                                                                                                                                                    |

**B1, hosts and connections**

| Criterion  | Level    | Evidence                                                                                                     |
| ---------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| L24b AC 1  | fake SSH | The test steps against an unknown key and an unchanged table                                                 |
| L24b AC 2  | fake SSH | A changed key and an empty authentication log on the server                                                  |
| L24b AC 3  | fake SSH | A hashed entry found through `HostKeyAlias`                                                                  |
| L24b AC 4  | fake SSH | A spy on spawn before and after the confirmation, and an edited config file                                  |
| L24b AC 5  | fake SSH | Two agent sockets, of which one receives requests                                                            |
| L24b AC 6  | fake SSH | A jump host with its own row and its own key check                                                           |
| L24b AC 13 | fake SSH | Connection counts after a rejected login, a changed key, a disconnect and a restart of the Core              |
| L24b AC 14 | fake SSH | A day on the fake clock without a connection                                                                 |
| L24b AC 18 | module   | The delays of ten attempts on the fake clock with a fixed random source                                      |
| L24b AC 19 | fake SSH | Two jump hosts in a row and a cycle                                                                          |
| L24b AC 25 | fake SSH | Two namespaces in one home folder, then a host that comes back later                                         |
| L24b AC 49 | fake SSH | The requests recorded for a Windows banner and for a server that answers neither driver                      |
| L24b AC 96 | fake SSH | A real export and import into a new data folder, with a socket spy up to `hosts.connect`                     |
| L24b AC 97 | fake SSH | One case for each key rule: mismatch, wrong fingerprint, `@revoked`, `@cert-authority`, `%n` and a jump host |
| L02 AC 31  | composed | An imported archive with every listed row, and a backup with the same rows                                   |
| L22 AC 28  | composed | The counts after a state event, inside 250 ms on the fake clock                                              |

**B2, the workspace over SSH**

| Criterion  | Level               | Evidence                                                                                     |
| ---------- | ------------------- | -------------------------------------------------------------------------------------------- |
| L24b AC 7  | container           | The same argument through users with the login shells `sh`, `bash`, `fish` and `csh`         |
| L24b AC 8  | container           | The environment that a command prints, with forwarding on and off, and a real fetch over SSH |
| L24b AC 9  | container           | `ps -eo args` and a scan of `~/.koda/` while the command runs                                |
| L24b AC 10 | fake SSH            | A cut connection during a run, the hold and the resume                                       |
| L24b AC 11 | container           | A command that ends during the cut and one that is still running at the reconnect            |
| L24b AC 12 | fake SSH            | The recorded pid with another start time                                                     |
| L24b AC 15 | fake SSH            | Audit rows after a probe, metrics, a port list and three tool commands                       |
| L24b AC 16 | fake SSH            | Two runs on a host with one slot                                                             |
| L24b AC 17 | container           | A request from the desktop to a server inside the container                                  |
| L24b AC 20 | container           | A tmux session across a cut and after the close                                              |
| L24b AC 26 | fake SSH, container | The `Workspace` contract suite of L08 on both servers                                        |
| L24b AC 48 | composed            | A device opens a detected port, a metadata address and an undetected port                    |
| L24b AC 95 | container           | Twelve long processes and `MaxSessions 2`, with the time of a tool call and of an abort      |
| L08 AC 32  | fake SSH            | Bytes in both directions and an empty job folder. The same call on `LocalWorkspace`          |
| L08 AC 37  | fake SSH            | The handle on a host without `inotifywait` and on `LocalWorkspace`                           |
| L20 AC 34  | container           | A fetch with and without the forwarded agent, and the environment of an agent command        |
| L22 AC 27  | composed            | Two local terminals, one on a host and an exit                                               |

**B3, agents without a Core on the host**

| Criterion  | Level               | Evidence                                                                                                                                                                                                                                                                                                 |
| ---------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L24b AC 21 | container, composed | A write outside the root, a direct connection, an allowed and a refused domain, the files of Koda and the host without `bwrap` (`compose/m10-host-sandbox.ssh.ts`). The launcher in `hosts/agentless/launch.test.ts`, the profile of a Mac in `mac-script.test.ts`                                       |
| L24b AC 22 | container, composed | A turn through the forward of a socket, through TCP and with both refused, with a watch on the modes of the key file and a look at `ps` (`compose/m10-host-cli.ssh.ts`). The same turns on the fake server in `compose/m10-host-cli-run.test.ts`                                                         |
| L24b AC 23 | fake SSH            | Refused URLs and an empty process log (`compose/m10-projects.test.ts`), the attacks of a repository there (`compose/m10-projects-hostile.test.ts`), trust, a clone, an agent and a rewind (`compose/m10-projects-work.test.ts`)                                                                          |
| L24b AC 24 | container           | A real push that asks for two hosts, and the job folder after it (`compose/m10-projects.ssh.ts`)                                                                                                                                                                                                         |
| L24b AC 61 | container           | The contract suite over the OpenSSH client with a user certificate, and an unchanged `known_hosts` (`workspace/ssh/system.ssh.ts`). The passphrase, the refused directives and the questions in `hosts/ssh/system/system.test.ts`                                                                        |
| L24b AC 67 | container, composed | The sign-in of a fake CLI on port 1455, and the same port taken on the desktop (`compose/m10-host-cli.ssh.ts`, `compose/m10-host-cli.test.ts`)                                                                                                                                                           |
| L24b AC 80 | container, module   | Fifty bad requests each second from another user, the audit rows, a good call meanwhile and a replay that gets 401 (`compose/m10-host-cli.ssh.ts`). Silent connections in `provider-net/runtime-bridge/forward.test.ts`                                                                                  |
| L24b AC 89 | container, helper   | A listener of another user without the key hears only `/challenge` (`compose/m10-host-cli.ssh.ts`). An answer with a wrong MAC in `test/helpers/koda-hook-peer.test.ts`                                                                                                                                  |
| L09 AC 48  | container, composed | The profile in `sandbox/host-fence.test.ts`, a mechanism that stops working and a host with none (`compose/m10-host-sandbox.ssh.ts`), the network of the host after a yes (`compose/m10-host-sandbox.test.ts`)                                                                                           |
| L09 AC 81  | container, composed | A read under `~/.koda/`, the network namespace and one call with `--share-net`. The macOS forward is manual in M15                                                                                                                                                                                       |
| L20 AC 35  | container           | The two-step request of `git push` and the folder after it (`compose/m10-projects.ssh.ts`)                                                                                                                                                                                                               |
| L28 AC 20  | container, composed | The modes offered for each CLI with both forwards refused and with one refused (`compose/m10-host-cli.ssh.ts`, `compose/m10-host-cli-run.test.ts`)                                                                                                                                                       |
| L23 AC 29  | composed, Chromium  | A page of a detected port of the host opened through the forward, the desktop's own port refused and the taint of a download (`compose/m10-host-pages.chromium.test.ts`). The rules of a loan in `compose/m10-host-pages.test.ts`, two runs in one browser in `computer/browser/engine.chromium.test.ts` |

**H, helpers, bundle and Windows**

| Criterion   | Level               | Evidence                                                                                                                                                                                                                                          |
| ----------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L24b AC 27  | fake SSH, container | The real bundle, one changed byte, a bad signature under a test key and the track without a key                                                                                                                                                   |
| L24b AC 47  | container           | A stdio server over the channel, a cut link and a supervisor that was killed first                                                                                                                                                                |
| L24b AC 50  | Windows             | The two arguments, a batch file, the recorded requests and the contract suite                                                                                                                                                                     |
| L24b AC 51  | Windows             | `ping` across a cut, the Job Object, a child process and a terminal                                                                                                                                                                               |
| L24b AC 66  | container           | The probe with and without stream-local forwarding (`compose/m10-host-sandbox.ssh.ts`), and in `hosts/probe/probe.test.ts`                                                                                                                        |
| L24b AC 79  | container           | Both supervisors, a `noexec` home, a silent link loss and a resize, with the process list                                                                                                                                                         |
| L24b AC 81  | Windows             | The helper blocked by policy, the contract suite on tier 2 and a scan for the canary                                                                                                                                                              |
| L24b AC 100 | fake SSH, container | A folder without the marker, one with a wrong marker and a second namespace                                                                                                                                                                       |
| L08 AC 33   | Windows             | The contract suite once for each tier, with the flags of tier 2 asserted                                                                                                                                                                          |
| L08 AC 40   | fake SSH            | A host without a helper build, then without `/bin/sh` supervision                                                                                                                                                                                 |
| L20 AC 41   | fake SSH            | A push of a project through `code` to two hosts on a fake tier 2 host that records each Git, its variables, all command lines and all files (`compose/m10-project-git.test.ts`), and the helper alone (`workspace/ssh/credential-inline.test.ts`) |

**C1, link and mirror**

| Criterion  | Level               | Evidence                                                                                                                                                                                                                        |
| ---------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L24b AC 28 | two Cores           | A run that goes on for sixty seconds without a link, then both event logs compared field by field (`compose/m10-mirror.test.ts`)                                                                                                |
| L24b AC 36 | two Cores, module   | A bad event, "Continue" in a new session, and an event about a run or a message of this desktop (`compose/m10-mirror-protocol.test.ts`). A page with a hole or a number twice (`engine/mirror/mirror.test.ts`)                  |
| L24b AC 41 | two Cores           | A cut after the host accepted, a stop, and the order of the calls at the reconnect (`compose/m10-mirror.test.ts`). The refusal on the host (`compose/m10-host-served.test.ts`)                                                  |
| L24b AC 42 | two Cores           | A lost reply and one run on the host (the same two files)                                                                                                                                                                       |
| L24b AC 43 | two Cores, web, e2e | A message sent without a link, shown once before and after, and its outbox row (`compose/m10-mirror.test.ts`). The words on the screen (`HostConversation.test.tsx`, `e2e/hosts.spec.ts` with axe in both themes and languages) |
| L24b AC 44 | two Cores, contract | One case for each command of L24b §5.24 (`compose/m10-mirror-commands.test.ts`), and a test that every command of L06 that writes a session has its row (`hosts/runs/command-table.test.ts`)                                    |
| L24b AC 72 | two Cores           | An attachment that the host echoes, and bytes with another hash (`compose/m10-mirror-protocol.test.ts`)                                                                                                                         |
| L24b AC 78 | module, two Cores   | A listener without the key and the answers of an earlier challenge (`link/challenge.test.ts`), a recorder on the socket and on the port (`compose/m10-core-link.test.ts`)                                                       |
| L24b AC 88 | module, two Cores   | A client that sends the first message and stops (`host-side/link/service.test.ts`, `compose/m10-core-link.test.ts`)                                                                                                             |
| L24b AC 94 | module, two Cores   | Packets that are dropped, a second desktop, a rival that died and a host Core that was killed (the same files, `hosts/link/core-link.test.ts`)                                                                                  |
| L24b AC 98 | module, two Cores   | Altered metadata in both directions (`link/challenge.test.ts`), equal bundle bytes after a restart, another bundle hash, and two bundles with a hop that the host cannot reach (`compose/m10-mirror-protocol.test.ts`)          |
| L06 AC 45  | module              | The fake `HostRuns` of the criterion, with a transaction that rolls back (`engine/mirror/mirror.test.ts`)                                                                                                                       |
| L25 AC 26  | two Cores           | Search for a mirrored message before and after the deletion (`compose/m10-mirror-commands.test.ts`)                                                                                                                             |
| L14 AC 25  | two Cores           | The mirrored half: a file that a host keeps, its bytes when somebody opens it, and a host that names a file of this computer (`compose/m10-mirror-artifacts.test.ts`)                                                           |
| L20 AC 39  | two Cores, real Git | A fork of a mirrored message in a worktree of the host (`compose/m10-mirror-checkout.test.ts`)                                                                                                                                  |

Limits of C1:

- Both Cores run in one process of the test, and the program of the host is a stand-in that asks for
  the second one. The built host bundle carries a mirrored run in the container test of D1.
- A run of a CLI goes to a host with a Core as `host.unsupported_operation` until D1, and the
  handoff summary of a CLI is not in the history that a host is given.
- `git push`, `git fetch`, forge tools, MCP servers and the variables of an agent need the
  credentials of C2. A commit there with a profile that signs fails with `git.signing_failed`.
- The choices of a transcription are not sent with a recording.
- A steer whose answer is lost can appear although the composer kept the text.
- A bundle that was accepted, but whose answer came only through the feed of the headers, is not
  compared by its hash.
- The path rules of the desktop apply on a host as they are written.
- A file that a host keeps cannot be renamed, shown in its folder, deleted or restored from here. A
  reply in a chat of a bridge carries only the files that are here already (E1).

**C2, money, approvals and credentials**

| Criterion   | Level                | Evidence                                                                                    |
| ----------- | -------------------- | ------------------------------------------------------------------------------------------- |
| L24b AC 29  | two Cores            | Sums before and after a second pull from an old cursor                                      |
| L24b AC 30  | two Cores            | The run cap, the period cap and the sum of commitment and spend at each step                |
| L24b AC 31  | two Cores, server    | The answer of a paired device, an answer that comes late and a second run                   |
| L24b AC 34  | container            | A scan of the host's files, database and bundle for three canaries                          |
| L24b AC 35  | two Cores            | The processes that a host run starts                                                        |
| L24b AC 45  | two Cores            | The time to a pause, the first call at the reconnect and the offline limit                  |
| L24b AC 46  | two Cores            | A usage limit on the first hop and an agent without the consent                             |
| L24b AC 83  | unit                 | A reported cost over the cap                                                                |
| L24b AC 93  | two Cores, container | A foreign id during a live run: rows, approvals, spend and the process list                 |
| L24b AC 104 | module               | A root with two workers and an autonomous run                                               |
| L24b AC 107 | two Cores            | The kill switch on a frozen link and a budget that waits for the reconnect                  |
| L04 AC 35   | two Cores            | The fallback in the bundle, the cool-down on the desktop and the next bundle                |
| L04 AC 36   | two Cores            | A host with a signed-out CLI and the first mirrored event                                   |
| L09 AC 41   | two Cores            | Copies with a wrong claim, a foreign run and a used id. The budget figures of the criterion |
| L15 AC 32   | two Cores, container | The bundle of a run with a local, a host and an HTTP server                                 |
| L21 AC 24   | module               | One row twice, a foreign run and a cost that differs                                        |
| L21 AC 28   | module               | A model outside the bundle, with one event                                                  |
| L21 AC 29   | two Cores            | The rows of a run that fell back once                                                       |
| L21 AC 30   | module               | The same call local and mirrored, a cost three times too high and fees                      |
| L21 AC 32   | module               | A key with a local id, a stored key and a second id                                         |

**C3, home services**

| Criterion   | Level     | Evidence                                                                                             |
| ----------- | --------- | ---------------------------------------------------------------------------------------------------- |
| L24b AC 32  | two Cores | Three home calls without a link, the next model call and the order of the events                     |
| L24b AC 33  | two Cores | A foreign run, an item outside the bundle, a sub-agent and a repeat after 48 hours                   |
| L24b AC 55  | two Cores | A skill, a routine and an MCP call, with a host that claims an approval                              |
| L24b AC 70  | two Cores | 120 calls in three pages, a lost reply and 48 hours                                                  |
| L24b AC 71  | two Cores | A deleted task, both answers, two more pages and call 501                                            |
| L24b AC 87  | two Cores | Each call in flight at a cut, with counts of executions and approvals                                |
| L24b AC 90  | two Cores | Events without a pause during step 5, and a run that ended 40 days ago                               |
| L24b AC 92  | two Cores | A worker of agent B under a root of agent A, and its sub-agent                                       |
| L24b AC 105 | two Cores | A mirror detached before and during step 5                                                           |
| L24b AC 106 | two Cores | A tombstoned root, a timeout, eleven calls at once, a device without the scope and a lost `delegate` |
| L24b AC 111 | two Cores | A replay that nobody waits for, and one that asks first                                              |
| L06 AC 60   | two Cores | The hold, the free slot, the expiry and a restart of the host Core                                   |
| L06 AC 62   | two Cores | The event in the host log and the rows of the desktop during the replay                              |
| L08 AC 31   | two Cores | Three tools online and offline, a search without a snapshot and call 501                             |
| L08 AC 36   | two Cores | An agent that is not installed, with and without `wait`                                              |
| L08 AC 38   | two Cores | A cut during a home approval, a run stopped before the reconnect and a lost reply                    |
| L08 AC 39   | two Cores | Two tasks of two agents and the author of a comment                                                  |
| L09 AC 64   | two Cores | An `ask` tool without a host approval, a workspace write and a worker of the host                    |
| L09 AC 75   | two Cores | The answer after the cut and the repeat of the same call                                             |
| L25 AC 31   | composed  | The rows and items of both families after a rebuild                                                  |

**C4, vault and autonomy**

| Criterion   | Level              | Evidence                                                                                                |
| ----------- | ------------------ | ------------------------------------------------------------------------------------------------------- |
| L24b AC 40  | two Cores          | A due automation with the desktop Core stopped                                                          |
| L24b AC 62  | two Cores          | A page of an automation that is not installed, and one with a used id                                   |
| L24b AC 64  | two Cores          | A rotated key, a key file with mode 0644, the calls on the link and the enabling again                  |
| L24b AC 65  | two Cores          | The order of the calls, and an automation that is due at the reconnect                                  |
| L24b AC 68  | two Cores          | A fake issuer, a cut between exchange and reply, a refresh without the desktop and the revocation       |
| L24b AC 82  | two Cores          | An older copy of the host database and the next link                                                    |
| L24b AC 112 | composed           | A removed account, the list of what is owed and the confirmation                                        |
| L03 AC 31   | two Cores, Windows | Copied rows, the scope of an entry, the mode of the key file and a symlink. The Windows part in its job |
| L03 AC 40   | module             | A crash after each of the three steps, and a lost key file                                              |
| L09 AC 55   | two Cores, relay   | An approval that expires on the host, and a device that answers through the room of the host (R4482)    |

**D1, life of a host Core and its tools**

| Criterion   | Level                          | Evidence                                                                                                                                                                                                                                                 |
| ----------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L24b AC 37  | two Cores                      | Two namespaces with two versions and a second link to one                                                                                                                                                                                                |
| L24b AC 38  | two Cores, container           | Each row of the version table with two Cores and a frozen link (`compose/m10-core-versions.test.ts`, `m10-core-install.test.ts`). Two releases of the real bundle behind OpenSSH: the new one waits for a run of the old one (`compose/m10-core.ssh.ts`) |
| L24b AC 39  | container                      | A restart of the container during a run on the real bundle (`compose/m10-core.ssh.ts`), and the same with two Cores (`compose/m10-mirror-reboot.test.ts`)                                                                                                |
| L24b AC 52  | Windows                        | The real zip, the end of the session, the challenge and a stale port file                                                                                                                                                                                |
| L24b AC 53  | two Cores                      | `compose/m10-mirror-cli.test.ts`: a login of the host, its bridge, two approvals answered on the desktop, and the login file that no Core opened                                                                                                         |
| L24b AC 56  | composed, two Cores, container | `compose/m10-host-runtimes.test.ts`, `m10-host-runtimes-core.test.ts` and `m10-host-runtimes.ssh.ts`: npm and PyPI servers on a host without Node, in both modes, and one changed byte                                                                   |
| L24b AC 84  | two Cores, Chromium            | The approval, a wrong frame, a code in place of the seed and the mirrored snapshot                                                                                                                                                                       |
| L24b AC 108 | two Cores                      | A copied desktop next to the first one                                                                                                                                                                                                                   |
| L24b AC 109 | two Cores                      | One case for each guarantee. The Seatbelt part is manual in M15                                                                                                                                                                                          |
| L24b AC 110 | two Cores, Chromium            | Stores, logs and events of both sides after a take-over                                                                                                                                                                                                  |
| L03 AC 33   | composed                       | A device, an API key, a login and the confirmation. The fill with the switch on and off                                                                                                                                                                  |
| L03 AC 41   | two Cores, Chromium            | The link messages of each case, with the error of R4483                                                                                                                                                                                                  |
| L23 AC 28   | two Cores, Chromium            | A host without a display, a click in the live view and the kill switch                                                                                                                                                                                   |
| L23 AC 31   | two Cores, Chromium            | The card, both origins, the wire and the files of the host                                                                                                                                                                                               |
| L23 AC 32   | unit, process                  | The attribute of each spawned child on the macOS runner, and a connection without the token. The grants are manual in M24                                                                                                                                |
| L23 AC 38   | two Cores, Chromium            | The profile rows of an agent on both machines                                                                                                                                                                                                            |

**E1, installed automations**

| Criterion   | Level     | Evidence                                                                               |
| ----------- | --------- | -------------------------------------------------------------------------------------- |
| L24b AC 54  | two Cores | Both kinds of worker, a cut, an installed template and a repeated start                |
| L24b AC 58  | two Cores | An occurrence during the installation, an uninstall without a link and "Take over now" |
| L24b AC 63  | two Cores | The stored provenance, one write after two flushes and a search in the snapshot        |
| L24b AC 69  | two Cores | A run that ended before the reconnect, and its sub-agent                               |
| L24b AC 73  | two Cores | A cut between the installation and its reply, an unsent install and a tombstone        |
| L24b AC 74  | two Cores | A pause without a link, five failures on the host and `runNow`                         |
| L24b AC 75  | two Cores | A second trigger and a task link on one resource, a late poll and a repeated webhook   |
| L24b AC 85  | two Cores | Three runs of a removed install, and a second sync                                     |
| L24b AC 86  | two Cores | A sub-agent, an automation that fires between steps 4 and 6 and an unread header       |
| L24b AC 91  | two Cores | Both forms of a handled entry in the returned intake                                   |
| L24b AC 102 | two Cores | The order of the last sync and the deletion, and an abandoned host                     |
| L10 AC 29   | two Cores | An agent paused, resumed, archived and deleted without a link                          |
| L22 AC 26   | composed  | The owed pause before and after the reconcile                                          |

**E2, limits and cleanup**

| Criterion   | Level                | Evidence                                                                                        |
| ----------- | -------------------- | ----------------------------------------------------------------------------------------------- |
| L24b AC 57  | two Cores, container | Three hours with the desktop stopped, a scan for the canary and the mode of the key             |
| L24b AC 59  | two Cores            | The kill switch, the lease and the orphan timer, each with its next link                        |
| L24b AC 60  | container            | A user service with lingering in a container that restarts. macOS and Windows are manual in M23 |
| L24b AC 76  | two Cores            | A desktop of the next major, a rolled-back desktop and a client without the key                 |
| L24b AC 77  | two Cores            | An archived host that comes back, and an abandoned host with a fake issuer                      |
| L24b AC 99  | two Cores            | One case for each hole of the state tables                                                      |
| L24b AC 101 | two Cores            | A new data folder and an older copy, with every cursor and the first call                       |
| L24b AC 103 | two Cores            | The owed list and the order of the three calls                                                  |
| L02 AC 35   | two Cores            | A wipe with one host that answers and one that does not                                         |
| L21 AC 27   | two Cores            | A row before and after its mirror, and three runs of a removed install                          |
| L22 AC 25   | composed             | The states over 32 days on the fake clock, by the reconcile and not by the link                 |
| L22 AC 32   | composed             | An exhausted envelope before and after "Raise"                                                  |

### 4.3 Where only a real server counts

`pnpm check` cannot show these. They count from a green `ssh` or `ssh-windows` job at the cited
revision, and the evidence index names the run.

| Reason                                                        | Criteria                                                          |
| ------------------------------------------------------------- | ----------------------------------------------------------------- |
| Login shells, process lists and file modes of a real account  | L24b AC 7, 8, 9, 11, 22, 24, 34, 47, 79, 93. L20 AC 34, 35.       |
| Options of `sshd`: forwarding, `MaxSessions` and certificates | L24b AC 22, 61, 66, 67, 80, 95. L28 AC 20.                        |
| `bwrap` and the network namespace on a host                   | L24b AC 21. L09 AC 48, 81.                                        |
| tmux, a restart, a user service                               | L24b AC 20, 39, 60.                                               |
| The real bundle and the real helpers                          | L24b AC 27, 28, 38, 47, 53, 56, 57, 100. L15 AC 32.               |
| A second network side                                         | L24b AC 17, 26.                                                   |
| Windows                                                       | L24b AC 50, 51, 52, 81. L08 AC 33. The Windows part of L03 AC 31. |

The commands are `pnpm test:ssh` and, on Windows, `pnpm test:ssh:windows`. The tests are in
`test/ssh/**/*.ssh.ts` with a Vitest project for each. Without Docker they are skipped with a
visible notice on a desk and fail in CI.

The shared development machine has the OpenSSH client and the programs of Docker, but no daemon runs
and there is no `sshd`. The hosted image `ubuntu-24.04` has Docker 28, and the job names that label.
The Windows image installs OpenSSH Server as a system capability. The isolated fixture of M6
(`scripts/test-ssh-workspace.sh`) stays for a quick run without Docker. It adds no evidence for a
criterion of this list.

### 4.4 `packages/relay`

| Part           | Content                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source         | `protocol.ts` (frames), `server.ts` (TLS, headers, routes), `rooms.ts`, `streams.ts` (both pools), `ingress.ts`, `limits.ts`, `shell.ts` (the bundled PWA) and `cli.ts`. The clock and the limits are injected.                      |
| Package        | Name `koda-relay`, one binary, `ws` packed into it, `private` until the owner has a registry account. A `Dockerfile` copies the built files on the official Node image.                                                              |
| Build          | `pnpm build:relay` (`scripts/build-relay.ts`) packs the program and the shell of `build:pwa` with a list of SHA-256 values into `release/`.                                                                                          |
| Unit tests     | `packages/relay/src/**/*.test.ts` in a new Vitest project `relay` with the egress guard. `pnpm test` runs it.                                                                                                                        |
| Whole scenario | `pnpm test:relay` packs the package, starts it from the archive and runs the relay half of L24 AC 22. The half with the real bundle is a test of the PWA. CI has no step of its own for it, because `pnpm test` runs the same files. |
| Types and lint | `tsconfig.relay.json` joins `pnpm typecheck`. A lint rule refuses an import from `src`.                                                                                                                                              |

### 4.5 Retests

| Source | Criteria                                                       | Owner  |
| ------ | -------------------------------------------------------------- | ------ |
| M7, H4 | L17 AC 48, 58. L18 AC 43. L19 AC 27, 28, 29, 31.               | C3     |
| M7, H4 | L18 AC 38 to 42, 54, 58, 63, 66, 67, 70.                       | E1     |
| M7, H4 | L18 AC 44, 53, 55.                                             | E2     |
| M7     | L18 AC 51 with the real relay. L18 AC 69 with a paired device. | A3, A2 |
| M8     | The event of L21 AC 33. Focus fields for each device (R4416).  | C2, A1 |
| M6     | L05 AC 22, 29, 36 and 37. L20 AC 38.                           | B3     |
| M6     | L20 AC 29 as a paired device. L20 AC 39 with a mirror.         | A1, C1 |
| M6     | L05 AC 28. L05 AC 30.                                          | C2, D1 |
| M6, M3 | L20 AC 20 and the SSH case of L08 AC 13.                       | B2     |
| M5     | L15 AC 18 and the frames of L30 on the installed PWA.          | A3     |
| M5     | L15 AC 21. L16 AC 15 and 26 over the encrypted channel.        | A2     |
| M5     | L15 AC 33 and 37 without a Core on the host, then with one.    | B3, D1 |
| M5     | L16 AC 25, 30, 31 and 39 with a real host.                     | C4     |
| M1     | The case of L01 AC 7 with a server that listens.               | A1     |
| M4     | The PWA case that the contract leg skips.                      | A3     |

Scenarios of L28 §5.5: S10 with A3, S11 with B2, S18 with B3, S12 with C1, S16 with D1, S19 with E1
and S17 with E2.

## 5. Merge, verification and exit

Merges are serial. Wave 1 is A1, B1, H. Wave 2 is A2, B2, H. Wave 3 is A3, B3, C1. Wave 4 is C2, C3,
C4. Wave 5 is D1, E1, E2. Follow the rules of the [M7 breakdown](m7-work-breakdown.md) §5.1. H is
one owner with two merges: the helpers, the bundle and the installer first, the Windows driver
second.

The critical path is B1, B2, C1, C2, E1, E2. The way in holds it at two points only: L24b AC 31 in
C2 needs a paired device from A2, and L09 AC 55 in C4 needs the relay from A3. H must deliver the
Linux bundle before C1 starts.

| Workload           | Required observation                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------- |
| Handshake (L24 §8) | ≤300 ms on loopback and ≤1 s through the relay. The CPU share of the encryption is reported. |
| L27 B20            | Warm start of the PWA: shell ≤1 s, inbox ≤2 s.                                               |
| L27 B26            | Connect ≤1.5 s, empty command ≤100 ms and 1 MiB read ≤300 ms, p95, in the container.         |
| Mirror             | 1,000 events in ≤2 s, at most 500 in one transaction, with the stall of the loop.            |
| Dispatch           | A run with 5 MiB of new files ≤3 s. Report only.                                             |
| Idle               | No timer, socket or process for remote access or a host that nobody uses.                    |

Exit gate, closed with the [exit record](m10-reports/exit.md):

- [x] Publish the 0.11.0 inventory, the link inventory, nine migrations and the port changes.
- [x] Write the ADRs, with the next free numbers: encrypted channel, relay package, SSH library and
      transports, link protocol, host bundle and helpers, and test means for hosts.
- [x] Write R4458 to R4491 into the log, and the text of R4467, R4468, R4470, R4478, R4482, R4483
      and R4485 into L03, L09, L18, L24, L24b, L28 and L29.
- [x] Account for the 215 criteria, the retests of section 4.5 and the 15 verification references of
      L24b and L29. The two of L29, on the musl build and the attestation, go to M11.
- [x] Record the spikes in `docs/research/spikes`: both versions of `ssh2`, the options of the
      OpenSSH client, start and detach on Windows, encryption speed in Electron and in a phone
      profile, and `bwrap` and systemd inside the container.
- [x] Prove production routes, both contract legs and 32/32 stores. The gates of R4460 are open, and
      the release bundle has no test hook and no control socket.
- [x] Record serial `pnpm check`, `pnpm format:check`, `pnpm build`, `pnpm test:contract:real`,
      `pnpm test:relay`, `pnpm test:ssh`, `pnpm e2e --trace off` and Electron smoke.
- [x] Verify the jobs `check`, `contract`, `helpers`, `ssh` and `ssh-windows` at the cited revision.
      Name the versions of OpenSSH, Docker and Windows.
- [x] Close findings with regression evidence and severity counts by round.
- [x] Update the [handoff](handoff.md), the checklist rows M13, M14, M15, M23 and M24 and the [phase
      plan](logic-phase.pt-BR.md).

Later owners: M11 adds the other bundles and helpers, `koda-desk` for macOS and Windows, the job
`ssh-musl`, the signatures and the publication of the relay.

## 6. What only the owner can show

These parts stay "not verified" until someone runs the step. A test never replaces them.

| Item                                                  | Step in the [manual checklist](../testing/manual-checklist.md)                                                                                                                                                              |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real phones                                           | M13. Pair an iPhone and an Android phone over Tailscale, install the PWA, receive a push and use the biometric check.                                                                                                       |
| The ways in that need a real provider                 | M13 and M14. A tunnel with its own header for the client, `tailscale serve status --json` of the installed version with Funnel off and on, a `.local` name and its certificate on a phone, and `/pair` of an installed app. |
| A public relay                                        | M14. Run the relay on a server with a public certificate, pair a phone on a mobile network and drop the link.                                                                                                               |
| Linux on arm64 and Alpine, macOS and Windows as hosts | M15. Both modes, credential agents, Pageant, hardware keys, jump hosts, Seatbelt and the system client.                                                                                                                     |
| A host that restarts without the desktop              | M23. Lingering on and off, a login on macOS, a logon and S4U on Windows.                                                                                                                                                    |
| Desktop control on a host                             | M24. Screen and input permission of `Koda Desk`, its indicator and the stop.                                                                                                                                                |
| Accounts                                              | A registry account for the relay image and package, and the release key for the signed track.                                                                                                                               |
