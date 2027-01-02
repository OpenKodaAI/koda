# L24b — Remote hosts over SSH (outbound)

## 1. Purpose and scope

Covers machines the user registers so that sessions, tasks, worktrees and terminals run on them,
reached over SSH from this Koda: host registration and authentication, the real connection test,
host-key verification, the link state machine, the `SshWorkspace` implementation of the L08
`Workspace` port, durable remote commands, projects that exist only on a host, port forwarding,
remote terminals, capability detection, metrics, reconnection, holds while offline, the secrets
policy, audit, Linux, macOS and Windows hosts (§5.29, §5.30), agent CLIs on hosts (§5.31),
delegation from host runs (§5.32), and **remote-core mode**: a Koda Core installed on the host that
runs whole runs there while the desktop keeps a mirror, optionally running chosen automations on
its own while the desktop is off (§5.33).

Delivery order in M10 (an order of work, not a scope cut: every row ships):

| Phase       | Ships                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M10 phase 1 | registration, SSH, agentless mode (§5.7) with its sandbox detection, durable remote commands (§5.6), terminals, forwards, probe, metrics, Windows hosts in agentless mode (§5.30), agent CLIs on agentless hosts (§5.31)             |
| M10 phase 2 | remote-core mode (§5.12–§5.28) on all three platforms, CLIs on remote-core hosts, delegation (§5.32), every home service (§5.19), managed runtimes on hosts (§5.34), then "Run on its own" (§5.33) once phase 2's base criteria pass |

Until phase 2 ships, `hosts.mode` accepts only `agentless` (`host.mode_unavailable`, a delivery-order
error that disappears with phase 2) and the `hostlink.*`/`home.*` procedures do not exist. The
desktop may run on any supported OS and reach a host on any of the three (R60).

**Single owner (R50).** This document owns the mirror model, the `hostlink.*`/`home.*` protocol and
every state machine of a host run. Other documents adopt it and link here instead of restating it:

| Topic                                                       | Section here  |
| ----------------------------------------------------------- | ------------- |
| Link procedures (direction, idempotency, failure)           | §3.2          |
| Mirror session state machine                                | §4.5          |
| Host run dispatch, outbox and tombstones                    | §4.6, §5.25   |
| Proxied approvals                                           | §4.7, §5.18   |
| Run bundle (no secret ever persisted)                       | §5.15         |
| Mirror filling and origin                                   | §5.16         |
| Ledger mirroring and budget caps (adopted from L09)         | §5.17         |
| Home services and deferred home writes                      | §5.19         |
| Commands on a mirror session                                | §5.24         |
| Kill switch and offline limit (`hosts.maxOfflineHours`)     | §5.26         |
| Namespace check on mirrored ids                             | §5.27         |
| Reconnect sequence                                          | §5.28         |
| Host platforms and capability detection                     | §5.29         |
| Windows hosts (two tiers: `koda-winsup` or PowerShell, R75) | §5.30         |
| Host paths and who writes each file (R73)                   | §2.6          |
| Install reconciliation, leases and occurrence keys (R78)    | §4.8, §5.33.4 |
| Link authentication (mutual challenge)                      | §5.14         |
| Agent CLIs on hosts (R59)                                   | §5.31         |
| Delegation and channels from host runs (R61)                | §5.32         |
| "Run on its own": autonomous hosts (R62)                    | §5.33         |
| Managed runtimes and MCP servers on hosts (R66, R70)        | §5.34         |
| Model fallback on host runs (R70)                           | §5.15         |
| Sandbox on agentless hosts (R70)                            | §5.7          |

Section numbers in this table are stable link targets (R71): a later edit appends sections and never
renumbers these.

Not covered: the `Workspace` port's interface and how tools use it (L08 §5.7), run states, hold
mechanics, recovery and the session and run tables (L06), guardrail decisions and approvals (L09),
git, worktrees, terminal states and port detection semantics (L20), the vault and child-process
environment (L03, L01 §5.11), the Core lifecycle and single-writer rule (L01, L02), the ledger
(L21), packaging of the `koda-core` bundle (L29), inbound remote access (L24).

Screens served: the status bar Hosts item and popover, the code header `HostMark` ("runs on
<host>"), the sidebar project rows, **new** Settings → Hosts section and host dialog, the target
picker in new conversation / task / worktree dialogs, the mirror banner on host conversations.

## 2. Data model

### 2.1 `hosts`

| Column                      | Type    | Null | Default       | Notes                                                                                                                                                                                                         |
| --------------------------- | ------- | ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | TEXT    | no   | —             | PK, `hst_`; the seeded local row is `hst_local`                                                                                                                                                               |
| `name`                      | TEXT    | no   | —             | unique, 1–40 chars                                                                                                                                                                                            |
| `kind`                      | TEXT    | no   | —             | `local` \| `ssh`                                                                                                                                                                                              |
| `hidden`                    | INTEGER | no   | 0             | 1 = a jump host created from `~/.ssh/config` (§5.2); not a target, listed under "On the way" in the details of each host behind it (R5563)                                                                    |
| `address`                   | TEXT    | yes  | NULL          | hostname or IP; NULL for local                                                                                                                                                                                |
| `port`                      | INTEGER | no   | 22            | 1–65535                                                                                                                                                                                                       |
| `username`                  | TEXT    | yes  | NULL          | NULL = from `~/.ssh/config` or the local user name                                                                                                                                                            |
| `auth`                      | TEXT    | no   | `'agent'`     | `agent` \| `key` \| `password`                                                                                                                                                                                |
| `key_path`                  | TEXT    | yes  | NULL          | absolute path to a private key file (never copied)                                                                                                                                                            |
| `key_passphrase_secret`     | TEXT    | yes  | NULL          | FK `secrets.id`                                                                                                                                                                                               |
| `password_secret`           | TEXT    | yes  | NULL          | FK `secrets.id`                                                                                                                                                                                               |
| `jump_host_id`              | TEXT    | yes  | NULL          | FK `hosts.id` ON DELETE RESTRICT; chain depth ≤ 3; no cycles                                                                                                                                                  |
| `transport`                 | TEXT    | no   | `'ssh2'`      | `ssh2` (built-in) \| `system-ssh` (the user's OpenSSH, opt-in, §5.2)                                                                                                                                          |
| `ssh_config_alias`          | TEXT    | yes  | NULL          | when set, values come from `~/.ssh/config` (§5.2)                                                                                                                                                             |
| `proxy_command_sha256`      | TEXT    | yes  | NULL          | SHA-256 of the expanded `ProxyCommand` the user confirmed; NULL = none confirmed                                                                                                                              |
| `default_dir`               | TEXT    | yes  | NULL          | absolute path on the host; NULL = `$HOME/koda`                                                                                                                                                                |
| `concurrency`               | INTEGER | no   | 2             | 1–16 concurrent runs on this host                                                                                                                                                                             |
| `env`                       | TEXT    | no   | `'[]'`        | JSON `{key, value \| secretRef}[]`, ≤ 50 entries; secret values are `secret://sec_…`                                                                                                                          |
| `mode`                      | TEXT    | no   | `'agentless'` | `agentless` \| `remote-core` (phase 2)                                                                                                                                                                        |
| `namespace`                 | TEXT    | no   | —             | 26-char random base32, generated at create; names this desktop's state on the host (§2.6) and the host-side principal `host:<namespace>`; accepted alphabet `[0-9A-Za-z]{26}` (any base32 alphabet, any case) |
| `host_key_alg`              | TEXT    | yes  | NULL          | e.g. `ssh-ed25519`                                                                                                                                                                                            |
| `host_key_sha256`           | TEXT    | yes  | NULL          | `SHA256:<base64>`                                                                                                                                                                                             |
| `host_key_confirmed_at`     | INTEGER | yes  | NULL          | NULL = not trusted yet                                                                                                                                                                                        |
| `link_block`                | TEXT    | yes  | NULL          | `auth_failed` \| `key_mismatch` \| `needs_user`; persisted so a restart does not retry (§4.1)                                                                                                                 |
| `core_state`                | TEXT    | no   | `'none'`      | §4.3 (phase 2)                                                                                                                                                                                                |
| `core_version`              | TEXT    | yes  | NULL          | installed `koda-core` version for this namespace (phase 2)                                                                                                                                                    |
| `core_link_token_secret`    | TEXT    | yes  | NULL          | FK `secrets.id`; link secret both sides prove knowledge of in the §5.14 challenge; never sent (phase 2)                                                                                                       |
| `agent_forwarding`          | INTEGER | no   | 0             | bool; the forwarded agent reaches only Koda's own git calls on the host (§5.2)                                                                                                                                |
| `keep_connected`            | INTEGER | no   | 0             | bool; when 0 the link closes 10 min after its last use                                                                                                                                                        |
| `capabilities`              | TEXT    | yes  | NULL          | JSON, §5.8                                                                                                                                                                                                    |
| `probed_at`                 | INTEGER | yes  | NULL          |                                                                                                                                                                                                               |
| `last_seen_at`              | INTEGER | yes  | NULL          | last time the link was `online`; shown as "last seen" (no idle probing)                                                                                                                                       |
| `last_error`                | TEXT    | yes  | NULL          | error code of the last failure                                                                                                                                                                                |
| `cleanup_pending`           | INTEGER | no   | 0             | 1 = host-side state could not be removed yet (§5.23); while 1 the connection secrets and link token are kept                                                                                                  |
| `abandoned_at`              | INTEGER | yes  | NULL          | set by `hosts.abandon` (§5.23): the user gave up on the host-side cleanup; secrets then deleted                                                                                                               |
| `platform`                  | TEXT    | yes  | NULL          | `posix` \| `windows`; set by detection (§5.29); NULL until the first probe                                                                                                                                    |
| `autonomy`                  | TEXT    | no   | `'off'`       | `off` \| `on` — "Run on its own" (§5.33, R62); `on` only in `remote-core` mode                                                                                                                                |
| `autonomy_ack_version`      | INTEGER | yes  | NULL          | version of the risk statement the user acknowledged (§5.33); a newer statement asks again                                                                                                                     |
| `autonomy_acked_at`         | INTEGER | yes  | NULL          |                                                                                                                                                                                                               |
| `autonomy_device_path`      | INTEGER | no   | 0             | 1 = paired devices may answer this host through a room of its own (R4482); only while `autonomy = 'on'`                                                                                                       |
| `boot_service`              | TEXT    | no   | `'none'`      | `none` \| `requested` \| `installed` \| `failed` (§5.33.5)                                                                                                                                                    |
| `autonomy_webhook_base`     | TEXT    | yes  | NULL          | public `https://` base URL the user points at the host's webhook listener (§5.33.6)                                                                                                                           |
| `autonomy_max_offline_days` | INTEGER | yes  | 30            | the install lease (R78): 1–365, NULL = "until I change it"; an install whose lease ran out stops firing on the host (§5.33.8)                                                                                 |
| `autonomy_orphan_days`      | INTEGER | yes  | 30            | 1–3650, NULL = never (only after the `hosts.autonomy.orphan_risk` statement); with no desktop for this long the host deletes its vault and key file (§5.33.8)                                                 |
| `autonomy_envelope_pct`     | INTEGER | no   | 20            | 1–100: the part of each budget that applies which the host may spend by itself (§5.33.7, R5001)                                                                                                               |
| `managed_runtimes`          | TEXT    | no   | `'{}'`        | JSON `{ node?: {version, consentedAt}, uv?: {…} }` consented for this host (§5.34)                                                                                                                            |
| `archived_at`               | INTEGER | yes  | NULL          |                                                                                                                                                                                                               |
| `created_at`, `updated_at`  | INTEGER | no   | —             |                                                                                                                                                                                                               |

Indexes: `UNIQUE(name)`, `(archived_at)`. The live status is the in-memory link state (§4.1).

### 2.2 `host_forwards`

| Column        | Type    | Null | Default       | Notes                                  |
| ------------- | ------- | ---- | ------------- | -------------------------------------- |
| `id`          | TEXT    | no   | —             | PK, `pfw_`                             |
| `host_id`     | TEXT    | no   | —             | FK `hosts.id` ON DELETE CASCADE; index |
| `remote_host` | TEXT    | no   | `'127.0.0.1'` | as seen from the host                  |
| `remote_port` | INTEGER | no   | —             |                                        |
| `local_port`  | INTEGER | no   | —             | bound on `127.0.0.1` only              |
| `label`       | TEXT    | yes  | NULL          | from port detection (L20)              |
| `state`       | TEXT    | no   | `'open'`      | `open` \| `closed` \| `error`          |
| `created_by`  | TEXT    | no   | —             | principal                              |
| `created_at`  | INTEGER | no   | —             |                                        |

Unique: `(host_id, remote_host, remote_port) WHERE state='open'`.

### 2.3 `host_sync` (phase 2)

| Column               | Type    | Null | Default | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | ------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host_id`            | TEXT    | no   | —       | PK, FK `hosts.id` ON DELETE CASCADE                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `remote_data_dir_id` | TEXT    | yes  | NULL    | the host Core's data-dir identity: `hello`'s `dataDirId`, which is the host database's `instance.id` (L02 §2.2; a fresh database has a new one); NULL = never seen, or cleared by `hosts.forget` and `resetNamespace` (§5.22, §5.23); a `hello` whose `dataDirId` differs from it, or arrives while it is NULL, or whose `changeSeqHead` is below `remote_change_seq` (a rolled-back database), applies the **new data directory** rule of §5.28 step 1, which resets every other column of this row |
| `remote_change_seq`  | INTEGER | no   | 0       | last host change-feed position processed                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `usage_cursor`       | TEXT    | yes  | NULL    | opaque cursor into the host ledger (§5.17)                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `last_sync_at`       | INTEGER | yes  | NULL    |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `kill_switch_sent`   | TEXT    | yes  | NULL    | `engaged` \| `off`: the last kill-switch state the host acknowledged; NULL = never sent (§5.26)                                                                                                                                                                                                                                                                                                                                                                                                      |
| `kill_switch_seen`   | INTEGER | no   | 0       | up to which time a person here released the switch that was engaged on the host itself (`killSwitchHere`, §5.26)                                                                                                                                                                                                                                                                                                                                                                                     |
| `pending_closes`     | TEXT    | no   | `'[]'`  | JSON `{ session, delete }[]`: the host sessions whose `hostlink.sessions.close` is still owed, and whether the host deletes them (§5.23); or `{ run }`, a run of a deleted conversation whose session the host never named (§4.6 rule 5)                                                                                                                                                                                                                                                             |
| `pending_deletes`    | TEXT    | no   | `'[]'`  | JSON `{ session, messageId, controlId }[]` owed `hostlink.messages.delete` calls (§5.24). `session` is the mirror here, because a message may be deleted before its mirror knows its session of the host                                                                                                                                                                                                                                                                                             |
| `pending_rewinds`    | TEXT    | no   | `'[]'`  | JSON `{ session, messageId, files, force?, digest?, by }[]`: a `hostlink.sessions.rewind` that was sent and not answered so far, one for each mirror (§5.24)                                                                                                                                                                                                                                                                                                                                         |
| `automation_cursor`  | TEXT    | yes  | NULL    | opaque cursor into the host's `automation_runs` (§5.33.9)                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `runs_cursor`        | INTEGER | no   | 0       | `runSeq` of the last host run header processed (`hostlink.runs.after`); compared with the watch's `runsHead` (§5.16)                                                                                                                                                                                                                                                                                                                                                                                 |
| `reconciled_at`      | INTEGER | yes  | NULL    | last successful `hostlink.automations.reconcile` (§5.33.4); the lease of every install renews from it                                                                                                                                                                                                                                                                                                                                                                                                |
| `autonomy_sent`      | TEXT    | yes  | NULL    | JSON of the last `hostlink.autonomy.set`: its time, a digest once the host acknowledged it, and the amounts that the host may hold (§5.33.7); NULL = never sent (§5.33)                                                                                                                                                                                                                                                                                                                              |
| `deferred_acked_seq` | INTEGER | no   | 0       | the last `storedThrough` a flush answer reported; sent back as `ackedSeq` (§5.19)                                                                                                                                                                                                                                                                                                                                                                                                                    |

### 2.4 `host_runs` (phase 2) — dispatch record and outbox

Desktop-side record of every run of a host Core this desktop knows: every **root** run, created
in the same transaction as the local `runs` row (§5.25); every **worker** run of another agent a
host run delegates to on the host (§5.32), created when the desktop builds its bundle, or at run
sync for a worker the host decided while offline; every **autonomous** run an installed automation
started on the host (§5.33); and every **sub**-agent run of the same agent the host starts inside a
run. Autonomous, sub and host-decided worker rows are created by the one run-header feed
(`hostlink.runs.after`, §5.16 "Run headers"; reconnect step 4 is its first execution, §5.28), in
`accepted` or, for a run that already ended, `ended` (R77), before any event, ledger row, approval
or home call of that run is processed. The `home.*` check (§5.19) reads only these rows.

| Column                  | Type    | Null | Default    | Notes                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ------- | ---- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run_id`                | TEXT    | no   | —          | PK, FK `runs.id`; generated on the desktop; the host uses the same run id                                                                                                                                                                                                                                                                                                                                      |
| `host_id`               | TEXT    | no   | —          | FK `hosts.id`; index `(host_id, state)`                                                                                                                                                                                                                                                                                                                                                                        |
| `session_id`            | TEXT    | no   | —          | FK `sessions.id`: the mirror session the run belongs to                                                                                                                                                                                                                                                                                                                                                        |
| `kind`                  | TEXT    | no   | `'root'`   | `root` \| `worker` (§5.32) \| `autonomous` (§5.33) \| `sub` (sub-agent of the same agent); only `root` and desktop-built `worker` rows pass through `outbox`; the header feed creates the others (`start_sent_at` NULL, the host holds them)                                                                                                                                                                   |
| `root_run_id`           | TEXT    | no   | —          | the tree root (kind `root` or `autonomous`): itself for `root` and `autonomous`, the caller's root for `worker` and `sub`; used for caps and committed spend (§5.17), the fan-out count, L21 and the "root is `accepted`" liveness test of §3.2 — never for grants                                                                                                                                             |
| `grants_run_id`         | TEXT    | no   | —          | the nearest run with its own bundle, whose `home_grants` authorise this run's `home.*` calls (§3.2): itself for `root`, `autonomous` and a `worker` built from its own bundle (desktop-built, or an installed delegate target's template); for `sub` and for a host-decided anonymous worker of the caller's own agent, the nearest ancestor that has one (from the header's `parentRunId` chain, §4.6 rule 5) |
| `caller_call_id`        | TEXT    | yes  | NULL       | `worker` only: the `home.workers.start` `callId` that created it (idempotency, §5.32)                                                                                                                                                                                                                                                                                                                          |
| `state`                 | TEXT    | no   | `'outbox'` | §4.6                                                                                                                                                                                                                                                                                                                                                                                                           |
| `input_json`            | TEXT    | yes  | NULL       | the outbox: `{ messageId, blocks, attachments, replyToId? }` of the user's message (R4879); cleared when the host's `message.created` for it is mirrored (§5.25)                                                                                                                                                                                                                                               |
| `bundle_sha256`         | TEXT    | yes  | NULL       | of the run bundle (§5.15); written once, at the first build, together with `model_ids`, `home_grants` and the caps; the bundle bytes are kept as a local blob with this id (it holds no secret), so a repeated `runs.start` re-sends the same bytes; compared with the `bundleSha256` the host's acceptance returns (§4.6 rule 1)                                                                              |
| `model_ids`             | TEXT    | no   | `'[]'`     | JSON array of the model ids of the bundle's `models` chain (for `autonomous` rows, the installed template's at that `rev`); L21 §5.12 rule 2a checks each mirrored ledger row's `model_id` against it                                                                                                                                                                                                          |
| `home_grants`           | TEXT    | no   | `'{}'`     | JSON copy of the bundle's `home` targets and granted home tools (§5.15 `home`): for `autonomous` rows and host-decided workers of an installed delegate target, the installed template's at that `rev`; `sub` rows and host-decided workers of the caller's own agent hold `'{}'` and are checked against their `grants_run_id` row; the only input of the `home.*` check (§3.2)                               |
| `run_cap_micro_usd`     | INTEGER | yes  | NULL       | run budget cap sent with the bundle (§5.17); NULL = the agent has no enabled run budget (R4900); 0 for rows the run-header feed creates (`sub`, host-decided `worker`, `autonomous`), which reserve nothing of their own (§5.17 committed spend)                                                                                                                                                               |
| `period_cap_micro_usd`  | INTEGER | yes  | NULL       | smallest remaining agent-day / workspace-month amount sent with the bundle; NULL = none applies (§5.17)                                                                                                                                                                                                                                                                                                        |
| `cap_basis`             | TEXT    | no   | —          | `billed` \| `equivalent` (L09 §5.13)                                                                                                                                                                                                                                                                                                                                                                           |
| `credentials_expire_at` | INTEGER | yes  | NULL       | earliest expiry among credentials sent; drives refresh (§5.10)                                                                                                                                                                                                                                                                                                                                                 |
| `credentials_sent`      | INTEGER | no   | 0          | bool; set after the first successful `hostlink.runs.credentials`                                                                                                                                                                                                                                                                                                                                               |
| `pending_control`       | TEXT    | yes  | NULL       | `stop` owed to the host (link down when the user stopped, stopped before acceptance, or its mirror became `detached`, §4.5); it stays after the host took the stop, until the row is `ended` (R5332)                                                                                                                                                                                                           |
| `start_sent_at`         | INTEGER | yes  | NULL       | first time `hostlink.runs.start` was sent; NULL = the host has never seen this run                                                                                                                                                                                                                                                                                                                             |
| `dispatched_at`         | INTEGER | yes  | NULL       | when the host accepted                                                                                                                                                                                                                                                                                                                                                                                         |
| `ended_at`              | INTEGER | yes  | NULL       |                                                                                                                                                                                                                                                                                                                                                                                                                |
| `created_at`            | INTEGER | no   | —          | when the desktop created the row (at send, at bundle build, or by the run-header feed)                                                                                                                                                                                                                                                                                                                         |

Index `(host_id, state)`, `(session_id)`. A row is kept 30 days after the later of `ended_at` and
`created_at` (a run that ended long before a late reconnect still gets its full 30 days, edge5#13),
and never while a `deferred_home_calls` row the host still lists or a `host_home_calls` row with
outcome `needs_user` or `pending_approval` names the run.

#### `host_approvals` (phase 2, R4478)

How far the desktop's copy of a host approval came (§4.7, §5.18). `approvals` knows no forwarding,
so its own row ends as `answered`, `expired` or `cancelled`.

| Column                                      | Type                | Null | Default     | Constraints / notes                                                                      |
| ------------------------------------------- | ------------------- | ---- | ----------- | ---------------------------------------------------------------------------------------- |
| `approval_id`                               | TEXT                | no   | —           | PK, FK `approvals.id` ON DELETE CASCADE                                                  |
| `host_id`                                   | TEXT                | no   | —           | FK `hosts.id` ON DELETE CASCADE; index `(host_id, state)` for `pending` and `forwarding` |
| `run_id`                                    | TEXT                | no   | —           | the run on the host; index                                                               |
| `state`                                     | TEXT                | no   | `'pending'` | `pending` \| `forwarding` \| `answered` \| `expired` \| `resolved`                       |
| `answer_json`, `answered_by`, `answered_at` | TEXT, TEXT, INTEGER | yes  | NULL        | the queued answer; all or none                                                           |
| `outcome`                                   | TEXT                | yes  | NULL        | `applied` \| `expired` \| `already_resolved`, as the host reported it                    |
| `reason`                                    | TEXT                | yes  | NULL        | why it closed without an answer, for example `mirror_detached`                           |
| `created_at`, `updated_at`                  | INTEGER             | no   | —           |                                                                                          |

### 2.5 Columns owned by other documents

| Column                                                             | Owner     | Use here                                                                       |
| ------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------ |
| `conversations.host_id`, `sessions.host_id`, `runs.host_id`        | L06 (R21) | execution target; NULL = `hst_local`                                           |
| `sessions.mirror_of`                                               | L06 (R29) | the host Core's session id; non-NULL marks a mirror session                    |
| `sessions.sync_state`                                              | L06 (R29) | `live` \| `behind` \| `detached` (§4.5)                                        |
| `processes.host_id`, `pid`, `pgid`, `proc_start_time`, `exit_code` | L06 §2.6  | durable remote commands (§5.6)                                                 |
| `usage_events.host_id`                                             | L21 (R22) | mirrored ledger rows (§5.17)                                                   |
| `approvals.host_id`, forward state                                 | L09       | proxied approvals (§4.7, §5.18)                                                |
| `integration_accounts.allow_on_hosts`                              | L16       | non-expiring integration tokens on host runs (L16 §5.11)                       |
| `tasks.host_id`, `automations.host_id`, `routines.host_id`         | L17, L18  | inherited target                                                               |
| `repos.host_id`, `worktrees.host_id`, `terminals.host_id`          | L20       | where the project lives                                                        |
| `mcp_servers.host_id`                                              | L15       | stdio servers that run on a host; the "run on host" mark (§5.20)               |
| `automations.runs_on_host`, `automation_runs.origin`               | L18 §5.13 | automations installed on an autonomous host (§5.33)                            |
| `runtime_installs` rows with `host_id`                             | L05       | CLIs detected on a host and their sign-in state (§5.31)                        |
| `runtime_full_access_acks` rows per runtime and target             | L05 (R72) | the `full-access` acknowledgement is per runtime and execution target (§5.31)  |
| `unsandboxed_targets` row keyed by `hst_` id                       | L09 (R72) | the unsandboxed acknowledgement is per host; deleted by `hosts.forget` (§5.23) |
| `integration_host_grants`                                          | L16 (R79) | OAuth grants made for an autonomous host, recorded on the desktop (§5.33.3)    |

### 2.6 Files on the host

Everything Koda writes on a host lives under `~/.koda/` and, except for the shared core binaries,
helpers and runtimes, under this desktop's namespace, so two desktops using one host never share
state (§5.22). This section is the single owner of host paths and of who writes each file (R73);
L05, L15, L20 and L23 link here.

```
~/.koda/                       0700 (Windows: %USERPROFILE%\.koda\, ACL = the SSH user + SYSTEM, §5.30)
  core/<version>/              phase 2: immutable unpacked bundle, shared by namespaces; .complete
  bin/<sha256>/                helpers pinned by SHA-256 in the desktop's build manifest (L29 §5.2):
                               koda-hook (CLI mediation and stream supervisor, §5.6, §5.31), on
                               Windows tier 1 koda-git-credential.exe (L20 §5.6) and koda-winsup.exe
                               (§5.30),
                               koda-netbridge (Linux sandbox egress, §5.7), koda-desk (Linux with X11
                               and Windows, L23 §5.11); shared, read-only
  desk/Koda Desk.app/          macOS hosts only, L23 §5.11: the koda-desk computer-use helper; fixed
                               path that does not change with the core version; app.sha256 beside it
  runtime/<kind>-<version>/    managed Node / uv (§5.34, R66); shared, read-only, checksum-verified
  n/<namespace>/               0700, one per (desktop, host) pair
    run/                       0700: <prc_id>.pid .status .out .err .in .hb ; <id>.cred.d/ (L20 §5.6) ;
                               core.sock (0600) or core.port (port fallback, §5.13, §5.30) ;
                               desk.sock, desk.token, desk.plist (0600, macOS hosts with computer
                               use, L23 §5.11) ;
                               <prc_id>.box/ (§5.7) ; provider-<way>.sock or .port (§5.15) ;
                               rts/<prc_id>/ (0700) per CLI process, named by its L06 `processes` id
    d/<end of the prc_id>/     0700: s, the door of one sandboxed command on a Linux host (§5.7)
    cli/<crd_id>/              isolated CLI config dirs for host sign-ins (§5.31, L05 §5.5)
    mcp/pkgs/<kind>/<name>@<v>/ npm and PyPI servers installed for this namespace (§5.34)
    data/                      phase 2: the host Core's data directory (L02 layout); link.key (0600)
    vault.key, vault.key.next  0600, only with "Run on its own" (§5.33.3, L03 §5.1.1)
    trash/                     L08 deletes on this host
    core-version               phase 2: "<current> <previous>"
```

| Path                                     | Written by                                                                                                                                      | Mode / creation rule                                                                                                                                  | Verified                                                                                                                                                                | Removed by                                                                                                     |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `bin/<sha256>/<helper>`                  | the desktop over SFTP to `<name>.tmp-<ulid>` (open flags carry mode 0700, so no wider window exists), then rename                               | directory 0700, file 0700                                                                                                                             | SHA-256 against the build manifest at every first use per connect                                                                                                       | `hosts.forget` and `storage.wipe` (L02 §5.11) when no other namespace's `core-version` or `run/` names it      |
| `run/rts/<prc_id>/` and its files        | the stdin script of the CLI spawn (§5.31), under `umask 077`: directory, bridge token file, MCP config, settings, appended system prompt        | 0700 directory, 0600 files, created by the script before the CLI starts; never written over SFTP (no create-then-chmod window; Windows: §5.31 item 2) | —                                                                                                                                                                       | the supervisor on exit; the next connect's sweep of `run/` (§5.6 step 6)                                       |
| `d/<last 10 of prc_id>/s`                | sshd, as the listener of the stream-local forward the desktop requests (§5.31)                                                                  | `StreamLocalBindMask` 0177 (sshd default) inside the 0700 directory                                                                                   | —                                                                                                                                                                       | sshd when the forward closes; the supervisor unlinks a stale socket before the forward is requested            |
| `d/<prc>/s`                              | sshd (stream-local forward, §5.7)                                                                                                               | as above                                                                                                                                              | —                                                                                                                                                                       | with the process                                                                                               |
| `run/<prc_id>.*`, `run/<id>.cred.d/`     | the durable wrapper (§5.6) / the L20 §5.6 helper                                                                                                | `umask 077`                                                                                                                                           | —                                                                                                                                                                       | after collection; files older than 7 days at each connect                                                      |
| `run/core.sock`, `run/core.pid`          | the host Core (§5.13); `core.pid` holds `<pid> <start time>` (R4654)                                                                            | 0600 in the 0700 `run/`                                                                                                                               | §5.14 challenge                                                                                                                                                         | the host Core on exit; `hosts.forget`                                                                          |
| `run/core.port`                          | the host Core without stream-local forwarding (§5.13, §5.30): `<port> <pid> <start time>`                                                       | user-only DACL                                                                                                                                        | pid and creation time checked before connecting (§5.14)                                                                                                                 | as `core.sock`                                                                                                 |
| `data/link.key`                          | `hosts.installCore` (§5.13): SHA-256 of the link token                                                                                          | 0600                                                                                                                                                  | —                                                                                                                                                                       | `hosts.forget`, `resetNamespace`                                                                               |
| `vault.key`, `vault.key.next`            | the host Core (L03 §5.1.1)                                                                                                                      | 0600, checked at every load                                                                                                                           | L03 §5.1.1                                                                                                                                                              | turning autonomy off, the orphan timer (§5.33.8), `hosts.forget`                                               |
| `cli/<crd_id>/`                          | the CLI's own login in a sign-in terminal (§5.31)                                                                                               | the CLI's own                                                                                                                                         | —                                                                                                                                                                       | `runtimes.removeLogin` (L05), `hosts.forget`                                                                   |
| `core/<version>/`                        | the install job (§5.13): unpacked to `<version>.tmp-<namespace>-<ulid>/`, `.complete` written there with the tarball's SHA-256, then renamed    | directory 0700; never modified after `.complete` exists                                                                                               | `.complete` compared with the build manifest's SHA-256 before every start of the host Core; a directory without a matching marker is not complete and is unpacked again | after an update when no namespace's `core-version` names it (§5.22); `hosts.forget` when no namespace names it |
| `runtime/<kind>-<version>/`              | `hosts.installRuntime` (§5.34): unpacked to a temporary name, then renamed                                                                      | 0700                                                                                                                                                  | SHA-256 of the download before unpacking (§5.34)                                                                                                                        | when no namespace names it (§5.34); `hosts.forget` when no other namespace uses it                             |
| `n/<ns>/mcp/pkgs/<kind>/<name>@<v>/`     | the L15 §5.1 review install run through the host's `Workspace` (§5.34)                                                                          | 0700                                                                                                                                                  | the L15 lock in `config_hash`                                                                                                                                           | L15 reinstall or removal of the server; `hosts.forget` (with `n/<ns>/`)                                        |
| `n/<ns>/runtimes`                        | the desktop, with the runtimes that it uses there: one `<kind>-<version>` per line, written to a temporary name and renamed (§5.34)             | 0600                                                                                                                                                  | —                                                                                                                                                                       | `hosts.forget`, `resetNamespace`                                                                               |
| `n/<ns>/trash/`                          | `moveToTrash` of L08 on this host                                                                                                               | 0700                                                                                                                                                  | —                                                                                                                                                                       | L08's trash retention, applied by the host's `Workspace` at each connect; `hosts.forget`                       |
| `n/<ns>/core-version`                    | the install job after a successful start of the new version: `<current> <previous>`, written to a temporary name and renamed                    | 0600                                                                                                                                                  | —                                                                                                                                                                       | `hosts.forget`, `resetNamespace`                                                                               |
| `run/<prc_id>.hb`                        | the desktop over SFTP (`setstat` of the mtime every 5 s) for a PTY spawn; the tier-2 `sh` supervisor per frame (§5.6)                           | 0600, created by the stdin script before the supervisor starts                                                                                        | mtime older than 15 s → the supervisor kills the group (§5.6)                                                                                                           | the supervisor on exit; the next connect's sweep of `run/`                                                     |
| `run/provider-<way>.sock`, `.port`       | sshd (stream-local remote forward to a local model server of the desktop, §5.15); the desktop writes `.port` when a TCP forward takes its place | as `bridge.sock`, 0600                                                                                                                                | —                                                                                                                                                                       | with the last run at work that needs the server, or with the link                                              |
| `desk/Koda Desk.app/`, `desk/app.sha256` | the desktop over SFTP, replaced only when its own hash changes (L23 §5.11, L29 §5.2)                                                            | 0700, `app.sha256` 0600                                                                                                                               | the hash of the whole app at every first use per connect, and by the host Core before each start                                                                        | `hosts.forget` with the last namespace                                                                         |
| `run/desk.sock`                          | `koda-desk` (L23 §5.11 item 3), listening for this namespace's host Core                                                                        | 0600 in the 0700 `run/`; every connection presents the per-start token                                                                                | per-start token (L23 §5.11)                                                                                                                                             | `koda-desk` on exit; `hosts.forget`                                                                            |
| `run/desk.token`, `run/desk.plist`       | the host Core before each start of `koda-desk` on macOS (L23 §5.11)                                                                             | 0600                                                                                                                                                  | —                                                                                                                                                                       | `hosts.forget`; replaced by the next start                                                                     |

Boot-service files written only with the §5.33.5 opt-in, outside `~/.koda/`: the systemd user unit
`~/.config/systemd/user/koda-core-<ns>.service` (Linux), the launch agent
`~/Library/LaunchAgents/dev.koda.core.<ns>.plist` (macOS), the scheduled task `\Koda\core-<ns>`
(Windows). Each is removed, for its namespace only, by turning its opt-in off, `hosts.forget` and
`hosts.archive`. The program at the screen (L23 §5.11) leaves no such file: its agent of macOS is
loaded from `run/desk.plist`, and its task of Windows, `koda-desk-<ns>`, goes as soon as the program
has started. The removal of a namespace ends the first and deletes the second, in case a start was cut.

**The app of macOS on its way (R5382).** A desktop build carries `Koda Desk.app` as one file, so that
`hostHelpers` has one size and one hash for it: for each file of the app a line
`<755|644> <size> <path>` and its bytes, sorted by path. The hash is the one of that file, so a file
that is changed, added or removed, or that can run where it could not, gives another one. The desktop
unpacks it here and sends file by file. A path is one of the form `[A-Za-z0-9_][A-Za-z0-9._ -]*`
between slashes, so it never leads out of the folder. There is no form for a link, and a folder with
a link has no hash. The host puts the same file together from what lies there and compares the hash
before the new app takes the place of the old one, and an app that does not pass its own test there
never does. An app with the right hash is not touched, because the permissions of the person hang on
it. `desk/app.sha256` says which app the desktop placed.

### 2.7 Host Core tables (phase 2, in the host Core's own database)

| Table                  | Columns                                                                                                                                                                                                                                                       | Use                                                                                                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `link_tombstones`      | `run_id` TEXT PK, `at` INTEGER                                                                                                                                                                                                                                | runs the desktop cancelled; a later `runs.start` with the id is refused (§5.25); kept 30 days                                                                                                                                                                                                    |
| `link_runs`            | `run_seq` INTEGER PK, `run_id` UNIQUE, `session_id`, `kind`, `bundle_json` NULL, `bundle_sha256` NULL, `models_json` NULL, `install_id` NULL, `occurrence_key` NULL, `created_at`                                                                             | the run headers of `hostlink.runs.after`, in the order in which the runs were made, and what each run was given (§5.16)                                                                                                                                                                          |
| `link_sessions`        | `session_id` TEXT PK, `acked_seq`, `closed_at` NULL, `delete_it`                                                                                                                                                                                              | how far the desktop has each session, and whether it was closed (§5.23)                                                                                                                                                                                                                          |
| `mirror_blobs`         | `message_id`, `blob_id`, `ord`, `file_json`; PK `(message_id, blob_id)`                                                                                                                                                                                       | on the desktop: files of mirrored messages whose bytes are not here yet                                                                                                                                                                                                                          |
| `link_state`           | `key` TEXT PK, `value` TEXT                                                                                                                                                                                                                                   | `lastLinkedAt`, `maxOfflineMs`, `killSwitch`, `switchedHere`, `switchLifted` (§5.26)                                                                                                                                                                                                             |
| `link_dedupe`          | `kind` TEXT, `id` TEXT, `result_json` TEXT, `at`; PK `(kind,id)`                                                                                                                                                                                              | results of `runs.control` by `controlId` and `approvals.answer` by `approvalId`; kept 24 h                                                                                                                                                                                                       |
| `host_vault`           | `ref` TEXT PK, `kind` TEXT, `key_id` BLOB (16 bytes, L03 §5.1.1), `nonce` BLOB, `ciphertext` BLOB, `scope_json` TEXT, `expires_at` INTEGER NULL, `updated_at`                                                                                                 | only with "Run on its own" (§5.33.3): credentials of installed automations, AES-256-GCM under the key in `vault.key`; `scope_json` = the automation ids allowed to use the entry                                                                                                                 |
| `autonomy_state`       | `key` TEXT PK, `value` TEXT                                                                                                                                                                                                                                   | `enabled`, `orphanAfterMs`, `envelope` (budget envelope, §5.33.7), `lastDesktopAt`, `quiesced` (§5.22)                                                                                                                                                                                           |
| `deferred_home_calls`  | `call_id` TEXT PK, `seq` INTEGER UNIQUE, `root_run_id`, `run_id`, `service`, `input_json`, `recorded_at`, `taint_state`, `taint_sources_json`, `instruction_source`, `unattended`, `chain_depth`, `mode`, `result_json` NULL, `state` (`pending` \| `stored`) | §5.19: home writes made while the link was down or in flight when it dropped, with the caller's provenance at call time (R77); replayed in `seq` order at reconnect step 6; a row is deleted only when it is `stored` and a flush request's `ackedSeq` covers its `seq` (§5.19); ≤ 500 `pending` |
| `host_oauth_grants`    | `ref` TEXT PK (vault ref), `token_url`, `client_json`, `access_expires_at` INTEGER                                                                                                                                                                            | only with "Run on its own": OAuth grants made for this host (L16 §5.11 `authorizeHost`); the refresh token is a `host_vault` entry, refreshed by the host itself                                                                                                                                 |
| `worker_results`       | `call_id` TEXT PK, `worker_run_id` TEXT, `result_json` TEXT, `at`                                                                                                                                                                                             | results of desktop-side workers delivered by `hostlink.workers.result` (§5.32); kept until the caller's root run has been terminal 30 days (no shorter time limit, so a result re-sent days later applies once)                                                                                  |
| `link_installs`        | `install_id` TEXT PK, `automation_id`, `generation` INTEGER, `desired` (`installed` \| `paused` \| `removed`), `desired_reason`, `rev`, `template_sha256`, `lease_until` NULL, `resume_after`, `applied_at`                                                   | the desired state as last reconciled (§5.33.4); L18's host tables hold the definition; a lower `generation` than the stored one is ignored                                                                                                                                                       |
| `install_tombstones`   | `install_id` TEXT PK, `automation_id`, `generation`, `intake_json`, `last_scheduled_at`, `dropped_at` (when the desktop left the id out of its list), `at`                                                                                                    | installs the desktop removed (R78); a later desired `installed` for the id is answered `tombstoned`; the intake state is returned in every reconcile until the desktop drops the id from its list; kept 90 days after that                                                                       |
| `link_templates`       | `install_id` TEXT PK, `rev`, `sha256`, `handoff_json` NULL, `intake_json` NULL, `at`                                                                                                                                                                          | what `hostlink.automations.putTemplate` brought and the next reconcile puts to work (§5.33.4)                                                                                                                                                                                                    |
| `link_automation_runs` | `seq` INTEGER PK, `arn_id` UNIQUE, `install_id`, `generation`                                                                                                                                                                                                 | the order in which `hostlink.automations.runsAfter` tells the runs of automations; a clock can go back, so it is not their time                                                                                                                                                                  |

The host Core's other tables are the normal L02 schema; installed automations use L18's own tables
(`automations`, `automation_runs`, `event_polls`, webhooks) in the host database (§5.33.4). Without
"Run on its own" none of them ever holds a credential value (§5.15); with it, credential values
exist on the host only as `host_vault` ciphertext.

### 2.8 Desktop tables for autonomy and delegation (phase 2)

`host_installs` — the desired state of each automation installed on a host (§5.33.4, §4.8, R78).
The desktop owns the desired state; the host reports what it observes; the two meet only in
`hostlink.automations.reconcile`.

| Column                | Type    | Null | Default        | Notes                                                                                                                                                                                                                                                                                           |
| --------------------- | ------- | ---- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `install_id`          | TEXT    | no   | —              | PK, `hin_`; minted by the desktop; never reused (a re-install after a removal mints a new one)                                                                                                                                                                                                  |
| `automation_id`       | TEXT    | no   | —              | unique among rows whose `desired` is not `removed`. Not a foreign key: the row outlives its automation until the host has given back what it ran (R5120)                                                                                                                                        |
| `name`                | TEXT    | no   | `''`           | the name of the automation, for the time when its row is gone                                                                                                                                                                                                                                   |
| `host_id`             | TEXT    | no   | —              | FK `hosts.id`; index                                                                                                                                                                                                                                                                            |
| `state`               | TEXT    | no   | `'installing'` | `installing` \| `installed` \| `uninstall_owed` \| `desktop` (§4.8): never set on its own, always recomputed from `desired`, `generation_acked`, `uninstall_owed` and `forced_at` in the transaction that changes them (L18 §4.4 and the UI read it)                                            |
| `generation`          | INTEGER | no   | 1              | bumped in the transaction of every change of `desired`, `desired_reason`, `rev_wanted` or the lease                                                                                                                                                                                             |
| `generation_acked`    | INTEGER | yes  | NULL           | the highest generation the host reported applied                                                                                                                                                                                                                                                |
| `desired`             | TEXT    | no   | `'installed'`  | `installed` \| `paused` \| `removed`                                                                                                                                                                                                                                                            |
| `desired_reason`      | TEXT    | yes  | NULL           | for `paused`: `user`, `agent_paused`, `agent_archived`, `agent_missing`, `needs_confirmation`, `auto_pause` (adopted from the host), `integration`, `secret`, `import`, `envelope`; for `removed`: `user`, `automation_deleted`, `agent_deleted`, `autonomy_off`, `host_archived`, `taken_over` |
| `rev_wanted`          | INTEGER | no   | —              | the automation's revision the desktop wants installed                                                                                                                                                                                                                                           |
| `rev_installed`       | INTEGER | yes  | NULL           | the revision the host reported                                                                                                                                                                                                                                                                  |
| `template_sha256`     | TEXT    | yes  | NULL           | the digest of the content that this desktop made last (§5.33.4); NULL while none could be made                                                                                                                                                                                                  |
| `facts_json`          | TEXT    | yes  | NULL           | what this desktop reads of that content: the credentials it names, the agents whose policy the host needs, and what the runs of each agent may ask for and cost                                                                                                                                 |
| `install_sent_at`     | INTEGER | yes  | NULL           | first time a reconcile carrying this install left the desktop; NULL = the host can never have seen it                                                                                                                                                                                           |
| `owed_at`             | INTEGER | yes  | NULL           | since when the host has not done what is wanted; NULL when nothing is owed                                                                                                                                                                                                                      |
| `uninstall_owed`      | INTEGER | no   | 0              | bool; 1 from the moment `desired` becomes `removed` with `install_sent_at` set until the host reports the install `removed` or `tombstoned`                                                                                                                                                     |
| `observed_json`       | TEXT    | yes  | NULL           | the host's last report: `{ state, rev, pausedReason?, lastScheduledAt, nextRunAt, consecutiveFailures, leaseUntil }` (§5.33.4)                                                                                                                                                                  |
| `last_error`          | TEXT    | yes  | NULL           | why the content could not be made or was refused; tried again with the next change and the next link                                                                                                                                                                                            |
| `webhook_path`        | TEXT    | yes  | NULL           | the path that the host gave a webhook trigger; the address is `autonomy_webhook_base` before it                                                                                                                                                                                                 |
| `resume_after`        | INTEGER | yes  | NULL           | the last occurrence the desktop fired before the hand-over; the host fires only after it. NULL when it fired none                                                                                                                                                                               |
| `host_last_scheduled` | INTEGER | yes  | NULL           | the newest occurrence the host reported                                                                                                                                                                                                                                                         |
| `forced_at`           | INTEGER | yes  | NULL           | set by "Take over now" (§5.33.4): the desktop fires again before the host confirmed the removal                                                                                                                                                                                                 |
| `intake_json`         | TEXT    | yes  | NULL           | the host's intake state returned with the removal (R82), adopted by L18 in the transaction that moves the row to `desktop`                                                                                                                                                                      |
| `removed_at`          | INTEGER | yes  | NULL           | when a reconcile answer reported the install `removed`, `tombstoned` or `unknown` for a desired removal (§4.8); starts the deletion rule below                                                                                                                                                  |
| `told_at`             | INTEGER | yes  | NULL           | when the inbox item of §4.8 ¹ was made for this order; cleared when nothing is owed any more                                                                                                                                                                                                    |
| `updated_at`          | INTEGER | no   | —              |                                                                                                                                                                                                                                                                                                 |

**Deletion (edge5#1).** A row whose `install_sent_at` is NULL is deleted at once when its removal is
decided (nothing ever left the desktop). Any other row is deleted only when all of these hold:
`desired = 'removed'`, `uninstall_owed = 0`, its intake has been adopted, `removed_at` is set, and
the run-header feed (`runs_cursor`), the automation-run pull (`automation_cursor`) and the ledger
pull (`usage_cursor`) have each been read to the host's head by a pull that **started after
`removed_at`** (§5.28 step 5's completion condition, or the same three heads reached while linked).
The host stops firing an install before it answers the reconcile that removes it (§5.33.4), so
every run it fired for that install, and every ledger row of those runs, has been synced by then;
until the deletion the row is listed in every reconcile, so the host's tombstone and the desktop's
record agree, and the run-header feed accepts autonomous runs naming it (§4.6 rule 5).
**Exception — the host will never answer again.** When the owed cleanup of an archived or forgotten
host has completed, or `hosts.abandon` or a wipe (§5.23) gives up on the host, every remaining row
of that host is settled as if the host had answered `unknown` to a desired removal (§4.8: `desktop`,
empty intake, `removed_at` set) and deleted in the same transaction without the cursor condition;
nothing more can be pulled from that namespace (§4.8 rule 5).

`host_vault_index` — what the desktop has pushed to a host vault (never a value): `host_id`, `ref`,
`kind`, `scope_json`, `pushed_at`, `expires_at`, `state` (`present` \| `put_owed` \| `delete_owed`),
`grant_id` (NULL, or the L16 `integration_host_grants` row of an OAuth grant made for this host,
R79); PK `(host_id, ref)`.

`host_delegations` — workers a host run asked to run on the desktop (§5.32): `call_id` TEXT PK (the
host's `home.workers.start` `callId`), `host_id`, `root_run_id`, `caller_run_id`, `worker_run_id`,
`state` (`running` \| `result_owed` \| `delivered`), `detached` (bool: started at replay after its
caller ended, or at replay for a caller that did not wait, L19 §5.4; §4.9), `result_json` (NULL until the worker ends), `created_at`,
`delivered_at`. Kept 30 days after `delivered`.

`host_home_calls` — the desktop's record of every `home.*` command a host made (R77, §5.19):
`host_id`, `call_id` (PK together), `service`, `root_run_id`, `run_id`, `replayed` (bool), `seq`
(the host's `deferred_home_calls.seq` for a replayed call, else NULL), `outcome` (`applied` \|
`pending_approval` \| `denied` \| `failed` \| `needs_user` \| `discarded`), `result_json`,
`payload_json` (kept while `outcome` is `needs_user` or `pending_approval`: what "Apply now" or the
answered approval executes), `at`. A repeat of a `callId` returns `result_json`, or re-attaches to the
parked approval while `pending_approval`, and executes nothing new. A row is pruned only when no
repeat of the `callId` can come **and** its `outcome` is `applied`, `denied`, `failed` or
`discarded` (§5.19); `needs_user` and `pending_approval` rows stay until `hosts.resolveDeferred` or
the approval resolves them. There is no time-based expiry.

## 3. Contract

### 3.1 Procedures (desktop RPC)

| Name                        | Shape   | Input → Output                                                                                                                                                                                                                                                                                                                                                                                           | Principal                                                                                                                          | Errors                                                                                                                                                                                                 |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hosts.list`                | query   | `{ includeArchived?, includeHidden? }` → `HostView[]`                                                                                                                                                                                                                                                                                                                                                    | remote-allowed                                                                                                                     | —                                                                                                                                                                                                      |
| `hosts.get`                 | query   | `{ id }` → `HostDetailView`                                                                                                                                                                                                                                                                                                                                                                              | remote-allowed                                                                                                                     | `host.not_found`                                                                                                                                                                                       |
| `hosts.sshConfigAliases`    | query   | `{}` → `{ alias, hostName, user?, port?, proxyJump?, proxyCommand?, unsupported: string[] }[]`                                                                                                                                                                                                                                                                                                           | local-only                                                                                                                         | `host.ssh_config_unreadable`                                                                                                                                                                           |
| `hosts.create`              | command | `HostInput` → `HostDetailView` (not yet trusted)                                                                                                                                                                                                                                                                                                                                                         | local-only                                                                                                                         | `host.name_taken`, `host.invalid`, `host.jump_cycle`, `host.mode_unavailable`                                                                                                                          |
| `hosts.update`              | command | `{ id, patch, resetNamespace? }` → view                                                                                                                                                                                                                                                                                                                                                                  | local-only                                                                                                                         | as above, `host.autonomy_on`, `host.busy` (connection or mode change with active runs; `resetNamespace` only with runs that this Core does over the connection)                                        |
| `hosts.archive`             | command | `{ id }` → `{ ok, cleanup: 'done' \| 'pending', owed: HostOwedView }` (connection secrets kept while `pending`, §5.23)                                                                                                                                                                                                                                                                                   | local-only                                                                                                                         | `host.in_use` (lists active runs and worktrees; installed automations do not block: they are removed with reason `host_archived`, §4.8)                                                                |
| `hosts.abandon`             | command | `{ id, confirm: true }` → `{ revoked: { grantId, ok }[], manual: { ref, kind, rotateUrl? }[] }` — gives up the host-side cleanup of an unreachable host (§5.23)                                                                                                                                                                                                                                          | local-only                                                                                                                         | `host.not_found`, `host.abandon_unneeded` (nothing pending)                                                                                                                                            |
| `hosts.owed`                | query   | `{ id? }` → `HostOwedView[]`: per host, owed uninstalls, vault deletes, OAuth grants, cleanup, owed stops (§5.23)                                                                                                                                                                                                                                                                                        | remote-allowed                                                                                                                     | —                                                                                                                                                                                                      |
| `hosts.resolveDeferred`     | command | `{ hostId, callId, action: 'apply' \| 'discard' }` → `{ outcome }`: the needs-you item of a deferred home write that failed on replay (§5.19)                                                                                                                                                                                                                                                            | remote-allowed; `accessFor` (L01 §3.2): device scope `approve`                                                                     | `host.deferred_not_found`, the owner's errors on `apply`                                                                                                                                               |
| `hosts.forget`              | command | `{ id }` → `{ removed: boolean, unreachable: boolean, owed: HostOwedView }` — removes this namespace's host-side state (§5.23)                                                                                                                                                                                                                                                                           | local-only                                                                                                                         | `host.busy`                                                                                                                                                                                            |
| `hosts.test`                | command | `{ id } \| { draft: HostInput }` → `{ steps: TestStep[], hostKey?: {alg, sha256, known: 'match' \| 'unknown' \| 'mismatch'} }`                                                                                                                                                                                                                                                                           | local-only                                                                                                                         | never throws; failures are steps                                                                                                                                                                       |
| `hosts.trustKey`            | command | `{ id, sha256 }` (must equal the fingerprint presented in the latest `hosts.test { id }` or connect attempt for that host, held in memory, §5.3) → view; a key that `known_hosts` revokes is never taken                                                                                                                                                                                                 | local-only                                                                                                                         | `host.key_mismatch_unconfirmed`, `host.key_mismatch` (revoked)                                                                                                                                         |
| `hosts.confirmProxyCommand` | command | `{ id, sha256 }` (must equal the expanded command shown for that host id; a draft is created first, §5.3) → view                                                                                                                                                                                                                                                                                         | local-only                                                                                                                         | `host.proxy_command_unconfirmed`                                                                                                                                                                       |
| `hosts.connect`             | command | `{ id }` → view; the user action that leaves `failed` and `needs_user`                                                                                                                                                                                                                                                                                                                                   | local-only                                                                                                                         | `host.untrusted_key`, `host.auth_failed`, … §6                                                                                                                                                         |
| `hosts.disconnect`          | command | `{ id }` → view                                                                                                                                                                                                                                                                                                                                                                                          | remote-allowed                                                                                                                     | —                                                                                                                                                                                                      |
| `hosts.installCore`         | command | `{ id, portableAckVersion? }` → `{ jobId }` (phase 2); on a host that has a Core: brings the files again, gives it a new link key and starts it. A host that takes the `portable` bundle needs the version of the risk text that the person accepted, else `host.portable_ack_required` (§5.29)                                                                                                          | local-only                                                                                                                         | `host.mode_unavailable` (agentless), `host.busy` (its Core has work), `host.offline`; the job itself ends with `host.unsupported_platform`, `host.install_failed`, `host.disk_full`, `host.core_newer` |
| `hosts.updateCore`          | command | `{ id, whenIdle: boolean, stopRuns?: boolean }` → `{ jobId }` (phase 2); `stopRuns` = "Stop runs and update now" (§5.22)                                                                                                                                                                                                                                                                                 | local-only                                                                                                                         | `host.busy` (`whenIdle: false` without `stopRuns` while it has work), `host.core_newer`, `host.mode_unavailable`, `host.offline`                                                                       |
| `hosts.job`                 | stream  | `{ jobId }` → `{ step, pct, done, error? }`                                                                                                                                                                                                                                                                                                                                                              | local-only                                                                                                                         | `rpc.not_found`                                                                                                                                                                                        |
| `hosts.probe`               | command | `{ id }` → `HostCapabilities`                                                                                                                                                                                                                                                                                                                                                                            | remote-allowed                                                                                                                     | `host.offline`                                                                                                                                                                                         |
| `hosts.metrics`             | stream  | `{ id }` → `{ cpuPct, memUsedBytes, memTotalBytes, diskFreeBytes, diskTotalBytes, load1, at }`                                                                                                                                                                                                                                                                                                           | remote-allowed                                                                                                                     | `host.offline`                                                                                                                                                                                         |
| `hosts.browse`              | query   | `{ id, path }` → `{ entries: { name, kind: 'dir' \| 'link' }[], truncated }` (directories and links only, for pickers; at most 5,000)                                                                                                                                                                                                                                                                    | local-only                                                                                                                         | `host.offline`, `host.path_denied`                                                                                                                                                                     |
| `hosts.forwards.list`       | query   | `{ hostId? }` → `ForwardView[]`                                                                                                                                                                                                                                                                                                                                                                          | remote-allowed                                                                                                                     | —                                                                                                                                                                                                      |
| `hosts.forwards.open`       | command | `{ hostId, remotePort, remoteHost? }` → `ForwardView` (`localUrl`)                                                                                                                                                                                                                                                                                                                                       | remote-allowed; `accessFor` (L01 §3.2): `remote-with-approval` unless `remoteHost` is loopback and `remotePort` is detected (§5.9) | `host.offline`, `host.forward_limit`, `host.local_port_unavailable`, `host.invalid`                                                                                                                    |
| `hosts.forwards.close`      | command | `{ id }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                      | remote-allowed                                                                                                                     | —                                                                                                                                                                                                      |
| `hosts.reattachMirror`      | command | `{ conversationId }` → `{ sessionId }` — opens a new mirror session re-seeded on the host (§4.5); on a host that is agentless again, a session of this Core (phase 2)                                                                                                                                                                                                                                    | remote-allowed                                                                                                                     | `host.offline`, `host.core_incompatible`, `host.core_newer`                                                                                                                                            |
| `code.cloneOnHost`          | command | `{ hostId, url, dir?, gitProfileId? }` → `Repo` (L20 owns the repo record and the argument and URL rules of L20 §5.1)                                                                                                                                                                                                                                                                                    | remote-with-approval                                                                                                               | `host.offline`, `git.clone_failed`, L20 §5.1 errors                                                                                                                                                    |
| `hosts.installRuntime`      | command | `{ id, kind: 'node' \| 'uv' }` → `{ jobId }`: managed runtime on the host after consent (§5.34)                                                                                                                                                                                                                                                                                                          | local-only                                                                                                                         | `host.offline`, `host.install_failed`, `host.unsupported_platform`                                                                                                                                     |
| `hosts.setAutonomy`         | command | `{ id, enabled, ackVersion?, bootService?: boolean, webhookBase?: string \| null, maxOfflineDays?: number \| null, orphanDays?: number \| null, orphanAckVersion?, envelopePct?: number, devicePath?: boolean }` → view (§5.33); `maxOfflineDays` is the install lease (R78)                                                                                                                             | local-only                                                                                                                         | `host.autonomy_requires_core`, `host.autonomy_ack_required`, `host.not_found`                                                                                                                          |
| `hosts.autonomyStatus`      | query   | `{ id }` → `{ enabled, bootService, boot?: { files: { path, text }[], commands, startsAt: 'boot' \| 'login' \| null, adminCommand, failedStep }, installs: { installId, automationId, name, state, desired, desiredReason, revWanted, revInstalled, observed, uninstallOwed, leaseUntil }[], vaultRefs: number, envelope, shareLeftPct?: number, lastSyncAt, quiesced, room: { id, attached } \| null }` | remote-allowed                                                                                                                     | —                                                                                                                                                                                                      |
| `hosts.takeOverAutomation`  | command | `{ automationId, ack: true }` → `{ ok }`: "Take over now" from any state in which the host may fire (§4.8): the install becomes `removed` (`taken_over`), the desktop may fire from now on (occurrences before the take-over are never caught up on the desktop, L18 §5.13.3), and the dialog's statement (`automations.force_takeover_risk`) says both may fire until the host reconnects               | local-only                                                                                                                         | `automation.not_installed`                                                                                                                                                                             |

`TestStep = { id: 'resolve' | 'proxy' | 'tcp' | 'jump' | 'hostkey' | 'auth' | 'platform' | 'shell'
| 'probe' | 'core', ok: boolean, ms: number, errorCode?: string, detail?: { key, params } }`
(`platform` reports the detected driver, §5.29).

`HostView` is the existing `Host` type (`{ id, name, kind, address, status }`) plus, as optional
additions (§9): `mode`, `linkState`, `lastSeenAt`, `error?: { key }`, `metrics?`, `coreVersion?`,
`activeRuns`, `sandbox`, `cleanupPending`, `killSwitchOn` (§5.26).
`error` is the last failure of the connection. For a host with a Core it is also the reason why
that Core does not answer while SSH is `online` (`host.core_down`, `host.link_auth_failed`, …), and
it goes when the Core link is up (R5030).

`HostDetailView` says what a key is compared with, so that no screen guesses (R5561):
`keyCheck?: { verdict: 'match' | 'unknown' | 'changed' | 'revoked', against?: { alg, sha256, from:
'koda' | 'known_hosts' | 'import', file?, line? } }`, present with `shownKey`. `koda` is a key that a
person trusted here, `import` one that came with an archive (§5.3 item 7). `file` (short, with `~`)
and `line` are in it only for `local-desktop`: a device learns nothing about the user's files.
`jumpHostIds?` lists the hosts on the way in the order of the connection, hidden ones too (R5563).

`HostOwedView = { hostId, name, reachable: boolean, lastSeenAt, lastSyncAt, uninstalls: { automationId, name, since? }[],
vaultRefs: { ref, kind, vendor?, rotateUrl? }[], oauthGrants: { grantId, vendor, accountLabel,
status: 'push_owed' | 'active' | 'needs_reauthorize' | 'revoke_owed', revocable: 'endpoint' |
'manual', manualUrl? }[], cleanupPending: boolean, cleanupError?: { code, step?: 'inspect' | 'boot' |
'stop' | 'remove', reason? }, adminUndo?: string, stopsOwed: number, pausesOwed: number,
controlsOwed: number }`. `cleanupError` is why the last removal stopped while it is still owed
(R5433): `reason` is a word of the installer (§5.13), never text of the host. `adminUndo` is the line
that takes back the command of an administrator (§5.33.5, R5434). `oauthGrants` lists every L16 `integration_host_grants` row of the host
whose `status` is not `revoked`, including a `revoke_owed` row whose account was disconnected
(`account_id` null): `accountLabel` is that row's `account_label`, `vendor` its `integration_id`'s
name, so the row stays identifiable until `integrations.confirmHostGrantRevoked` (L16 §5.7, §5.11). `pausesOwed` counts `host_installs` rows with `desired = 'paused'` and
`generation_acked < generation`; `controlsOwed` counts rows with `desired = 'installed'` and
`generation_acked < generation` (an edit, a resume or "Start fresh" the host has not applied, §4.8);
L22 §5.8 reads both for `owedOnHosts`. Archive,
`hosts.forget`, "Delete all data" (L26 §5.6) and "Remove Koda from this computer" (L29 §5.11) show it
for every unreachable host and say what will keep running there (R78); the list can be saved as a
text file (no values).

Ports offered (`core/hosts/ports.ts`): `Workspaces.for(target)` → the L08 `Workspace` for a target;
`HostForwards.list()` (L22 status ports); `HostsPort.wipeRemoteData() → { hostId, removed, unreachable, owed: HostOwedView }[]` (L02's name; used by "Delete all
data", L02 §5.11, L26 §5.6); `DeferredWriteSource.list() → { hostId, callId, service, runId,
conversationId, code, recordedAt }[]` (phase 2: the `host_home_calls` rows with `outcome =
'needs_user'`, §5.19 — including a replayed deferred `delegate` waiting for "Run it now?" (L19
§5.4), which is recorded `needs_user` until the user runs or discards it; L25 rebuilds its
needs-you projection from it, L25 §2.4); and, phase 2,
`HostRuns`, consumed by L06 for every command on a mirror session (§5.24):

| `HostRuns` member                          | Behaviour                                                                                                                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `send(tx, { sessionId, runId, input })`    | inserts the `host_runs` outbox row in L06's transaction that creates the local `runs` row (§5.25)                                                                                            |
| `stop(runId)`, `removeQueued(runId)`       | tombstone or `runs.control(stop)`; never fails because the link is down (§5.25)                                                                                                              |
| `control(runId, action, payload?)`         | `pause`, `resume`, `steer`, `promote` through `hostlink.runs.control`; `host.offline` while the link is down                                                                                 |
| `pendingInputs(sessionId)`                 | the outbox rows whose message the host has not yet echoed, for L06's message list (§5.25)                                                                                                    |
| `isSupported(command)`                     | the §5.24 table against the linked host Core's contract minor; false only for a host older than the procedure (L06 then returns `host.unsupported_operation` until the host Core is updated) |
| `rewind`, `deleteMessage`, `continueQueue` | the §5.24 forwarded commands                                                                                                                                                                 |

### 3.2 Link protocol (phase 2)

The link between the desktop Core and a host Core carries the contract in both directions over one
WebSocket (§5.14). `hostlink.*` and the frozen `system.v1.*` subset (L01 §5.9) are served by the
host Core to its namespace's desktop only (principal `host:<namespace>` on the host side). `home.*`
is served by the desktop to that host Core (principal `host:<hst_id>` on the desktop side) and
nothing else. **This table is the complete list:** an operation on a host run or a mirror session
that has no row here cannot be forwarded (§5.24, R50).

Every call has a 30 s timeout unless stated. "Link down" means the Core link (§4.4) is not
`linked`; the column says what the caller does then. Idempotency is what makes a retry after a lost
reply safe; every command below may be retried after reconnect, and no idempotency record of a
`hostlink.*` or `home.*` command expires by time while the other side may still repeat it (R77):
each is pruned only when the other side has confirmed it will not repeat.

| Name                                 | Dir. | Shape   | Input → Output                                                                                                                                                                                                                                                                                                                                                                                                                           | Idempotency                                                                                                                                                                                   | Link down / failure                                                                                                                                                                                                                                                                                                    |
| ------------------------------------ | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system.v1.version`                  | d→h  | query   | as L01 §3.3 (`{ coreVersion, contractVersion, buildId, platform, arch }`) — frozen                                                                                                                                                                                                                                                                                                                                                       | read                                                                                                                                                                                          | Core link → `absent`                                                                                                                                                                                                                                                                                                   |
| `system.v1.listRuns`                 | d→h  | query   | as L01 §3.3 — frozen; the only run listing while `frozen`                                                                                                                                                                                                                                                                                                                                                                                | read                                                                                                                                                                                          | —                                                                                                                                                                                                                                                                                                                      |
| `system.v1.stopRuns`                 | d→h  | command | as L01 §3.3 — frozen; used while `frozen` or `newer_on_host` (§5.22)                                                                                                                                                                                                                                                                                                                                                                     | stopping a stopped run is a no-op                                                                                                                                                             | owed stops stay in `pending_control`                                                                                                                                                                                                                                                                                   |
| `system.v1.metrics`                  | d→h  | query   | as L01 §3.3 — frozen                                                                                                                                                                                                                                                                                                                                                                                                                     | read                                                                                                                                                                                          | metrics shown as unknown                                                                                                                                                                                                                                                                                               |
| `hostlink.hello`                     | d→h  | query   | `{ contractVersion, desktopVersion, maxOfflineMs, idleExitMs, closedSessionRetentionMs }` → `{ changeSeqHead, schemaVersion, dataDirId, killSwitch, killSwitchHere?, offlinePausedRunIds, vault: 'none' \| 'ok' \| 'key_file_insecure' \| 'host_key_mismatch' \| 'orphan_deleted', quiesced: boolean }`                                                                                                                                  | read; the host stores `maxOfflineMs` (`lastLinkedAt` and `lastDesktopAt` are set when `proofD` verifies and refreshed while that link is open, §5.14, so a `frozen` link counts as a desktop) | Core link → `absent`                                                                                                                                                                                                                                                                                                   |
| `hostlink.runs.after`                | d→h  | query   | `{ after: runSeq, limit ≤ 500 }` → `{ runs: { runSeq, runId, rootRunId, parentRunId?, kind: 'root' \| 'sub' \| 'worker' \| 'autonomous', agentId, hostSessionId, state, installId?, occurrenceKey?, createdAt, endedAt? }[], more }` — every run the namespace holds, in creation order, any state; `runSeq` is assigned in the transaction that creates the run, so a run exists on the host only with its header (§5.16 "Run headers") | read                                                                                                                                                                                          | pull resumes from `host_sync.runs_cursor`                                                                                                                                                                                                                                                                              |
| `hostlink.killSwitch`                | d→h  | command | `{ engaged: boolean, seen? }` → `{ ok, pausedRunIds }`                                                                                                                                                                                                                                                                                                                                                                                   | sets a state; repeating it is a no-op; a release lifts what was engaged on the host up to `seen` (R5616)                                                                                      | owed: `host_sync.kill_switch_sent` differs from the desktop state; sent first on reconnect (§5.26, §5.28)                                                                                                                                                                                                              |
| `hostlink.blobs.have`                | d→h  | query   | `{ ids }` → `{ missing }`                                                                                                                                                                                                                                                                                                                                                                                                                | read                                                                                                                                                                                          | dispatch waits in `outbox`                                                                                                                                                                                                                                                                                             |
| `hostlink.blobs.put`                 | d→h  | command | `{ id, offset, chunk (≤ 256 KiB), final }` → `{ ok }`; SHA-256 verified on `final`                                                                                                                                                                                                                                                                                                                                                       | by `(id, offset)`; a complete blob answers `ok` at once                                                                                                                                       | dispatch waits in `outbox`; partial uploads are resumed from `have`                                                                                                                                                                                                                                                    |
| `hostlink.blobs.read`                | d→h  | query   | `{ id, offset, length ≤ 256 KiB }` → bytes                                                                                                                                                                                                                                                                                                                                                                                               | read                                                                                                                                                                                          | the viewer shows "available when mac-mini reconnects"                                                                                                                                                                                                                                                                  |
| `hostlink.runs.start`                | d→h  | command | `{ bundle: RunBundleV1 }` → `{ hostSessionId, accepted: true, bundleSha256 }` (the SHA-256 of the bundle the host accepted, compared by the desktop, §4.6 rule 1)                                                                                                                                                                                                                                                                        | by `bundle.run.id`: a repeat returns the first answer; a tombstoned id → `host.run_tombstoned`                                                                                                | row stays `dispatching` and is re-sent on reconnect (§4.6)                                                                                                                                                                                                                                                             |
| `hostlink.runs.credentials`          | d→h  | command | `{ runId, credentials: { ref, kind, value, expiresAt?, ttlMs?, fillCallId? }[] }` → `{ ok }`; values held in memory only; `kind: 'vault-fill'` carries one approved fill with `ttlMs: 30000` (a duration counted from receipt on the host's clock, never an absolute time) and is used only after the `filled_sent` answer for its `fillCallId` arrives (§5.20)                                                                          | replaces values by `ref`                                                                                                                                                                      | not owed: re-sent on reconnect only for `accepted` rows without `pending_control` (§5.10); an undelivered fill is not re-sent (the tool fails `computer.secret_not_on_host`)                                                                                                                                           |
| `hostlink.runs.control`              | d→h  | command | `{ runId, controlId, action: 'stop' \| 'pause' \| 'resume' \| 'steer' \| 'promote', payload? }` → `{ ok, known: boolean }`                                                                                                                                                                                                                                                                                                               | by `controlId` (`link_dedupe`); `stop` of an unknown run records a tombstone and returns `known: false`                                                                                       | `stop`: owed (`pending_control`); others fail with `host.offline` (§5.24)                                                                                                                                                                                                                                              |
| `hostlink.runs.budget`               | d→h  | command | `{ runId, periodCapMicroUsd \| null }` → `{ ok }` — a new period cap after the desktop's budget changed, null when no budget limits it any more (§5.17)                                                                                                                                                                                                                                                                                  | sets a value                                                                                                                                                                                  | owed: re-sent on reconnect while the host run is held `budget`                                                                                                                                                                                                                                                         |
| `hostlink.sessions.watch`            | d→h  | stream  | `{ after: changeSeq }` → `{ changeSeq, runsHead, sessions: { hostSessionId, lastSeq }[], usageHead, approvals, killSwitch?, killSwitchHere? }`; `runsHead` = the newest `runSeq` (§5.16 "Run headers")                                                                                                                                                                                                                                   | resumable by `after`                                                                                                                                                                          | mirrors → `behind` (§4.5)                                                                                                                                                                                                                                                                                              |
| `hostlink.sessions.events`           | d→h  | query   | `{ hostSessionId, after, limit ≤ 500 }` → `{ events, skipped, lastSeq, more }`. An event that names a message carries its `files`, and one that shows files of an agent carries `artifacts` (`{ id, name, summary, version, blobId, sizeBytes }`, L14 §5.6, R4909); `skipped` lists the numbers that the host has no event for (R4880)                                                                                                   | read                                                                                                                                                                                          | pull resumes from `last_seq`                                                                                                                                                                                                                                                                                           |
| `hostlink.sessions.ack`              | d→h  | command | `{ hostSessionId, seq }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                                      | monotonic: a lower `seq` is ignored                                                                                                                                                           | re-sent after the next page                                                                                                                                                                                                                                                                                            |
| `hostlink.sessions.close`            | d→h  | command | `{ hostSessionId, delete: boolean }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                          | closing a closed or unknown session is `ok`                                                                                                                                                   | owed in `host_sync.pending_closes` (§5.23)                                                                                                                                                                                                                                                                             |
| `hostlink.usage.after`               | d→h  | query   | `{ cursor?, limit ≤ 1000 }` → `{ rows, cursor }`                                                                                                                                                                                                                                                                                                                                                                                         | read; L21 inserts by `id` (§5.17)                                                                                                                                                             | pull resumes from `usage_cursor`                                                                                                                                                                                                                                                                                       |
| `hostlink.approvals.answer`          | d→h  | command | `{ approvalId, answer, answeredBy, answeredAt }` → `{ outcome: 'applied' \| 'expired' \| 'already_resolved' }`                                                                                                                                                                                                                                                                                                                           | first answer wins on the host; a repeat returns the stored outcome                                                                                                                            | copy stays `forwarding`, re-sent on reconnect (§4.7)                                                                                                                                                                                                                                                                   |
| `hostlink.approvals.retry`           | d→h  | command | `{ approvalId, controlId, by }` → `{ ok: true }` — Retry of an approval that expired there (L09 §5.8.2 item 6). A new approval comes with the watch stream                                                                                                                                                                                                                                                                               | by `controlId`                                                                                                                                                                                | refused `host.offline`                                                                                                                                                                                                                                                                                                 |
| `hostlink.approvals.continueWithout` | d→h  | command | `{ approvalId, controlId, by }` → `{ ok: true }` — the run goes on without the call (L09 §5.8.2 item 6)                                                                                                                                                                                                                                                                                                                                  | by `controlId`                                                                                                                                                                                | refused `host.offline`                                                                                                                                                                                                                                                                                                 |
| `hostlink.inputs.answer`             | d→h  | command | `{ requestId, optionId? \| values?, answeredBy }` → `{ outcome: 'applied' \| 'expired' \| 'already_answered' }` — the answer to `ask_user` or `request_decision` (R4902)                                                                                                                                                                                                                                                                 | first answer wins on the host                                                                                                                                                                 | refused `host.offline`; the question stays open                                                                                                                                                                                                                                                                        |
| `hostlink.shutdown`                  | d→h  | command | `{ drain: boolean }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                                          | a stopping Core answers `ok`                                                                                                                                                                  | `hosts.forget` falls back to killing the pid file's group (§5.23)                                                                                                                                                                                                                                                      |
| `hostlink.sessions.rewind`           | d→h  | command | `{ hostSessionId, controlId, toMessageId, files: 'restore' \| 'keep', force?, expectedConflictDigest? }` → `{ newHostSessionId, composerText, restoredPaths, skippedPaths }` (L06 rewind applied on the host, §5.24)                                                                                                                                                                                                                     | by `controlId`                                                                                                                                                                                | `host.offline` (the action stays available after reconnect)                                                                                                                                                                                                                                                            |
| `hostlink.messages.delete`           | d→h  | command | `{ hostSessionId, controlId, messageId }` → `{ ok }` (L06 §5.16.1 on the host log)                                                                                                                                                                                                                                                                                                                                                       | by `controlId`; deleting a deleted message is `ok`                                                                                                                                            | owed: kept in `host_sync.pending_deletes` and sent on reconnect (§5.24)                                                                                                                                                                                                                                                |
| `hostlink.messages.react`            | d→h  | command | `{ hostSessionId, messageId, emoji, on }` → `{ ok }` (R4882)                                                                                                                                                                                                                                                                                                                                                                             | sets a state                                                                                                                                                                                  | `host.offline`                                                                                                                                                                                                                                                                                                         |
| `hostlink.sessions.checkpoint`       | d→h  | query   | `{ hostSessionId, messageId }` → `{ ref \| null }`: where the files stood at that message, for a fork with its worktree; null when nothing was kept (R4884)                                                                                                                                                                                                                                                                              | read                                                                                                                                                                                          | `host.offline`                                                                                                                                                                                                                                                                                                         |
| `hostlink.queue.continue`            | d→h  | command | `{ hostSessionId, controlId }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                                | by `controlId`                                                                                                                                                                                | `host.offline`                                                                                                                                                                                                                                                                                                         |
| `hostlink.runtimes.list`             | d→h  | query   | `{}` → the host Core's L05 detection rows with sign-in state (§5.31)                                                                                                                                                                                                                                                                                                                                                                     | read                                                                                                                                                                                          | last known list, marked stale                                                                                                                                                                                                                                                                                          |
| `hostlink.workers.result`            | d→h  | command | `{ callId, workerRunId, result }` → `{ ok }`: the result of a desktop-side worker for a host caller (§5.32)                                                                                                                                                                                                                                                                                                                              | by `callId` (`worker_results`, kept until the caller's root has been terminal 30 days)                                                                                                        | owed: `host_delegations.state = 'result_owed'`, sent in the reconnect sequence (§5.28)                                                                                                                                                                                                                                 |
| `hostlink.autonomy.set`              | d→h  | command | `{ enabled, orphanAfterMs \| null, envelope: { agentDay: Record<agt, micro>, workspaceMonth: micro, since?: { agentDay, workspaceMonth }, next?: { agentDay, workspaceMonth } }, webhookBind?, rotateKey?: boolean, policy: PolicySnapshotV1 }` → `{ ok, vaultKey: 'created' \| 'present' \| 'rotated' }`                                                                                                                                | sets a state                                                                                                                                                                                  | owed while the desktop state differs from the last acknowledged one (§5.33); `enabled: true` is sent at step 2, `enabled: false` only at the end of step 3 once every install is reported removed (§5.28); the host refuses `enabled: false` with `host.installs_remain` while it holds an install that is not removed |
| `hostlink.vault.put`                 | d→h  | command | `{ ref, kind, value, scope: autId[], expiresAt?, oauth?: { grantId, tokenUrl, client, accessExpiresAt } }` → `{ ok }` — only while autonomy is enabled; refused with `vault.key_file_insecure` (L03) while the host vault is locked by a failed key-file check, and the desktop then keeps the row `put_owed` (§5.33.3)                                                                                                                  | replaces by `ref`                                                                                                                                                                             | owed: `host_vault_index.state = 'put_owed'`                                                                                                                                                                                                                                                                            |
| `hostlink.deferred.flush`            | d→h  | command | `{ limit ≤ 50, ackedSeq }` → `{ replayed, failed: { callId, code }[], remaining, storedThrough }` — one page: the host first deletes its `stored` rows with `seq` ≤ `ackedSeq`, then replays up to `limit` `pending` rows in `seq` order through their `home.*` procedure and answers when each has a result; `storedThrough` = the highest `seq` with no `pending` row at or below it (§5.19). Timeout `limit` × 40 s                   | by `callId` on both sides: a replayed call is answered from `host_home_calls`, a stored row is not replayed; `ackedSeq` is monotonic                                                          | a page timeout is retried up to 3 times before the link is dropped; the rows stay `pending` (§5.28 step 6)                                                                                                                                                                                                             |
| `hostlink.computer.screencast`       | d→h  | stream  | `{ sessionId }` → `{ jpeg chunk, width, height, seq }` or `{ dialog, fileRefused }` (R5225) — live view of a host browser for take-over (L23 §5.11); frames are never stored as blobs, logged or mirrored                                                                                                                                                                                                                                | `seq` counts the pictures. One that was not shown is not sent again; ends with the take-over                                                                                                  | the live view shows "reconnecting"; the take-over goes on and the view is opened again (R5051)                                                                                                                                                                                                                         |
| `hostlink.computer.input`            | d→h  | command | `{ sessionId, inputId, event }` → `{ ok }` — a click, scroll or key from the desktop's take-over card, dispatched by CDP on the host; input events are never stored, logged or mirrored on either side                                                                                                                                                                                                                                   | by `inputId`                                                                                                                                                                                  | `host.offline`                                                                                                                                                                                                                                                                                                         |
| `hostlink.computer.control`          | d→h  | command | `{ sessionId, controlId, action: done \| stop \| resume }` → `{ ok }`: "I'm done" ends a take-over, `stop` ends the session and `resume` ends a pause (L23 §5.8, §5.11). A session that has ended answers `ok`                                                                                                                                                                                                                           | by `controlId`; it sets a state                                                                                                                                                               | `host.offline`                                                                                                                                                                                                                                                                                                         |
| `hostlink.vault.delete`              | d→h  | command | `{ refs }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                                                    | deleting an absent ref is `ok`                                                                                                                                                                | owed: `host_vault_index.state = 'delete_owed'`                                                                                                                                                                                                                                                                         |
| `hostlink.vault.list`                | d→h  | query   | `{}` → `{ ref, kind, scope, expiresAt, updatedAt }[]` (never a value)                                                                                                                                                                                                                                                                                                                                                                    | read                                                                                                                                                                                          | —                                                                                                                                                                                                                                                                                                                      |
| `hostlink.deviceRoom.set`            | d→h  | command | `{ enabled, rev, relayUrl \| null, devices: { deviceId, publicKey, name, scopes, expiresAt }[] ≤ 50 }` → `{ rev, roomId, publicKey, attached }`. The whole list each time (§5.18.1). Owed                                                                                                                                                                                                                                                |
| `hostlink.deviceRoom.openPairing`    | d→h  | command | `{ pairingId, tokenHash, expiresAt }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                         |
| `hostlink.deviceRoom.pairing`        | d→h  | query   | `{ pairingId, seen?, waitMs ≤ 20 000 }` → `{ state: 'open' \| 'expired' }` or `{ state: 'claimed', publicKey, name, platform, sas }`                                                                                                                                                                                                                                                                                                     |
| `hostlink.deviceRoom.closePairing`   | d→h  | command | `{ pairingId, approved }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                                     |
| `hostlink.automations.reconcile`     | d→h  | command | `{ desired: InstallDesiredV1[], now }` → `{ observed: InstallObservedV1[], needsTemplate: installId[] }` — the complete desired state of this namespace's installs, both directions in one call (§5.33.4, R78)                                                                                                                                                                                                                           | by `(installId, generation)`: a generation not above the stored one changes nothing                                                                                                           | owed: any row with `generation_acked` below `generation` or `uninstall_owed = 1` (§5.28 step 3)                                                                                                                                                                                                                        |
| `hostlink.automations.putTemplate`   | d→h  | command | `{ installId, content: InstallContentV1, handoff, intake? }` → `{ ok }`; `content` = `{ spec: AutomationSpecV1, template: RunTemplateV1, delegateTemplates, trigger, … }`, a `RunTemplateV1` being a `RunBundleV1` without `run`/`session`; `intake` only for an install the host never had; blobs pushed first; ≤ 4 MiB (§5.33.4)                                                                                                       | by `installId`, the `rev` of the spec and the digest; an older `rev` → `host.install_stale`; a tombstoned id → `host.install_tombstoned`                                                      | sent within step 3 before the reconcile that needs it, and for every `needsTemplate` id                                                                                                                                                                                                                                |
| `hostlink.automations.runNow`        | d→h  | command | `{ installId, controlId, kind: 'run_now' \| 'test' }` → `{ ok, arnId }` — `automations.runNow`/`test` of an installed automation (L18)                                                                                                                                                                                                                                                                                                   | by `controlId` (`link_dedupe`)                                                                                                                                                                | `host.offline`: never run on the desktop instead                                                                                                                                                                                                                                                                       |
| `hostlink.automations.runsAfter`     | d→h  | query   | `{ cursor?, limit ≤ 200 }` → `{ rows: automation_runs rows (with `install_id`, `generation`, `occurrence_key`), cursor }`                                                                                                                                                                                                                                                                                                                | read; L18 inserts with `origin = 'host'` under its unique keys                                                                                                                                | pull resumes from `host_sync.automation_cursor`                                                                                                                                                                                                                                                                        |
| `home.memory.search`                 | h→d  | query   | `{ rootRunId, runId, query, limit, kind?, scope?, start? }` → L11 search result, or the recall of a run that begins                                                                                                                                                                                                                                                                                                                      | read                                                                                                                                                                                          | answered from pinned memory and the memory snapshot when there is one, else `host.home_unreachable` (retryable, §5.19)                                                                                                                                                                                                 |
| `home.memory.write`                  | h→d  | command | `{ rootRunId, runId, callId, op, input }` → L11 write result (approvals per L11 and L09 apply on the desktop)                                                                                                                                                                                                                                                                                                                            | `callId`: kept in `host_home_calls` until no repeat can come (§5.19); no 24 h expiry for host calls                                                                                           | deferred by the host (§5.19): recorded with `callId`, tool gets `{ status: 'deferred' }`, replayed at §5.28 step 6                                                                                                                                                                                                     |
| `home.knowledge.search`              | h→d  | query   | `{ rootRunId, runId, query, itemIds?, limit, start? }` → L13 search result, or what is injected into a run that begins                                                                                                                                                                                                                                                                                                                   | read                                                                                                                                                                                          | answered from the installed knowledge copy when there is one, else `host.home_unreachable` (§5.19)                                                                                                                                                                                                                     |
| `home.tasks.call`                    | h→d  | command | `{ rootRunId, runId, callId, tool, input }` → the L17 task tool's result, decided with the calling run's agent (`runId`; `rootRunId` only for the fan-out count, L17 §3.4)                                                                                                                                                                                                                                                               | `callId` as above                                                                                                                                                                             | deferred by the host (§5.19): recorded with `callId`, tool gets `{ status: 'deferred' }`, replayed at §5.28 step 6                                                                                                                                                                                                     |
| `home.blobs.read`                    | h→d  | query   | `{ rootRunId, runId, id, offset, length ≤ 256 KiB }` → bytes (only blobs that this desktop took there for that root run or its session, §5.16)                                                                                                                                                                                                                                                                                           | read                                                                                                                                                                                          | `host.home_unreachable` (retryable)                                                                                                                                                                                                                                                                                    |
| `home.skills.write`                  | h→d  | command | `{ rootRunId, runId, callId, op: 'create' \| 'revise', input }` → the L12 tool result (approvals per L12 and L09 on the desktop; `pending_approval` returned as such)                                                                                                                                                                                                                                                                    | `callId`                                                                                                                                                                                      | deferred by the host (§5.19): recorded with `callId`, tool gets `{ status: 'deferred' }`, replayed at §5.28 step 6                                                                                                                                                                                                     |
| `home.routines.call`                 | h→d  | command | `{ rootRunId, runId, callId, tool, input }` → the L18 §5.15 routine tool result                                                                                                                                                                                                                                                                                                                                                          | `callId`                                                                                                                                                                                      | deferred by the host (§5.19): recorded with `callId`, tool gets `{ status: 'deferred' }`, replayed at §5.28 step 6                                                                                                                                                                                                     |
| `home.workers.start`                 | h→d  | command | `{ rootRunId, runId, callId, tool, input }` → `{ workerRunId, where: 'host', hostSessionId }` or `{ workerRunId, where: 'desktop' }` or the L19 tool result (§5.32)                                                                                                                                                                                                                                                                      | `callId`: a repeat returns the first answer and starts nothing                                                                                                                                | installed delegate targets decided on the host; otherwise deferred as above (§5.32, L19 §5.4)                                                                                                                                                                                                                          |
| `home.mcp.call`                      | h→d  | command | `{ rootRunId, runId, callId, serverId, tool, input, hostDecision }` (`serverId`: an MCP server or an account, R4985) → the L15 tool result of a desktop-side MCP server or integration tool (§5.20); the desktop decides it with its own L09 (R79); an ask parks the call. Timeout: L09 approval expiry + the server's `call_timeout_ms` + 10 s while linked (§5.19 for a link drop)                                                     | `callId`: a repeat returns the stored result or re-attaches to the parked approval (§5.19)                                                                                                    | first made while not linked: `host.home_unreachable` (retryable); in flight when the link dropped: kept open and repeated with the same `callId` after reconnect step 6 (§5.19)                                                                                                                                        |
| `home.vault.requestFill`             | h→d  | command | `{ rootRunId, runId, callId, secretRef, origin, frameOrigin, fields: ('username' \| 'password' \| 'totp')[] }` → `{ status: 'filled_sent' }` or `{ status: 'denied', code }`; the desktop decides and, if allowed, sends the values with `hostlink.runs.credentials` (`kind: 'vault-fill'`) before answering (§5.20, R79). Timeout: L09 approval expiry + 30 s                                                                           | `callId`: a repeat returns the stored answer and sends nothing again (§5.19)                                                                                                                  | first made while not linked: `computer.secret_not_on_host` (L23) with the take-over offer; in flight: repeated after step 6 (§5.19); never deferred                                                                                                                                                                    |

Every `home.*` call is checked on the desktop before its handler (§5.19): `rootRunId` is the tree
root, a `host_runs` row of this host of kind `root` or `autonomous` in state `accepted`, or — only
for a call replayed from `deferred_home_calls` (§5.19) — in `accepted` or `ended`;
`runId` is a `host_runs` row of this host whose `root_run_id` is `rootRunId`; and the tool and the
target (agent memory scope, knowledge item ids, task id, skill id, routine id, worker agent id, MCP
server and tool, vault entry) are checked against the `home_grants` of the calling run's
`grants_run_id` row (§2.4): the run's own bundle for `root`, `autonomous` and a `worker` with its own
bundle, the nearest such ancestor for `sub` and for a host-decided worker of the caller's own agent. Authorisation therefore follows the calling run, like the decision: a
worker of agent B under a root of agent A is checked against B's grants and decided as B; A's grants
never authorise it. A run id with no row is first
looked up by reading the run-header feed to its head once (§5.16 "Run headers": the host creates a
run's header with the run, so a run that can call has one); anything still failing gets
`rpc.forbidden` and a `host.home_denied` audit event naming the `callId`. A **replayed** call that
fails this check (for example a root that is `tombstoned`, which ran briefly before its stop arrived,
§4.6 rule 4) is answered `{ status: 'failed', code: 'rpc.forbidden' }`: the host stores it `stored`
with that result, no needs-you item is raised, and only the audit row records it; "never dropped"
(§5.19) applies to calls that pass the check. A call that passes is **decided by the
desktop** (R79): the desktop's own L09 with the desktop's rules, the caller treated as tainted with
source `{ kind: 'host', ref: <hst_id> }` (L09 §5.15) whatever the host reports, and the host's reported taint, verdict and
provenance used only to add detail (§5.19).

**A stopped run gets nothing more (R5332).** From the moment that a person stopped a run, or the run
at the root of its tree, its host gets no `home.*` answer for it, whatever the host has heard or
says: a call is `rpc.forbidden` with the audit reason `run_stopped`. Two things go on. A `callId`
that this desktop has a row for gets that row's answer again. And a replayed call that has none yet
is answered `host.busy`, so it stays on the host and is decided once the log has said how the run
ended: it was made before the stop, and is not lost. The end of the run itself comes with the log
and the feed of the host, and the result of a worker goes from here to there; neither is a `home.*`
call. **While the kill switch of this desktop or of the host itself is engaged** (L09 §5.16, §5.26)
reads, `home.blobs.read`,
`home.mcp.call` and `home.vault.requestFill` are answered `guardrail.killed`, except for a `callId`
that has its answer here (R5333). The host may not have obeyed the switch, so the desktop does not
rely on it.

There is no host → desktop procedure other than `home.*`: the host cannot create approvals on the
desktop's behalf, change desktop rules or obtain a credential by asking. It can request only one
thing that leads to a credential: the fill of a login entry the bundle grants
(`home.vault.requestFill`), which the desktop decides with its own approval (§5.20). Everything else
it can do is publish its own log, which the desktop pulls and checks (§5.16, §5.27). Credentials
reach a host only by the desktop's decision: per run in memory (§5.10), per approved fill (§5.20),
or, with "Run on its own", pushed by the desktop into the host vault for the automations the user
installed there (§5.33.3).

### 3.3 Domain events

Emitted: `host.created`, `host.updated`, `host.archived` (`{ hostId, cleanup: 'done' | 'pending' }`;
with `pending` the inbox notice `inbox.host_cleanup_owed` that opens the host's `HostOwedView`, L25
§5.2, §5.23), `host.status_changed` (`{ hostId, from,
to }`, `to` ∈ `online` \| `connecting` \| `offline`; the event consumers use for "host came
online/went offline"), `host.connected`, `host.disconnected` (`reason`), `host.needs_user`,
`host.key_trusted`, `host.key_mismatch`, `host.core_installed`, `host.core_updated`, `host.exec`
(audit, §7), `host.home_denied`, `host.forward_opened`, `host.forward_closed`,
`host.mirror_state_changed` (`{ sessionId, from, to, reason? }`, `reason` on `detached`: one of
`invalid_page`, `foreign_id`, `session_unknown`, `data_dir_changed`, `namespace_reset`,
`host_removed`, `mode_changed`), `host.autonomy_changed` (`{ hostId, enabled, bootService }`, persisted, audit 1
year), `host.automation_install_changed` (`{ hostId, automationId, from, to, waiting?, lost? }`, emitted
whenever the derived `state` of §4.8 changes; inbox when `installing` (§4.8 ¹) or `uninstall_owed`
lasts 24 h, and when the host lost an install that it had), `host.runtime_installed` (`{ hostId, kind, version }`, §5.34),
`host.platform_detected` (`{ hostId, platform, driver, windowsTier? }`, §5.29),
`host.link_auth_failed` (`{ hostId, side: 'desktop' | 'host' }`, audit 1 year: a listener failed the
§5.14 challenge), `host.deferred_needs_user` (`{ hostId, callId, service, runId, code }`, §5.19;
inbox needs-you), `host.deferred_resolved` (`{ hostId, callId, outcome: 'applied' | 'discarded' }`,
§5.19; closes that needs-you row), `host.abandoned` (`{ hostId, revoked, manual }`, audit 1 year, §5.23),
`host.vault_orphan_deleted` (`{ hostId, at }`, reported by the host in `hello`, §5.33.8),
`host.vault_used` (`{ hostId, runId, automationId, refs }`, written on the host once for each run and
set of entries that it opens, audit 1 year, L03 §5.1.1). Consumed: `run.started` and `run.completed`/`run.failed`/`run.cancelled` (link
reference counting), `guardrails.kill_engaged` / `guardrails.kill_released` (L09; §5.26),
`power.resumed`, `network.changed` (from main via L01: immediate reconnect attempt).

### 3.4 Error codes (owned here)

`host.not_found`, `host.name_taken`, `host.invalid`, `host.jump_cycle`, `host.busy` (also the
retryable result of a request that waited 30 s for an SSH channel, §5.1), `host.in_use`,
`host.mode_unavailable`, `host.ssh_config_unreadable`, `host.ssh_config_unsupported`,
`host.proxy_command_unconfirmed`, `host.untrusted_key`, `host.key_mismatch`,
`host.key_mismatch_unconfirmed`, `host.auth_failed`, `host.secret_missing`,
`host.auth_interactive_required`, `host.unreachable`, `host.offline`,
`host.place_changed` (not retryable, §5.23.1), `host.path_denied`,
`host.portable_ack_required` (§5.29),
`host.forward_limit`, `host.local_port_unavailable`, `host.disk_full` (a CLI that is not installed on
that host answers L05's `runtime.not_installed`, never "CLIs are not offered on hosts"),
`host.unsupported_platform`, `host.install_failed`, `host.core_down`, `host.core_incompatible`,
`host.core_newer`, `host.link_busy`, `host.bundle_too_large`, `host.provider_unreachable`,
`host.home_unreachable` (retryable), `host.home_denied`, `host.credential_expired` (retryable),
`host.mirror_invalid`, `host.unsupported_operation` (a command on a mirror session with no link
procedure; with §5.24 complete it is returned only by a client newer than the host Core's contract
minor, §5.22), `host.run_tombstoned` (internal: the host refused a start the desktop had cancelled;
never shown, §5.25), `host.windows_policy` (PowerShell in Constrained Language mode or
`powershell.exe` blocked by the host's administrator, §5.30; params `{ policy }`),
`host.forwarding_denied` (host card only: the host's sshd refuses the remote forward a CLI bridge
needs; the session notice and the mode rules are L05's `runtime.bridge_forward_refused`, §5.31),
`host.autonomy_requires_core`, `host.autonomy_on` (a host that works alone, or still holds a
credential, an install or an order of this computer, keeps its Koda: it cannot become agentless
before that is gone, §5.33), `host.autonomy_ack_required` (the risk statement version changed,
§5.33.1), `host.autonomy_not_installed`, `host.install_stale` (internal), `host.install_tombstoned`
(internal: the host holds a tombstone for that `install_id`; the desktop mints a new one, §5.33.4),
`host.boot_service_failed` (params `{ os, step }`, §5.33.5), `host.link_auth_failed` (the other end
of the link failed the §5.14 challenge; nothing was sent), `host.abandon_unneeded`,
`host.deferred_not_found` (a deferrable `home.*` write that finds 500 calls pending has no code of
its own: the run is held `home`, §5.19), `host.bundle_mismatch` (the host
accepted a bundle whose SHA-256 differs from the one the desktop recorded; the run is stopped and
`failed`, §4.6 rule 1), `host.installs_remain` (internal: the host refuses `autonomy.set { enabled:
false }` while it holds an install that is not removed, §5.28 step 3). A CLI not signed in on a host is L05's `provider.cli_signed_out`
(L05 owns sign-in state, §5.31); a delegation asked while the link is down is deferred, not an error
(§5.32).

## 4. State machines

### 4.1 Link (per host, in memory; `link_block` persisted)

| State \ Event                        | need (work or user) | TCP/SSH ok  | key matches      | key unknown      | key mismatch | `hosts.trustKey`                                    | auth ok  | auth rejected | secret missing / interactive prompt in background / proxy command unconfirmed | link lost | backoff timer | idle 10 min                                     | `hosts.connect`            | host edited (connection fields)   | disconnect / archive |
| ------------------------------------ | ------------------- | ----------- | ---------------- | ---------------- | ------------ | --------------------------------------------------- | -------- | ------------- | ----------------------------------------------------------------------------- | --------- | ------------- | ----------------------------------------------- | -------------------------- | --------------------------------- | -------------------- |
| `idle`                               | `connecting`        | —           | —                | —                | —            | —                                                   | —        | —             | —                                                                             | —         | —             | —                                               | `connecting`               | `idle`                            | `idle`               |
| `connecting`                         | —                   | `verifying` | —                | —                | —            | —                                                   | —        | —             | `needs_user` (proxy)                                                          | `backoff` | —             | —                                               | —                          | `idle`                            | `idle`               |
| `verifying`                          | —                   | —           | `authenticating` | `awaiting_trust` | `blocked`    | —                                                   | —        | —             | —                                                                             | `backoff` | —             | —                                               | —                          | `idle`                            | `idle`               |
| `awaiting_trust` (connection closed) | — (work stays held) | —           | —                | —                | —            | `connecting`                                        | —        | —             | —                                                                             | —         | —             | —                                               | —                          | `idle`                            | `idle`               |
| `authenticating`                     | —                   | —           | —                | —                | —            | —                                                   | `online` | `failed`      | `needs_user`                                                                  | `backoff` | —             | —                                               | —                          | `idle`                            | `idle`               |
| `online`                             | —                   | —           | —                | —                | —            | —                                                   | —        | —             | —                                                                             | `backoff` | —             | `idle` (unless `keep_connected` or work active) | —                          | `idle` (refused with active runs) | `idle`               |
| `backoff`                            | —                   | —           | —                | —                | —            | —                                                   | —        | —             | —                                                                             | —         | `connecting`  | —                                               | `connecting`               | `idle`                            | `idle`               |
| `blocked`                            | — (work stays held) | —           | —                | —                | —            | `connecting` (new fingerprint, side-by-side dialog) | —        | —             | —                                                                             | —         | —             | —                                               | —                          | — (key stays blocked)             | — (block kept)       |
| `failed`                             | — (work stays held) | —           | —                | —                | —            | —                                                   | —        | —             | —                                                                             | —         | —             | —                                               | `connecting`               | `idle` (block cleared)            | — (block kept)       |
| `needs_user`                         | — (work stays held) | —           | —                | —                | —            | —                                                   | —        | —             | —                                                                             | —         | —             | —                                               | `connecting` (interactive) | `idle` (block cleared)            | — (block kept)       |

- Entering `failed`, `blocked` or `needs_user` sets `link_block`; it is cleared only by the user
  actions in the table. `disconnect` and archive keep it (the link is already closed in those
  states), so no later `need` can reach authentication through `idle`. `host.place_changed` is the exception for `disconnect`: it asks for no secret, and the next
  attempt looks at the place again (§5.23.1). A Core restart starts a host with `link_block` set in that state, so no
  background work ever retries a rejected password or a changed key (which could lock the account).
- A stored secret that the vault cannot give (`vault.locked`, `vault.unavailable`,
  `vault.unreadable`) ends the attempt in `needs_user` with `host.secret_missing`, for both clients.
  A vault that opens is a person who acted: a host in that state that has a stored secret goes to
  `idle` with its block cleared, and connects when something wants it (R5765).
- `hosts.connect` is interactive: prompts (OTP, passphrase, ProxyCommand confirmation) are shown to
  the user who asked.
- `authenticating` ends when the platform of the host is known (§5.29), so every link that is `online`
  says which driver it takes. A server that answers neither probe goes to `needs_user` with
  `host.unsupported_platform` (R4635).
- `disconnect` and an edit end the attempt too while its first work on the host runs (what is owed
  there, the driver). It changes no state after that, and one link per host is open (R5347).
- Archiving closes the link and the host accepts no further `need`, except the owed cleanup of
  §5.23 while `cleanup_pending = 1` (reconnect steps 1–6 and the cleanup, never a dispatch).
- `Host.status` mapping: `online` → `online`; `connecting`, `verifying`, `authenticating`, `backoff`
  (first 5 attempts) → `connecting`; every other state → `offline`, with `linkState` and
  `lastSeenAt` telling "not connected · last seen 2 h ago" apart from a failure. Idle hosts are not
  probed.
- Triggers: `need` — the Core when work targets the host or a user opens it; `disconnect` —
  `local-desktop` or a device (§3.1 `remote-allowed`); `hosts.trustKey`, `hosts.connect`, host
  edits, archive — `local-desktop`; the rest — `system`.

### 4.2 Durable remote command (phase 1; per `processes` row with `host_id`)

| State \ Event              | wrapper wrote `.pid`                     | `.status` written | link lost  | reconnect: `.status` present | reconnect: alive, same start time                                                                         | reconnect: gone, no `.status`  | cancel / abort                        |
| -------------------------- | ---------------------------------------- | ----------------- | ---------- | ---------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------- |
| `starting`                 | `running`                                | —                 | `unknown`  | —                            | —                                                                                                         | —                              | `killed`                              |
| `running`                  | —                                        | `exited`          | `detached` | —                            | —                                                                                                         | —                              | `killed` (TERM group, KILL after 5 s) |
| `detached`                 | —                                        | —                 | —          | `exited` (outcome known)     | tool call: `killed`, then L08 §4.1 decides the call (R52); shell job or terminal: `running` (re-attached) | `lost` (L08 §4.1 decides, R52) | `killed` on reconnect                 |
| `unknown`                  | —                                        | —                 | —          | `exited`                     | as `detached`                                                                                             | `lost`                         | `killed` on reconnect                 |
| `exited`, `killed`, `lost` | terminal; files removed after collection |

The kill happens before L08 §4.1 settles the call, so nothing re-runs while the original lives. Under
R52 a killed or lost `execute` call ends `cancelled` with result `terminated` and the output so far
(the model is told it may have partly run); only a call whose classes include `send`, `spend`,
`publish` or `delete` becomes outcome unknown and asks. Triggers: the wrapper and the link — `system`; cancel — the run's principal.

In `unknown` the host has not said yet that the command began. The call waits for the next link as in
`detached`, the job counts as one that somebody looks after, and only a host that knows nothing of it
makes it `lost` (R5649).

"Re-attached" is for the Core that started the job. The next Core reads neither the output nor the
end of a shell job of the last one: at its first connection every job that still runs is ended and
its row becomes `lost` (R4681).

### 4.3 Host Core install (phase 2; `hosts.core_state`)

| State \ Event    | install      | every step ok | a step fails                               | the connection breaks meanwhile  | another version, no work | another version, with work | another contract, with work | host schema newer than desktop | this version answers | left ¹ |
| ---------------- | ------------ | ------------- | ------------------------------------------ | -------------------------------- | ------------------------ | -------------------------- | --------------------------- | ------------------------------ | -------------------- | ------ |
| `none`           | `installing` | —             | —                                          | —                                | —                        | —                          | —                           | —                              | —                    | `none` |
| `installing`     | —            | `installed`   | `install_failed`; an update: `installed` ² | `none`; an update: `installed` ² | —                        | `update_pending`           | `incompatible`              | `newer_on_host`                | —                    | `none` |
| `install_failed` | `installing` | —             | —                                          | —                                | —                        | —                          | —                           | —                              | —                    | `none` |
| `installed`      | —            | —             | —                                          | —                                | `installing`             | `update_pending`           | `incompatible`              | `newer_on_host`                | `installed`          | `none` |
| `update_pending` | —            | —             | `installed` ²                              | `installed` ²                    | `installing`             | `update_pending`           | `incompatible`              | `newer_on_host`                | `installed`          | `none` |
| `incompatible`   | —            | —             | `installed` ²                              | `installed` ²                    | `installing`             | `update_pending`           | `incompatible`              | `newer_on_host`                | `installed`          | `none` |
| `newer_on_host`  | —            | —             | —                                          | —                                | `installing`             | `update_pending`           | `incompatible`              | `newer_on_host`                | `installed`          | `none` |

¹ `hosts.forget` is done, `resetNamespace`, or the host is agentless again and its Core was stopped.
² The version before it is at work. A failed step also sets `last_error`. The next SSH connection
tries the update again, this one does not (R5031).

- **Who installs.** `local-desktop` with `hosts.installCore`, or the first message that waits for the
  Core of the host (`system`). A first install that failed waits for a person. In safe mode nothing
  is installed or updated by itself. A host that takes the `portable` bundle gets it from a person
  only: a message there leaves the state at `none`, with `host.portable_ack_required` on the card (§5.29).
- **The host stays at work during an update.** The files of the new version come first. While the
  Core has work the state is `update_pending` (or `incompatible`) and new messages still go there.
  Once it is free the state is `installing`, the old Core stops and the new one starts (§5.13).
- An install that the end of the desktop's own Core cut is `none`, or `installed` for an update, when
  the next one starts.

`hosts.forget` (once its cleanup has run, §5.23) and `resetNamespace` (§5.22) leave this namespace
with no host Core: `core_state = 'none'`, `core_version = NULL`; the next use installs again.
Triggers: install/update — `local-desktop`, the first message, or the automatic rule of §5.22 (`system`).

### 4.4 Core link (phase 2; in memory, only while §4.1 is `online`)

| State \ Event         | SSH `online`                                                                                   | backoff timer (§5.11), SSH still `online`         | socket answers | no socket / dead pid | start ok  | 3 failed starts in 10 min | hello ok | `system.v1.version`: contract major differs          | challenge: `host.link_busy` (the live link answered the host's ping, §5.14 step 3) | ping timeout 45 s / channel closed |
| --------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------- | -------------------- | --------- | ------------------------- | -------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------- |
| `absent`              | `probing`                                                                                      | `probing`                                         | —              | —                    | —         | —                         | —        | —                                                    | —                                                                                  | —                                  |
| `probing`             | —                                                                                              | —                                                 | `handshaking`  | `starting`           | —         | —                         | —        | —                                                    | —                                                                                  | `absent`                           |
| `starting`            | —                                                                                              | —                                                 | —              | —                    | `probing` | `core_down`               | —        | —                                                    | —                                                                                  | `absent`                           |
| `handshaking`         | —                                                                                              | —                                                 | —              | —                    | —         | —                         | `linked` | `frozen` (only `system.v1.*`; mirrors stay `behind`) | `busy`                                                                             | `absent`                           |
| `linked`              | —                                                                                              | —                                                 | —              | —                    | —         | —                         | —        | —                                                    | —                                                                                  | `absent` (mirrors → `behind`)      |
| `busy`                | —                                                                                              | `probing` (a race with a dead link clears itself) | —              | —                    | —         | —                         | —        | —                                                    | —                                                                                  | —                                  |
| `frozen`, `core_down` | leave on SSH link loss (→ `absent`) or user action (`hosts.connect`, update, `resetNamespace`) |

`absent` with the SSH link still `online` (the host Core exited, or the WebSocket alone closed) is
left by the §5.11 backoff timer; `busy` leaves the same way, on SSH link loss, or by user action.
`handshaking` starts with the mutual challenge of §5.14 step 2. A challenge the other end fails ends
the attempt (`absent`, `host.link_auth_failed` audit event) before any `system.v1.*` or `hostlink.*`
frame is sent; the next attempt follows the §5.11 backoff. The challenge also carries the desktop's
contract major and `schemaVersion`; the host acts on them (§5.22 `quiesced`) and counts the link as
its namespace's one link only after `proofD` has verified, so an unauthenticated client can neither
quiesce the host nor hold the link (§5.14).

### 4.5 Mirror session (`sessions.sync_state`, phase 2)

The one state machine of a mirror session; L06 §4.5 adopts it. `sync_state` is NULL on every
non-mirror session.

| State \ Event | created by the desktop (§5.25) | `last_seq` reaches the host's `lastSeq` while linked | host has newer events, Core link not `linked`, or Core link `frozen` | page rejected (§5.16), foreign id (§5.27), host reports the session unknown, `dataDirId` changed, namespace reset, host archived or forgotten, host agentless again | `hosts.reattachMirror`                                                             |
| ------------- | ------------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| —             | `behind` (`mirror_of` NULL)    | —                                                    | —                                                                    | —                                                                                                                                                                   | —                                                                                  |
| `behind`      | —                              | `live`                                               | `behind`                                                             | `detached`                                                                                                                                                          | —                                                                                  |
| `live`        | —                              | `live`                                               | `behind`                                                             | `detached`                                                                                                                                                          | —                                                                                  |
| `detached`    | —                              | —                                                    | —                                                                    | —                                                                                                                                                                   | this session stays `detached`; a new mirror session opens `behind` (§5.16 re-seed) |

- A mirror is created by the desktop, never by the host: the first `sessions.send` on a conversation
  targeting a remote-core host (or `sessions.clear`, or a re-seed) inserts the local `sessions` row
  with `host_id`, `mirror_of = NULL` and `sync_state = 'behind'`. `mirror_of` is set from the
  `hostSessionId` of the first accepted `hostlink.runs.start` and never changes. A host session the
  desktop did not start is mirrored only in two cases, both decided by the desktop from its own
  records, never from the host's claim: the session of a **worker** run whose `host_runs` row the
  desktop created (§5.32), and the session of an **autonomous** run of an automation whose
  `host_installs` row names this host (§5.33.9). The desktop then creates the mirror `behind` and
  sets `mirror_of` from the first page; any other unknown host session is ignored.
- A rewind on a mirror (§5.24) closes the mirror like a local rewind closes its session: the old
  mirror keeps `sync_state` as it was and stops being pulled once its last event is applied; the
  new mirror opens `behind` with `mirror_of = newHostSessionId`.
- `frozen` (contract major differs, §4.4) and `newer_on_host` keep mirrors `behind`, not
  `detached`: the runs keep going on the host and, after the host Core is updated (it migrates its
  own log), the pull resumes from `last_seq` and loses nothing (edge3#10).
- `detached` is final for that session: it stays readable and every write command on it returns
  `run.invalid_transition`; the stop of its runs is done by the detach itself (next bullet).
- **Detach settles the mirror's runs (hosts-a #1, hosts-b #2: one rule, through the tombstone
  path).** In the transaction that moves a mirror to `detached`, for every non-terminal
  `host_runs` row of that session (`outbox`, `dispatching`, `accepted`; any kind):
  - the local `runs` row becomes `cancelled` with `error_code = 'host.mirror_invalid'` (reason
    `mirror_detached`); the desktop appends that terminal event to the detached session's local
    copy, which no longer receives host events;
  - for reasons `invalid_page`, `foreign_id` and `session_unknown`, where the host may still run it:
    a row the host may hold (`start_sent_at` set, or created by the run-header feed) moves to
    `tombstoned` with `pending_control = 'stop'` — sent at once while linked, owed otherwise
    (§5.28 step 2) — and moves to `ended` when the stop is answered (`known` true or false, §4.6);
    an `outbox` row moves straight to `ended`;
  - for `data_dir_changed`, `namespace_reset` and `host_removed`, where the run no longer exists
    for this namespace: the row moves straight to `ended`, nothing owed;
  - for `mode_changed` the Core of the host may come back with the same data, so its stops and
    closes stay owed like for the first three;
  - a message that the host's log never showed keeps its words: its row stays with `input_json`
    (`rejected`, or `tombstoned` while a stop is owed), and the chat shows it as `failed` with
    `host.mirror_invalid`, also below the session that continues. Retry sends it in the next mirror
    and opens that one when nobody did (R5034);
  - the host session id is added to `host_sync.pending_closes` (closing an unknown session is
    `ok`);
  - each `pending` or `forwarding` proxied approval of those runs becomes `resolved` (reason
    `mirror_detached`, §4.7).
    From then on no credential is sent or refreshed for those runs (§4.6 rule 3, §5.10); their
    ledger rows are still pulled and counted (§4.6 rule 4, §5.17); they hold no concurrency slot,
    no `taskLimit` and no committed spend beyond their mirrored rows, and `hosts.update`,
    `hosts.forget` and the automatic update no longer wait for them. `hosts.reattachMirror` can
    therefore never start a second host session beside a run that still works in the same
    directory.
- Every transition emits `host.mirror_state_changed`. Triggers: `system`, except
  `hosts.reattachMirror` (`local-desktop` or a device with `chat`).

### 4.6 Host run dispatch (`host_runs.state`, phase 2)

One row per host run this desktop knows (§2.4): `root` and desktop-built `worker` rows start in
`outbox`; rows of the run-header feed (`sub`, host-decided `worker`, `autonomous`) start in
`accepted` or `ended` (rule 5). The local `runs` row's state is given in brackets; from `accepted`
on it is driven only by mirrored `run.state_changed` events (L06 adopts).

| State \ Event       | link `linked`, slot free (§5.11), desktop kill switch not engaged (L09 §5.16), blobs pushed → `runs.start` sent | `runs.start` answered `accepted`                                                                                                                                | `runs.start` rejected (validation, cap 0, unsupported provider, unreachable primary) | `host.run_tombstoned` or `runs.control(stop)` answered                                             | user `stop` / `removeQueued`                                                          | mirror becomes `detached` (§4.5)                                                                              | link lost                                                 | mirrored run reaches a terminal state |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------- |
| `outbox`            | `dispatching` (`start_sent_at` set)                                                                             | —                                                                                                                                                               | —                                                                                    | —                                                                                                  | `ended` [run `cancelled`], `input_json` cleared; nothing owed (the host never saw it) | `ended` [run `cancelled`]                                                                                     | stays [run held `offline`]                                | —                                     |
| `dispatching`       | —                                                                                                               | `bundleSha256` equals `bundle_sha256`: `accepted` [mirrored]; then credentials (§5.10). Differs: `tombstoned` [run `failed`, `host.bundle_mismatch`], stop owed | `rejected` [run `failed` with the host's code]                                       | —                                                                                                  | `tombstoned` [run `cancelled`], `pending_control = 'stop'`                            | `tombstoned` [run `cancelled`], stop owed; for `data_dir_changed`, `namespace_reset`, `host_removed`: `ended` | stays; `runs.start` re-sent on reconnect [held `offline`] | —                                     |
| `accepted`          | —                                                                                                               | —                                                                                                                                                               | —                                                                                    | stays, and so does `pending_control`, until its log shows the end (R5332); `known: false`: `ended` | `runs.control(stop)` now, or `pending_control = 'stop'` while the link is down        | as `dispatching`                                                                                              | stays (the run continues on the host)                     | `ended`                               |
| `tombstoned`        | —                                                                                                               | `runs.control(stop)` sent at once; no credential is sent                                                                                                        | —                                                                                    | `ended` (`pending_control` cleared)                                                                | —                                                                                     | —                                                                                                             | stays; the stop is owed                                   | `ended`                               |
| `rejected`, `ended` | terminal                                                                                                        |                                                                                                                                                                 |                                                                                      |                                                                                                    |                                                                                       |                                                                                                               |                                                           |                                       |

A `rejected` row, and one of a mirror that was cut (§4.5), keeps `input_json`; `HostRuns.pendingInputs` returns it as a message in state
`failed` with the host's code (not `sending`), so the user can retry it (§5.25). A `tombstoned` row
always has a stop owed: a row the host never saw (`start_sent_at` NULL and not from the header feed)
goes to `ended` instead.

Rules (edge3#2, R50 a):

1. `hostlink.runs.start` is idempotent on the desktop-generated run id. Re-sending it after a lost
   reply returns the first answer; the host never starts a second run for one id. The bundle is
   built once: `bundle_sha256`, `model_ids`, `home_grants` and the caps are written at the first
   build and the bundle bytes are kept as a local blob, so a repeat (after a timeout, a link drop or
   a desktop Core restart) re-sends the same bytes and never a bundle rebuilt from changed agent
   settings. The acceptance returns the accepted bundle's `bundleSha256`; if it differs from
   `bundle_sha256` (the host accepted other bytes) the desktop stops the run (`runs.control(stop)`)
   and fails it with `host.bundle_mismatch`, because its copies — the only input of the `home.*`
   check and of L21's model check — would describe another bundle. A bundle that needs something of
   the host, such as the program for its screen, is not made while the connection goes away: the row
   stays in `outbox` and the next link makes it (R5325).
2. A stop before acceptance cannot assume "nothing started on the host": the host may have accepted
   the bundle just before the link dropped. So it is a **tombstone**: the local run is `cancelled`
   at once and, if `start_sent_at` is set, `runs.control(stop)` is owed and is the first run
   command sent after reconnect (§5.28). The host stops the run if it has it, and in both
   cases records a `link_tombstones` row, so a late or repeated `runs.start` for that id is refused
   (`host.run_tombstoned`, R4906).
3. Credentials are sent only to a row in `accepted` with `pending_control` NULL, never to a
   `tombstoned` or `ended` row (so never to a run of a detached mirror), and never before the
   host's acceptance (§5.10).
4. Mirrored events of a `tombstoned` run (the host ran briefly before the stop arrived) are still
   appended to the mirror (not for a run tombstoned by a detach, whose local copy receives no host
   events, §4.5), so the log shows what happened; they never move the local run out of
   `cancelled`, and its ledger rows are mirrored and counted (§5.17).
5. **Run sync (R77).** The run-header feed (`hostlink.runs.after`, §5.16) is read before anything
   else about runs. A `dispatching` row the host lists moves to `accepted` (the host accepted and the reply
   was lost); one it does not list stays `dispatching` and is re-sent. Runs the desktop has no row for
   — sub-agent runs, workers the host decided, autonomous runs — get a `host_runs` row (kind from
   the header, `root_run_id` from the header and checked against an existing root of this host,
   `grants_run_id` per §2.4 from the header's `parentRunId` chain, `run_cap_micro_usd = 0`,
   autonomous rows only for an `installId` of a `host_installs` row of this host in any state,
   including removed rows not yet deleted, §2.8) and a local `runs` row in `accepted`, or `ended`
   when the header is terminal. Several headers share a transaction, and `runs_cursor` moves with each
   of them in it, so a cut lies between two headers (R5683). Their mirrors are created `behind`
   (§4.5). A header that fails these checks is skipped and audited (`host.home_denied` with reason
   `unknown_run`); nothing else of that run is accepted later (§5.27). **A root run that is unknown
   here goes on (R5320)**: this desktop may be an older copy of the one that started it (§5.22). Only
   one that it gave up itself is ended. When a conversation is deleted while the host has not
   answered for one of its runs, that run's id is kept in `pending_closes`; the stop is sent for it,
   and when its header comes the session it names is closed and deleted there. A host that does not
   know the run ends the note. The same rule runs at
   reconnect step 4 and, while linked, whenever the watch's `runsHead` passes `runs_cursor` (§5.16
   "Run headers").

Triggers: the user's stop and `removeQueued` — the run's principal; everything else — `system`.

### 4.7 Proxied approval (phase 2; the desktop's copy, L09 row with `host_id`)

| State \ Event                     | copy created (checks of §5.18 pass) | answered on desktop or device | `hostlink.approvals.answer` → `applied` | → `expired` or `already_resolved`                         | host reports expiry or a resolution by `system` | link down at answer time   | its run's mirror becomes `detached` (§4.5)                    |
| --------------------------------- | ----------------------------------- | ----------------------------- | --------------------------------------- | --------------------------------------------------------- | ----------------------------------------------- | -------------------------- | ------------------------------------------------------------- |
| —                                 | `pending`                           | —                             | —                                       | —                                                         | —                                               | —                          | —                                                             |
| `pending`                         | —                                   | `forwarding`                  | —                                       | —                                                         | `expired` / `resolved` (host's outcome)         | `forwarding` (queued)      | `resolved` (reason `mirror_detached`)                         |
| `forwarding`                      | —                                   | —                             | `answered`                              | host's outcome; the user sees "reached mac-mini too late" | host's outcome                                  | stays, resent on reconnect | `resolved` (reason `mirror_detached`); the answer is not sent |
| `answered`, `expired`, `resolved` | terminal                            |                               |                                         |                                                           |                                                 |                            |                                                               |

The host row is authoritative; first answer wins on the host (L09). A copy whose checks fail is
never created; the watch page carrying it is rejected like an invalid event page (§5.27).

### 4.8 Automation installed on a host (`host_installs.state`, phase 2, R62, R78)

An install is desired state, not a message (R78). The desktop changes `desired`, `desired_reason`,
`rev_wanted` or the lease and bumps `generation` in the same transaction; the host reports what it
applied in `hostlink.automations.reconcile` (§5.33.4). No acknowledgement can be lost in a way that
splits state: a reconcile that loses its reply is repeated with the same generations, and the host
ignores generations it already applied.

`state` is **derived**, never set on its own (edge5 simplification): four values computed from the
columns, so no transition can leave it out of step with them.

| `state`          | Condition                                                                                                                                              | Desktop fires |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| `installing`     | `desired` is `installed` or `paused` and `generation_acked` is NULL or below `generation` (an install, edit, pause or resume the host has not applied) | no ¹          |
| `installed`      | `desired` is `installed` or `paused` and `generation_acked = generation`                                                                               | no            |
| `uninstall_owed` | `desired = 'removed'`, `uninstall_owed = 1`, `forced_at` NULL                                                                                          | no            |
| `desktop`        | `desired = 'removed'` and (`uninstall_owed = 0` or `forced_at` set)                                                                                    | yes           |

"Desktop fires" is the conflict rule: at every moment exactly one side may fire an occurrence,
except after a "Take over now" the user chose knowingly. A `paused` install stays installed on the
host and fires nothing there.

Transitions (each cell names the column changes; the new `state` follows from the table above):

| State \ Event    | reconcile: host applied the current generation | reconcile: host reports `removed` or `tombstoned` (with intake)                                                                                                   | reconcile: host reports `unknown` (§5.33.4)                                                                                      | `generation` bumped (edit → new `rev`, pause, resume, lease change) | removal decided (`desired = removed`: unmark, automation or agent deleted, autonomy off, host archived) | host reports an auto-pause (`observed.pausedReason = 'failures'`)  | `hosts.takeOverAutomation`                                                                         |
| ---------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `installing`     | `rev_installed`, `generation_acked` set        | `tombstoned`: the row is replaced by a new `install_id` and stays `installing` (`removed` is never reported for a desired install)                                | stays; the template is re-sent under the same `install_id` (the id is in `needsTemplate`)                                        | stays (newer generation)                                            | `install_sent_at` NULL: row deleted (nothing ever left the desktop); else `uninstall_owed = 1`          | `desired = paused` (`auto_pause`), generation bumped               | `desired = removed` (`taken_over`), `forced_at` set; `uninstall_owed = 1` if `install_sent_at` set |
| `installed`      | stays                                          | as `installing`                                                                                                                                                   | the host lost it (data dir replaced): `installing`; template re-sent under the same `install_id`                                 | `installing`                                                        | `uninstall_owed = 1`                                                                                    | `desired = paused` (`auto_pause`), generation bumped: `installing` | `desired = removed` (`taken_over`), `forced_at` set, `uninstall_owed = 1`                          |
| `uninstall_owed` | —                                              | `uninstall_owed = 0`, `removed_at` set: `desktop`; L18 adopts the intake and `last_scheduled_at` = max(desktop, host) ²                                           | `uninstall_owed = 0`, `removed_at` set: `desktop`, with an empty intake (the install never arrived or the data dir was replaced) | — (a re-install creates a new row, §2.8)                            | stays                                                                                                   | —                                                                  | `forced_at` set: `desktop` (uninstall still owed)                                                  |
| `desktop`        | —                                              | `uninstall_owed = 0`, `removed_at` set; L18 merges the intake; host runs for occurrences the desktop also fired sync as duplicates ³; the row is deleted per §2.8 | as the previous cell, with an empty intake                                                                                       | —                                                                   | —                                                                                                       | —                                                                  | —                                                                                                  |

Rules:

1. **Pauses of every kind travel as desired state** (R78; work4#4): the user's pause, the agent paused
   or archived (L10 §4.1), `needs-confirmation` after an agent edit (L18 §5.15), a desktop-decided
   `failures` auto-pause, an exhausted envelope. A paused install stays installed on the host and
   fires nothing; the UI says "Pause will reach <host> at the next link" while
   `generation_acked < generation`, with "Take over now" available. A pause wins from either side:
   the host's own auto-pause (L18 §4.1) is reported in `observed` and adopted by the desktop as
   `desired = paused` (`auto_pause`). Re-enabling is only the desktop's: it sets `desired = installed`
   with a new generation, which also clears the host's auto-pause. Unarchiving an agent re-installs
   what its archive paused (`desired_reason = agent_archived` → `installed`).
2. **Host-side stops are observed, never adopted** (R78, edge5#6). Every reconcile gives each install
   `leaseUntil = now + autonomy_max_offline_days` (or `null` for "until I change it"); while linked
   the desktop repeats the reconcile at least once a day, so a lease never runs out under a live
   link. A host that stops firing an install on its own for a reason other than `failures` reports
   it as `observed.pausedReason`: `lease_expired` (the lease passed without a reconcile) or
   `orphan_stopped` (the orphan timer deleted the vault, §5.33.8). These are observed states, never
   adopted as a desired pause and never shown as one; the first reconcile after the step-3 vault puts
   are acknowledged (§5.28) clears them on the host, and the stopped period is never replayed (L18
   §5.13.5).
3. **`runNow` and `test`** of an installed automation are dispatched to the host with
   `hostlink.automations.runNow` while linked and refused `host.offline` otherwise; they never run on
   the desktop while the host may fire (work4#4).
4. **Tombstones** (R78). The host keeps a tombstone of every removed `install_id` (§2.7); a desired
   `installed` for a tombstoned id is answered `tombstoned`, so an install that crossed its own removal
   can never be revived. The desktop mints a new `install_id` for any later install.
5. **A host that will never answer again** (hosts-b #3). When the owed cleanup of an archived or
   forgotten host has completed (§5.23: it ran reconnect steps 1–6 with every install removed
   first), or `hosts.abandon` or a wipe gives up on the host, every remaining row of that host is
   settled as the "reconcile: host reports `unknown`" column of a desired removal: `desktop`, empty
   intake, `removed_at` set; and deleted at once (§2.8 exception). The automation fires on the
   desktop from its next occurrence and can be deleted (`ON DELETE RESTRICT` no longer blocks it).
   The abandon and wipe dialogs state that runs and spend of that host since `last_sync_at` will not
   appear and that events the host handled may fire again on the desktop.
6. **A host that always says no** (R5435). What an answer changes here is written to the tables whose
   changes start the next call, so nothing but this rule ends such a circle.
   - A new name for the same wish (rule 4: `tombstoned` or `removed` for a desired install, or
     `host.install_stale` for its content) and a new generation above one that the host claims are
     counted together for each automation and link. After three the install keeps its row, shows
     `host.install_stale`, and is not asked for again until the next link, or until something else is
     wanted of it.
   - A removed install without its intake is asked again only while each answer brings some of them.
   - What an answer leaves open (`unknown`, an older generation or `rev`, a refusal) is asked again on
     the same link after 60 s by the clock, or at once when the question is another one: a new
     generation, new content, or a problem that is gone. A pass that reached its 200 rounds waits
     60 s with everything, a new order too.
   - The outbox of runs has no such circle: every refusal ends the run (§4.6), and `guardrail.killed`
     is asked once more at most (§5.26).

¹ While `installing` an install the host has never applied (`generation_acked` NULL), occurrences
that fall due are **held** by the desktop scheduler, not fired; the host fires them after applying
the install if L18's missed-run policy says so (`resume_after` = the desktop's last fired occurrence,
so the host never repeats one the desktop ran). While `installing` a later generation, the host keeps
firing what it last applied. A generation not applied within 24 h raises an inbox item naming what
is waiting (install, update, pause or resume); for an install never applied it offers "Run on this
computer instead", which is `hosts.takeOverAutomation`: when `install_sent_at` is NULL nothing can
fire on the host and no uninstall is owed; otherwise the take-over statement below applies and the
uninstall is owed (edge4#3).
² L18's unique occurrence keys make a run both sides recorded count once.
³ "Take over now" while the host may fire: the dialog (`automations.force_takeover_risk`) states that
both may fire until the host reconnects. The desktop may fire from the take-over on; occurrences
before it are never caught up on the desktop (L18 §5.13.3). Every host-fired run carries its
`occurrence_key` (L18 §5.13.3 owns the format: the scheduled time, event key or delivery id); at
sync-back a host run whose key the desktop also fired is stored as a duplicate ("Also ran on
<host>", L18 §5.13.3), never hidden. The owed removal is the first thing the host applies at
reconnect (§5.28 step 3).

Triggers: reconcile and the host's reports — `system`; marks, pauses, the opt-in and "Take over now"
— `local-desktop` (pauses also from a device with `manage`, L18).

### 4.9 Desktop-side worker for a host caller (`host_delegations.state`, phase 2, R61)

| State \ Event | worker run terminal           | link `linked`                          | `hostlink.workers.result` acked | caller run tombstoned or terminal on the host                                                                                                               |
| ------------- | ----------------------------- | -------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `running`     | `result_owed` (result stored) | —                                      | —                               | `detached = 0`: worker `runs.stop` (L19 stop over the tree), after the replay unless the caller was cancelled (R4982); `detached = 1`: no effect (work4#16) |
| `result_owed` | —                             | `hostlink.workers.result` sent (§5.28) | `delivered`                     | `detached = 0`: `delivered` (nothing to deliver to); `detached = 1`: result delivered per L19 §5.4 (worker card and inbox notice), `delivered`              |
| `delivered`   | terminal                      |                                        |                                 |                                                                                                                                                             |

A **detached** worker is one a deferred `delegate` started at replay after its caller had already
ended, or at replay for a caller that did not wait (`wait` false), so the caller ending later does
not stop it (L19 §5.4 owns when that is allowed and how it is charged); its caller being terminal is
not a reason to stop it. Triggers: `system`.

A worker that the desktop placed on the host has a row too (R4988): the host uses the result it has
itself, and the row is what ends the wait of a caller whose worker the host refused to start. A
`channel_assign` is always `detached = 1`, because an assignment goes on after the run of the lead
that made it.

## 5. Rules and limits

### 5.1 Library and transport

- `ssh2` (pure JavaScript client with SFTP; no dependency on the system `ssh`, which matters on
  Windows) is the built-in transport; the user's own OpenSSH is an opt-in transport per host for
  configs it cannot handle (§5.2). Version pinned in the M10 spike record. Algorithms: ssh2 defaults minus `ssh-rsa`
  (SHA-1) host keys and `diffie-hellman-group1/14-sha1`.
- **Connections and channels (hosts-a #4).** By default one SSH connection per host, multiplexing
  channels (exec, sftp, PTY, stream-local forward). OpenSSH's `MaxSessions` (default 10) is per
  connection, so Koda keeps at most 10 channels open on one connection and splits them:
  - **Long-lived channels** (streaming spawns, PTYs, native watchers, SFTP): at most six on a
    connection; a seventh opens a further SSH connection to the same host with the same pinned host
    key and the same authentication (no prompt: a connection that would need one is not opened),
    up to four connections per host. The system transport (§5.2) opens a further master the same
    way.
  - **Two channels of the first connection are reserved for control work** — abort (`kill`),
    supervisor kill, the reconnect collection of §5.6 step 5 — and never used by a tool call, so
    Stop always finds a channel.
  - **Short-lived requests** (tool `exec`s, metrics, probes) use the remaining channels of any
    connection. A request that waits 30 s for a channel fails with retryable `host.busy` instead of
    queueing without end; a streaming spawn that finds every connection full fails the same way
    (the tool or the session reports it; nothing hangs).
- `readyTimeout` 20 s; `keepaliveInterval` 15 s; `keepaliveCountMax` 3 (link lost after ~45 s).
- A confirmed `ProxyCommand` (§5.2) is spawned locally through `kernel/process.spawn` (L01 §5.11,
  allow-listed environment plus the agent socket) and its stdin/stdout become the SSH transport
  (ssh2's `sock` option).

### 5.2 Registration and `~/.ssh/config`

- A host is created by the user only. With `ssh_config_alias`, the Core parses `~/.ssh/config`
  (and `Include`d files) at each connect and honours `HostName`, `User`, `Port`, `IdentityFile`,
  `IdentitiesOnly`, `IdentityAgent` (socket path, named pipe on Windows, or `none`; R5244), `HostKeyAlias` (name used for
  known_hosts lookup), `ProxyJump` (chains ≤ 3, each hop resolved the same way),
  `ProxyCommand` (after confirmation), `ServerAliveInterval`, `UserKnownHostsFile`. What the user
  wrote in the row wins over the file; the port of the row counts when it is not 22. `Include`,
  quotes, tokens and `Host` patterns are read as `ssh` reads them. `/etc/ssh/ssh_config` is not
  read, and a `Match` block is listed in `unsupported` and has no effect (R4631).
- **ProxyCommand** (cloud bastions and similar): the dialog shows the exact command after `%h`,
  `%p`, `%r` and `%%` expansion; only `hosts.confirmProxyCommand` with its SHA-256 lets it run. A later
  change of the expanded command moves the link to `needs_user` until confirmed again. A
  ProxyCommand that uses any other token (`%n`, `%C`, `%d`, …) is listed in the alias's
  `unsupported` (the built-in transport does not expand it; the system transport does).
- **Never executed by the built-in transport:** `Match exec`, `LocalCommand`,
  `PermitLocalCommand`.
- **Directives the built-in `ssh2` transport does not implement** — `Match` blocks,
  `CertificateFile` (user certificates), GSSAPI authentication, security-key key types (`sk-*`),
  `PKCS11Provider` — are listed per alias in `unsupported`, and the Add-host dialog offers the
  **system OpenSSH transport** for that host (below), which implements all of them because it is
  the user's own `ssh`. `ControlMaster`/`ControlPath` and `LocalForward`/`RemoteForward`/
  `DynamicForward` are ignored by the built-in transport (Koda multiplexes and forwards itself).
  `host.ssh_config_unsupported` is returned only when the built-in transport is chosen for an alias
  whose only route needs one of those directives, and it names the system transport as the fix.
- **System OpenSSH transport** (`hosts.transport = 'system-ssh'`, opt-in per host, `local-desktop`).
  The dialog states that Koda will run the user's own `ssh` with the user's config, including any
  `Match exec`, `LocalCommand` and `ProxyCommand` it contains. A jump host is one of the user's
  file: a row of Koda in `jump_host_id` is refused for such a host (R4866).
  - **Folder (R4865).** Each connection has a private folder `koda-ssh-*` (mode 0700) under the
    folder for temporary files, because a control socket has a short path at most. It holds the
    socket, a small script and named pipes, no secret, and goes with the connection.
  - **Master.** `ssh -M -N -v -E <pipe> -S <folder>/ctl -F <the user's file> <fixed> <alias>` with
    `ControlPersist=no`, `StrictHostKeyChecking=yes`, `UserKnownHostsFile=/dev/null`,
    `GlobalKnownHostsFile=/dev/null`, `UpdateHostKeys=no` and `KnownHostsCommand=<script>`, through
    `kernel/process.spawn` (allow-listed environment plus the agent socket). The script hands the key
    that the server showed to Koda during the key exchange, and Koda decides with the same rules as
    for its own client (§5.3): a known key is answered, an unknown or a changed one ends the process
    before anything of a login is sent. So the files of the user are read by Koda and written by
    nobody (R4862). `KnownHostsCommand` needs OpenSSH 8.5 or newer; an older client ends with
    `host.ssh_config_unsupported` naming it. `/etc/ssh/ssh_config` is not read, as with Koda's own
    client: distributions put `SendEnv LANG` there.
  - **Channels.** Every channel is a client of that master, with `-F none` and
    `ProxyCommand=/bin/false`, so it never opens a connection of its own: exec as
    `ssh -S <ctl> <fixed> koda -- <fixed exec string>` (§5.5) with the script on stdin, SFTP as
    `ssh -S <ctl> -s koda sftp` with ssh2's SFTP client over the process's pipes, a way to an address
    with `-W`, a way to a socket or from the host with `ssh -S <ctl> -O forward`, taken away with
    `-O cancel`. When the server refuses another session, another master takes it, as with Koda's own
    client. What `ssh` says goes to a pipe apart from the output of the command.
  - **Fixed options (hosts-a #6).** The opt-in covers the user's local commands, not directives that
    change what reaches the host, so `<fixed>` — given to the master and to every client command —
    is `-T -o ForwardAgent=no -o ForwardX11=no -o ClearAllForwardings=yes -o RemoteCommand=none -o
RequestTTY=no` (a PTY spawn's client runs in a local terminal of Koda and passes
    `-tt -o RequestTTY=force` instead, §5.5; the `-O forward` control command omits
    `ClearAllForwardings=yes`, so the forward it asks for is not cleared). The git call of the
    agent-forwarding consumer (below) has a master of its own with `ForwardAgent=yes`, only with
    `agent_forwarding = 1`, and it ends with the call: a server could otherwise use the agent of a
    shared connection at any time (R4864).
  - Before each connect the Core reads `ssh -G <alias>` with the same options and refuses with
    `host.ssh_config_unsupported` (naming the directive) when the effective configuration still has a
    `sendenv` or `setenv` entry or a `remotecommand`, so no SSH `env` request is ever sent (§7).
  - **Questions (R4863).** `SSH_ASKPASS` names the same script and `SSH_ASKPASS_REQUIRE=force` makes
    `ssh` use it. OpenSSH before 8.4 does not know that name, so the process also has no terminal and
    a display is named, which was the older way. Values of the user's environment for both names never
    reach `ssh`. A passphrase from the vault is given once and only for the key file of the row (`ssh`
    says the first 100 bytes of its name, R5248), a
    password once and only to the question that names this user and host. During `hosts.connect` any
    other question is a form for the person (below). In the background a question ends the attempt in
    `needs_user`, except the passphrase of a key that Koda does not have: `ssh` tries the next key.
    Answers go through a pipe of that one question. `BatchMode` stays off for that reason.
  - Link states (§4.1) map from the key question, the questions of the login and the last words of the
    master: refused login → `failed`, everything else → offline.
  - Everything above the transport — drivers, durable commands, secrets policy, audit — is identical.
    On a Windows desktop the client has no shared connection, so a host cannot be set to it there:
    `host.mode_unavailable` (R4867). The dialog of a host that has it anyway, from an archive of
    another computer, keeps the choice (R5573).
- Jump hosts named in `ProxyJump` get an automatic `hidden = 1` host row each, so their host keys
  are stored and verified like any host's (§5.3). A jump host has its own row, its own link and its
  own block: what stops there stops every host behind it, and it is answered there (R4633). Each of
  these names the host that asks and, when that is another one, the host that the person wants to
  reach: the key, the command and the form in the middle of a login. A yes goes to the host that
  asks, and then the connection goes on to the wanted one. Retry in a row is for
  the host of that row. A question answered under "On the way" connects the host there (R5564).
- Auth order: `agent` uses `IdentityAgent`, else `SSH_AUTH_SOCK` (macOS/Linux) or the Windows
  OpenSSH agent pipe `\\.\pipe\openssh-ssh-agent`, falling back to Pageant; `key` reads the file
  at connect time and takes the passphrase from the vault; `password` takes it from the vault.
  `keyboard-interactive` answers a single password prompt from the vault; any other prompt (OTP)
  is shown as a form to the user during `hosts.connect` and moves background connects to
  `needs_user` (`host.auth_interactive_required`). The first request is `none`, which tells the
  methods the server accepts. A server that asks for a second factor after the first method gets the
  interactive round next (R4632). After the agent, `agent` offers the files that
  `IdentityFile` names, else the default names of OpenSSH, when they need no passphrase (R4637).
- A question in the middle of a login is a Secure Form of the window that called `hosts.connect`.
  The host carries it as `prompt` for that window only, until it is answered, the form expires (30 min)
  or the server ends the login.
  Its answer goes to the server once and is never stored, except where the user stores the passphrase
  or password of the host (R4630).
- One place in the shell of a window answers these questions, wherever Connect was pressed: Settings →
  Hosts, a conversation, or a screen of later. So a question shows once. Afterwards the focus goes
  back to what had it. The app of a phone does not mount it: it says "Do this on your computer" where
  the desktop has the button (R5565, R5566).
- Agent forwarding is off by default; enabling it shows a warning that any process on the host
  running as that user can use the agent while connected. **Consumer (edge3#16):** with
  `agent_forwarding = 1`, the forwarded socket (`auth-agent-req@openssh.com` on the exec channel of
  that call only) is exported as `SSH_AUTH_SOCK` to Koda's own git `fetch`, `push` and `clone` calls
  on that host (L20 §5.1) and to nothing else: agent shell commands, shell jobs, MCP servers and
  terminals never get it (§10 #8). With it off, git to an `ssh://` or scp-form remote on a host runs
  with no agent and `BatchMode=yes` and fails fast with `git.ssh_auth_failed` and the guidance
  "turn on agent forwarding for this host or use an HTTPS remote" (L20 §5.1).

### 5.3 Host-key verification

1. `hostVerifier` computes `SHA256:<base64>` of the presented key.
2. If `host_key_sha256` is set and `host_key_confirmed_at` is not NULL: equal → continue; different → `blocked`, event
   `host.key_mismatch`, inbox item; nothing is sent to the server (not even auth).
3. If not set, or set but not confirmed (`host_key_confirmed_at` NULL: an imported host, §5.3 item
   7): when the user's known_hosts (`~/.ssh/known_hosts` or `UserKnownHostsFile`,
   including hashed `|1|` entries, looked up by `HostKeyAlias` when set) has a matching key for the
   host and port, record it and continue (the user already trusted it). A line marked `@revoked`
   that matches the presented key → `blocked` (`host.key_mismatch`), whatever else matches;
   `@cert-authority` lines are ignored (never a match). Otherwise `awaiting_trust`: the dialog
   shows algorithm and fingerprint, and "previously trusted on another machine" when the stored
   fingerprint equals the presented one; only `hosts.trustKey` with the identical fingerprint proceeds.
   When the user's known_hosts has another key of the same kind for this host, the presented one is a
   changed key and not an unknown one: `blocked`, as the user's own `ssh` would refuse it (R4636).
   The dialog has a form for each answer of `keyCheck` (R5561, R5562):
   - _first time_: the key alone, with how to compare it, and "Trust and connect". When the key came
     with an import it says "You trusted this key before, on another computer". When the import had
     another one, it is shown like a changed key;
   - _changed_: both keys side by side, the old one with where it is from (Koda, or the file and line),
     and "Do not connect" before "Trust the new key";
   - _revoked_: no button that trusts it. The dialog names the file and the line, says what to do
     there, and "Check again" looks at the file and the host once more (`hosts.test`).

   After a restart a blocked host has shown no key yet. The dialog says so and offers "Check again".

   The dialog keeps the fingerprint that the person compares (R5429). When the host shows another
   one meanwhile, because another window tests it, both are shown, the dialog says that the
   comparison does not count for the new one, and no button trusts it until the person chose
   "Compare the other key". "Check again" is a look that the person asked for, so it starts a new
   comparison itself. The Core needs no other rule: the yes names the fingerprint (item 6).

4. A changed key is trusted again only through `hosts.trustKey` from a dialog showing old and new
   fingerprints side by side. Koda never writes to the user's `known_hosts`. Another key is another
   machine, so what the user accepted for the one before ("without a sandbox", full access of a
   runtime, the trusted folders) ends in the same transaction (R5352).
5. Every jump host is verified the same way, independently, against its own (possibly hidden) row;
   a jump host in `blocked` blocks every host reached through it.
   The notice of that host names the jump host and leads to the question of the jump host.
6. **What `hosts.trustKey` compares.** The fingerprint presented in the latest `hosts.test { id }`
   or connect attempt for that host id, held in memory by the hosts module; `hosts.trustKey` with
   any other value (or with none presented since the Core started) fails
   `host.key_mismatch_unconfirmed`. A revoked key fails `host.key_mismatch`, also with the right
   fingerprint. A draft has no id and is never trusted: the Add-host dialog
   creates the host first (`hosts.create`, not yet trusted), then tests, trusts and confirms its
   ProxyCommand by id, in one flow.
7. **Imported archives carry no trust (hosts-a #8).** An archive is untrusted input (L02 §5.10
   `import.sanitize`), and every trust decision of this document is a column of `hosts`. Import
   therefore resets, for every `hosts` row of kind `ssh`: `host_key_confirmed_at = NULL` (the
   fingerprint is kept only to show "previously trusted" in the trust dialog),
   `proxy_command_sha256 = NULL`, `transport = 'ssh2'`, `agent_forwarding = 0`, `autonomy = 'off'`
   with `autonomy_ack_version` and `autonomy_acked_at` NULL, `boot_service = 'none'`,
   `managed_runtimes = '{}'`, `core_state = 'none'`, `core_version = NULL`, a fresh `namespace`,
   `link_block = 'needs_user'`; it clears what was measured there and every reference to a secret
   (R4638), deletes the host's `host_forwards`, `host_sync`, `host_runs`, `host_approvals`,
   `host_vault_index`, `host_delegations` and `host_home_calls` rows and sets every mirror session
   `detached` (`namespace_reset`). After import the host shows "not trusted", a `need` stops at
   `needs_user`, and no connection is attempted before `hosts.connect`; that connect verifies the
   presented key by rule 3 (rule 2 needs a confirmed key), so it stops at `awaiting_trust` unless
   this machine's known_hosts already trusts the key. A restore on the same machine (L02) keeps
   them.

### 5.4 Connection test (`hosts.test`)

Runs, in order, each with its own timeout: DNS resolve (5 s) and TCP connect (10 s) when this
computer dials the host itself, ProxyCommand start when configured and confirmed (10 s), each jump hop
(step `jump`, for a host behind another one), host key (shown; an unknown or mismatching
key, or a `@revoked` one, stops the test **before authentication**, with `known: 'unknown'` or
`'mismatch'`, so no password or key signature ever reaches that server; the user confirms by id and
re-runs, §5.3), authentication, a `/bin/sh -s`
script printing `koda-ok` (10 s), the capability probe (§5.8), and, in `remote-core` mode, the
core handshake. It never stores a key or a password beyond the draft's Secure Form handle: `HostInput` carries
secrets only as a `secretFormId`, which `hosts.create`/`hosts.update` claim with `secrets.claimForm`
(L03).

**A save of the dialog (R5447).** `hosts.update` takes a patch, and the dialog sends only the fields
that the person changed. `env` is one field of the contract, so the rows that the person changed,
added or removed are laid over the list that the Core has at that moment: a variable or a secret that
another window added stays, also in the vault. While the dialog is open, what changes elsewhere is
shown in the fields that the person did not touch, and named under the form. A field, or a variable,
that both changed is named before the save, and then the save of this window wins. When the read right
before the save brings something that the form has not shown yet, nothing is sent until the next save.
Two saves in the time of one command are not told apart, because the command names no version. A new
value of the same secret in both windows is not seen: the list has only its name.

### 5.5 Execution target and `SshWorkspace`

The execution target is L00 §4.8's (`host_id`, NULL = local). The target of a session is fixed at
creation; a task's or automation's runs inherit it; a worktree lives on its repo's host.
`conversations.host_id` holds the target: the host of the worktree when there is one, else the one
that was asked for. Another host than that of the worktree is refused, and an archived host is
`host.not_found`. A fork, a worker and the conversation of a task or an automation take the target of
where they come from. An automation whose host changes gets a new conversation (R4682). The
`Workspace` interface is L08's (§5.7, with the R24 additions); this module provides
`SshWorkspace` (agentless mode) and the `Workspaces.for(target)` port. In remote-core mode no
`SshWorkspace` is used: tools run in the host Core on its own `LocalWorkspace`.

`SshWorkspace` has two drivers chosen per host by detection (§5.29): the **POSIX driver** below and
the **Windows driver** (§5.30). Both keep the same invariants: a fixed exec string that carries no
argument, everything variable on stdin, secrets only in stdin and the child's environment.

**Every command is a script on stdin (POSIX driver).** The SSH exec request is always the fixed
string `/bin/sh -s`, which every login shell — bash, zsh, fish, csh, nushell — runs unchanged. The
script sent on stdin:

1. sets `umask 077` and exports the environment: the L01 §5.11 allow-list, the host's `env`
   entries, and secret values resolved per command — secrets appear only in this stdin stream and
   the child's environment, never in argv, the SSH `env` request or any file. What the caller gives
   comes last. A variable that tells about this computer, such as `PATH`, `HOME`, `LANG` or
   `SSH_AUTH_SOCK`, is left out;
2. `cd -- '<cwd>'` with POSIX single-quote escaping (`q`);
3. launches the command through the durable wrapper (§5.6) as `exec`'d argv, each argument
   `q`-escaped, so no shell interprets arguments.

**Where an agent works on a host (R4683).** Its folder is
`<default_dir, else ~/koda>/agents/<name>-<last six characters of the agent id>`, where the name is
that of its folder here. The temp folder of a run is `/tmp/koda-<run id>` (0700). Both are made
before the first call of a run on a connection. A temp folder of this user that nobody touched for a
week goes with the next connection. Folders of this computer (`outputDir`, `extraDirs`) are not in
the scope of such a run.

**A call needs its host (R4691).** A call waits for the link before it starts anything. When the link
drops while something is only read, it is asked again over the next link, four times in all. A write
that had begun fails with `host.offline`, because it may have been done. A command follows §4.2. As
long as only its surroundings are made and it was not sent, it is prepared again, four times in all.

POSIX `sh` reads a script from stdin one command at a time, so bytes sent after the script are the
command's stdin when the command reads stdin directly; the wrapper instead feeds it from
`<id>.in` (§5.6).

| `Workspace` member (L08 §5.7)                       | `SshWorkspace` implementation                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `realpath`, `lstat`, `readFile`, `listDir`, `mkdir` | SFTP; path checks (L09 §5.9) use the host's `realpath`                                                                                                                                                                                                                                                                                                                                                                                                  |
| `writeFileAtomic`                                   | SFTP write to `<path>.koda-tmp-<ulid>`, then `rename`. The next link removes the file of a write that a lost link cut (R5316)                                                                                                                                                                                                                                                                                                                           |
| `moveToTrash`, `move`, `copy`, `symlink`            | SFTP `rename`; `cp -pR --` / `ln -s --` through the script path, both ends checked inside the root, and what is there already must be of the same kind and no link (R5317)                                                                                                                                                                                                                                                                              |
| `search`                                            | the host's `rg` when it is there, else `grep -rn`, else file by file (L08). One that cannot read a pattern is asked again for the next one, and all three leave out what the `.gitignore` of each folder names (R5314)                                                                                                                                                                                                                                  |
| `exec`, `spawn` (pipes)                             | script on stdin + durable wrapper (§5.6); abort → `kill -TERM -<pgid>`, `-KILL` after 5 s                                                                                                                                                                                                                                                                                                                                                               |
| `spawn` with `{ streaming: true }`                  | streaming mode (§5.6): exec channel pipes, no files; used for MCP stdio servers                                                                                                                                                                                                                                                                                                                                                                         |
| `spawn` with PTY options                            | the PTY variant of streaming mode (§5.6): an **exec** channel with `pty-req` (cols, rows, `TERM`, and the terminal modes of §5.6) and the same fixed string `/bin/sh -s`, never a shell channel; resize by SSH `window-change`; terminals use tmux (§5.7)                                                                                                                                                                                               |
| `watch`                                             | native when the probe found it: `inotifywait -m -r --format` (Linux, `inotify-tools`) or `fswatch -r` (macOS) run in streaming mode, `mode: 'native'`; otherwise `mode: 'polling'`: a stat walk every max(setting `hosts.watchPollSeconds`, 5 s per 10 000 entries) while a watcher exists, with directory mtimes checked first so unchanged subtrees are skipped; no size limit (a large root only polls more slowly, and the view shows the interval) |
| `listListeningPorts`                                | `/proc/net/tcp`, `/proc/net/tcp6` and the open files of the given processes (Linux), `lsof -iTCP -sTCP:LISTEN -nP` (macOS), `sockstat -4 -6 -l` (other POSIX)                                                                                                                                                                                                                                                                                           |
| `forward`                                           | SSH `direct-tcpip` local forward (§5.9)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| credential side channel                             | the transport for L20 §5.6's git credential helper: L20 owns the helper, the host rule (the account's **forge** host, `getForgeCredential`) and the call dir; on a host the call dir is `~/.koda/n/<ns>/run/<id>.cred.d/` (0700) and its pipes are bridged over the SSH channel, so the token travels only inside it                                                                                                                                    |

### 5.6 Durable remote commands (phase 1)

Every process `SshWorkspace` starts for a tool call or a shell job (`shj_`, L08) is an L06
`processes` row with `host_id` set; its id names its files under `~/.koda/n/<namespace>/run/`.
MCP servers, CLI runtimes and PTYs use the streaming mode below instead. The steps below are the
POSIX driver's; the Windows driver keeps the same files and states with a detached supervisor
process and Job Objects (§5.30).

1. The wrapper starts the command in its own process group (`setsid` on Linux, job control on
   macOS, for that one start only), with stdin from `<id>.in` (written first, when the call has input) and stdout/stderr to
   `<id>.out`/`<id>.err` (each capped at 8 MiB; the L08 truncation rule applies to what the model
   sees). It writes each piece as it comes, and does not start a program for each one (R5439). One
   `cat` writes the whole output, and the size limit of the shell (`ulimit -f`) ends the file: a
   program that counts itself waits for a full block (R5413).
2. It writes `<id>.pid` = `pgid` and the process start time (Linux `/proc/<pid>/stat` field 22,
   macOS `ps -o lstart=`); the Core stores both in `processes` (`pgid`, `proc_start_time`), which
   guards against pid reuse.
3. While the exec channel is open the wrapper streams the two files to it.
4. When the command exits the wrapper writes the exit status to `<id>.status.tmp` and renames it to
   `<id>.status`.
5. On reconnect the Core walks its open `processes` rows for the host and applies §4.2: collect the
   status and output tail, or — for a tool call still running — kill the group before L08 §4.1
   settles the call (R52). Shell jobs and terminals re-attach.
6. Collected files are deleted; files older than 7 days in `run/` are deleted at each connect.

**Hosts whose tools differ.** The scripts run on what the system has, so they do without what one of
them does otherwise. `dd` of Ubuntu 26.04 cuts its output at its end, so it gets `conv=notrunc`
(R5241). The shell of macOS (bash 3.2) breaks when the channel its script comes from is copied with
`<&0`, so it is put aside with `>&0` (R5242), and its `ps -t` names nobody once a terminal is gone, so
the watchdog of a terminal remembers the groups in it (R5243). The system gives the name of a terminal that is
gone to the next one, so what `ps` says about a name counts only while the shell that asks is on that terminal.
The watchdog also asks who it is itself with the hangup ignored: a terminal that goes during that
question would leave it without an answer, and it would end itself before the programs. `chmod` of macOS takes a `--` after the
mode for a file (R5247). `sha256sum` marks a name with a line break only in the version of GNU, so the
list of changed files (L09 §5.15) writes such names itself (R5246).

Nothing restarts after a host reboot: processes die with it, and their rows become `lost` at the
next connect. The host row states "Work on this host stops if it restarts".

**Streaming mode (edge3#12, R73).** A long-lived bidirectional process — an MCP stdio server
(JSON-RPC over stdin/stdout), an agent CLI (§5.31) or a PTY — cannot use files capped at 8 MiB.
Liveness has two carriers: **frames** on the channel's stdin for pipe spawns (items 1–5), and the
**heartbeat stamp** `run/<prc_id>.hb` for PTY spawns (the PTY variant below), whose channel carries
the terminal's raw bytes.
`spawn({ streaming: true })` sends the same stdin script (environment, `cd`, `q`-escaped argv), which
then runs the command **under a supervisor** instead of `exec`ing it. A streaming spawn is never
started without one. POSIX hosts have two tiers, as Windows hosts do (§5.30), chosen per host by the
probe and stored as `capabilities.posix.supervisor` (core5#6):

| Tier | `posix.supervisor` | Chosen when                                                                                                     | Implementation                                                                                                                                                                                                                          |
| ---- | ------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `hook`             | a `koda-hook` build exists for the host's platform and passes its self-test from `~/.koda/bin/<sha256>/` (§2.6) | `koda-hook supervise`, verified per connect                                                                                                                                                                                             |
| 2    | `sh`               | no build for the platform (other POSIX, an unusual architecture), or it cannot execute (a `noexec` home)        | the launcher starts a `/bin/sh` supervisor with `setsid` or verified `set -m` job control. It runs the CLI in its own group, reads the frame stream and refreshes a private stamp on each heartbeat. A watchdog subshell applies item 3 |

The difference is a host capability shown on the host card ("Supervisor: shell"); the guarantees
below are the same for both tiers. Nothing a streaming spawn starts outlives the link:

1. The supervisor starts the command in its own process group (`setsid`) with stdout and stderr
   connected to the channel and prints `<pgid> <start time>` on stderr first; the Core records both
   in the `processes` row.
2. The channel's stdin carries a frame stream, not raw bytes: `data` frames are written to the
   child's stdin, `heartbeat` frames arrive from the desktop every 5 s, `close` closes the child's
   stdin. A frame that does not parse ends the session (the desktop is the only writer).
3. On channel EOF, `SIGHUP` or missing heartbeats the supervisor terminates the entire
   process group. The 15 s deadline includes the 2 s grace between `TERM` and `KILL`.
   The host enforces it independently of a reconnect.
4. Tier 2 (`sh`) uses a watchdog in the new group. It checks once per second and sends
   `TERM` after nine consecutive checks without a heartbeat. The budget reserves one
   second for sampling, two for graceful termination and three for scheduling. Data
   alone cannot renew the deadline. Reading EOF or receiving `SIGHUP` starts termination
   immediately (R3671).
   Tier 1 (`hook`) keeps the same budget: it asks the group to end after ten seconds without a
   heartbeat and kills it two seconds later. It stays outside the group of the CLI, holds up to
   16 MiB of input for a CLI that does not read, and ends on more. On Linux it also adopts what the
   CLI started in another session, so nothing leaves the tree (R4655). macOS hands nobody over.
   There every process of the session of the CLI ends with it, which takes the jobs of a shell too,
   and only a program that made a session of its own stays (R5281, R5577). It answers with the code of
   the CLI, 128 and the signal, or 125 when it ended the CLI itself, as the shell does.
5. Windows: `koda-winsup run --stream` (tier 1) or the tier-2 PowerShell supervisor (§5.30) applies
   the same frame stream, heartbeat and 15 s rule, and its kill-on-close Job Object covers the tree.
   The last line on stderr is `<mark> end <code>`. The code of the request itself passes through the
   shell of the user, and PowerShell as that shell turns every code but 0 into 1 (R5579).

**The mark (R5442).** What a script of Koda says between the output of a command starts with
`koda-` and 16 random bytes in hex, new for each script. A command that could guess it could say how it
ended, so it is never made from an id, and it is in no argument, variable or file name.

**Private pipe format (R3670–R3672).** The controlled POSIX launcher supplies a
fresh process group, a private run directory and an approved argument vector. The
shell verifies that it leads the group before spawning the CLI. The first stderr line
is the decimal group id, one space, the decimal start time and LF. The desktop rejects
an invalid or missing identity within 5 s, buffers at most 32 identity bytes and drains
subsequent diagnostics separately. A transport error ends the handle and releases
pending reads even if the host never supplies an exit status. Only a valid exit code or
signal may cross that boundary. A program that ends closes its channel before its code is here, as the
output comes first. A frame that finds the channel closed is dropped and changes nothing about that code.
The first heartbeat is due 5 s after opening the channel. Receiving the identity does
not restart that interval. The identity is for accounting. No frame can select a command
or a signal target.

Each data line starts with `D`, four decimal digits giving the encoded byte count,
and `:`, followed by 4–4,096 bytes of padded Base64 and LF. Control lines contain
`H0000` (heartbeat), `C0000` (close CLI input), `T0000` (group TERM) or `K0000`
(immediate group KILL), followed by LF. Only control frames are valid after close.
The desktop bounds queued writes to 16 MiB per channel and closes a stalled channel
at that limit. The shell finishes FIFO setup before starting the watchdog. The watchdog
permanently closes both FIFO descriptors. Only the frame reader retains a writer, so a
close frame delivers EOF to the CLI while the control channel remains open. The reader
and watchdog remain independent while CLI input is blocked.
The watchdog ends the group if the leader exits and a descendant still holds a pipe.
See [ADR 0178](../../adr/0178-posix-runtime-pipes.md). Real host launch and reconnect
accounting remain M10 work.

**PTY variant (hosts-a #5).** A terminal or sign-in terminal needs the child to own a real
terminal, so no frame can travel on its channel, and the identity goes to `run/<prc_id>.pid` instead of the diagnostics. The request is an exec channel with `pty-req` and
the fixed exec string `/bin/sh -c 'exec /bin/sh -s 8>&1 9>&2 >/dev/null 2>&1'`: a shell whose input
and output are a terminal edits the line itself, answers with prompts and can keep a history, as bash
(macOS, RHEL, Arch) and busybox (Alpine) do when they are `sh`, so the script takes its outputs back
in its first line (R5354). The pty-req's terminal modes turn `ECHO`, `ICANON`, `ICRNL`, `ISIG`, `IEXTEN`
and `IXON` off, so the stdin script is never echoed, no line is cut at the terminal's line limit and
no byte of an argument or a variable is taken for a key (R5315; `stty` with the same names is also
its first line). The script creates `run/<prc_id>.hb` (0600), turns the modes on again and ends by starting the supervisor (either tier) with the child on the terminal; from then
on the bytes are the terminal's, both ways, and a resize is an SSH `window-change`. The supervisor
kills the child's process group on `SIGHUP` (sshd hangs up the pty when the connection ends), on the
child's exit, when the stamp is gone (closing a terminal removes it, because a program can ignore a hangup) and after ten seconds in which nobody touched the stamp, so that the program is gone within 15 s; the desktop touches the
stamp every 5 s through the host's open SFTP session (`setstat` of the mtime), so a half-open
connection that never delivers `SIGHUP` is still caught within 15 s. The system transport's client
for a PTY spawn passes `-tt` (§5.2). The suites of R5315 send every byte through both supervisors and
the terminal of OpenSSH.

At the next connect the Core still marks the recorded group `lost` and kills it if a process with
the recorded start time is alive (defence in depth for a supervisor that was itself killed). An MCP
server restarts on its next tool call (L15 §6). For a terminal the supervisor wraps only the
`tmux attach` client, so the session survives and re-attaches (§5.7). Without `tmux` the POSIX
terminal becomes `exited` with a null exit code (L20 §4.3).

### 5.7 Agentless mode

- The engine loop, context, ledger and approvals run locally; only `Workspace` operations go over
  SSH. Nothing is installed on the host beyond the files of §2.6.
- **Sandbox (edge3#13, R70 (3)).** An agentless host is sandboxed when it has the mechanism, which
  the probe detects per host (§5.8) and re-checks after every 24 h probe:

  | Host                                                                           | `sandbox` reported                                                                        | `execute` on that host                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
  | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | Linux with `bwrap` whose user-namespace smoke test passes                      | `{ mechanism: 'bwrap', relay }`                                                           | wrapped by the durable wrapper as `bwrap` with L09 §5.10's Linux profile computed on the desktop and sent in the stdin script (the profile of L09 §5.10 for the host's paths: write and read scope as there — the rest of the home directory is not readable —, the L09 §5.9 denylist masked, including `~/.koda/` except the three exceptions below; always its own network namespace (`--unshare-all`), whose only exit is the egress relay below; `--share-net` only for the one call of an `egress` approval's "Allow once" on a host without the relay) |
  | macOS 13+ (`/usr/bin/sandbox-exec` present)                                    | `{ mechanism: 'seatbelt', relay }`                                                        | wrapped as `sandbox-exec -f <file>` with L09 §5.10's Seatbelt profile. The launcher writes the file (0600) into the folder of the command from the paths that it finds on the host (R4801). It holds paths, not secrets                                                                                                                                                                                                                                                                                                                                      |
  | Linux without `bwrap` or with user namespaces restricted; other POSIX; Windows | `{ mechanism: null, relay, reason: 'no_bwrap' \| 'userns_restricted' \| 'no_mechanism' }` | "No sandbox": L09 §5.10's unsandboxed card; a tainted `execute` asks; only the tool-level directory scope applies (L09 §5.9, `partial`). The host row says what to install (`bubblewrap`) or which sysctl/AppArmor setting blocks it                                                                                                                                                                                                                                                                                                                         |

  **What the launcher does.** One script of the host makes the sandbox, because only the host knows
  what is there (R4797). It notes the folders of the run, holds what Git reads its commands from and
  the ways to denied paths (L09 §5.9, R5345), closes where they lead also by the notes of the commands
  that are still there (R5440), puts an empty file or folder where a denied path is not there yet
  (Linux, R5617), closes the other names of denied files, tries the sandbox with an empty command and
  only then runs the real one. Exit 125 with the file `refused` means that nothing ran. The file `failed` beside it means that the host makes no
  sandbox at all. The call is then `guardrail.denied {reason: 'sandbox_unavailable'}`, and the target
  is `unavailable` until the next probe or an accepted "Allow without a sandbox" (L09 §5.10, R4798).
  What a command changed is asked of the host after it ended, so L09 §5.15 marks those files. While
  it runs, a second shell looks each second at what must not appear. It ends with the command, and at
  the latest when the folder of the box is gone (R5249).

  **Egress on a sandboxed agentless host.** The L09 egress allow-list is enforced by the desktop's
  own L09 egress proxy, reached from the host through the SSH connection. For each sandboxed command
  of a run (R4795) the desktop opens one forward to a listener of that proxy, which is closed when the
  process ends. A command without a run, such as the check of an automation, gets none.

  - **Linux:** a stream-local remote forward (`streamlocal-forward@openssh.com`) at
    `~/.koda/n/<ns>/d/<last 10 of the prc id>/s`. The folder is 0700, and its name is short because a
    socket name has to fit into 104 bytes (R4796). The sandbox has its own network namespace, the
    folder is bound into it, and `koda-netbridge` (a static helper from `~/.koda/bin/<sha256>/`, L29
    §5.2) listens on `127.0.0.1:3128` inside the namespace, relays to the socket, starts the command
    and ends with its code (R4648).
  - **macOS:** a TCP remote forward at a loopback port that the host chooses. The Seatbelt profile
    allows outbound connections to that port only. After a cut the desktop asks for the same port. If
    somebody else has it by then, the command goes on without a way out (R4801).

  `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` point at the door, so a program that ignores proxy
  variables has no network at all (fail closed). They carry the credential of this one command
  (`http://koda:<token>@127.0.0.1:<port>`, in its environment only), and the proxy refuses a
  connection without it: any user of a Mac host can reach the port. **Koda's own files on the host**
  (`~/.koda/`: CLI logins under `cli/`, bridge tokens under `run/rts/`, the doors of other processes,
  `vault.key`) are on the L09 §5.9 denylist and are not visible in the sandbox. Three exceptions are
  open to a sandboxed command: the folder of `koda-netbridge` and `~/.koda/runtime/` read-only, and
  its own door.

  **Without a door.** The host's sshd may refuse the forward (probe `forwards`), or no
  `koda-netbridge` is built for the host. The command then runs without a network. On Linux the
  launcher sees that it missed one, and Koda asks once: the `egress` approval names no host, has the
  reason `host_network` and states that Allow once gives this one command the whole network of the
  host (`--share-net`, L09 §5.10, R4799). macOS tells only its administrators what it refused, so
  there the command just fails, and the host row says that forwarding is off (R4802). Remote-core
  hosts apply the host Core's own L09 OS row with the host Core's own egress proxy.

- **Terminals:** create with `tmux new-session -d -s koda-<terminalId>` and use `attach-session`
  on reconnect. Target the exact session (`=koda-<terminalId>`) for attach and `kill-session`.
  A missing session becomes `exited`. Close kills an existing session (L20 §§4.3, 5.13.3).
  Without `tmux` a POSIX terminal ends with the link (`exited`) and the host row offers "Install
  tmux to keep terminals across disconnects". Windows hosts keep terminals through the supervisor
  (§5.30).
- **Agent CLI runtimes** run on agentless hosts under the stream supervisor (§5.6), driven by the
  desktop Core over an exec channel, with the `koda` bridge reached through a stream-local forward
  to a socket in the process's 0700 directory, or a loopback TCP forward authenticated by the §5.14
  mutual challenge where sshd refuses stream-local forwarding (§5.31, R59, R73).
- **MCP stdio servers** whose `host_id` is this host (every launch kind, L15 §5.15, R70 (2)) spawn
  through `SshWorkspace.spawn` in streaming mode (§5.6); npm and PyPI servers use the managed or
  system runtime on the host (§5.34). Their env values travel in the stdin script per spawn and are
  never stored on the host. They end with the link and restart on the next tool call after
  reconnect.
- **Link loss:** queued and new runs targeting the host are held `offline`; a run mid-tool gets the
  §4.2 treatment and L08 §4.1 settles the call (R52: `cancelled`/`terminated`, or outcome unknown
  only for `send`/`spend`/`publish`/`delete` classes); it resumes from `held:offline` when the link
  is `online` again.

### 5.8 Capability probe

One script on the platform's driver (§5.29), run at first connect, on `hosts.probe`, after
`hosts.updateCore`, and every 24 h while connected (never on an idle host). POSIX: `uname -sm`,
`$SHELL`, `sw_vers -productVersion` on macOS, `command -v git tmux bwrap sandbox-exec inotifywait fswatch rg docker gh glab node uv
claude codex copilot gemini`, `git --version`, `node --version`, `uv --version`, glibc version on
Linux, CPU count, memory total, free disk of `default_dir`; on Linux
`bwrap --ro-bind / / --unshare-user true` as the user-namespace smoke test; on macOS
`sandbox-exec -p '(version 1)(allow default)' true`. Windows: §5.30 (`$PSVersionTable`, language
mode, detach method, ConPTY, Developer Mode, `Get-Command` for the same tools, and whether
`koda-winsup` may run: the tier choice of §5.30). Both also test the two SSH forwards a CLI bridge
needs: a `streamlocal-forward@openssh.com` of a socket in `run/` and a `tcpip-forward` of
`127.0.0.1:0`, each opened and closed at once (§5.31).

The details of a host say when it was looked at, with a button that looks again (`hosts.probe`), for a
person who has just installed Git or another tool there (R5606). A phone has no such button.

An edit of the address, the port, the user, the alias, the jump host or the transport is a first
connect to another place. The write that stores it also clears the answer of that host and of each host
behind it, and the answer of a probe that still ran is dropped. The first script of each connection says
the home folder; when it is not the one of the last probe, the answer is cleared too, before anybody
uses the link. A run waits for the new answer, and the screen shows none until then (R5348, R5349). Two
machines with the same home folder and the same host key behind one name are not told apart. A probe that
fails is tried again after 24 h or when a person asks (R5350).

Stored as `{ platform, os, osVersion?, arch, shell, glibc?, git?: version, tmux, rg, docker, watch: 'native' |
'polling', sandbox: { mechanism: 'bwrap' | 'seatbelt' | null, relay: boolean, reason? },
forwards: { remoteTcp: boolean, streamLocal: boolean }, display: DisplayCaps, node?: version,
uv?: version, agentClis: { name, version, path }[], forgeClis, windows?: WindowsCaps, posix?: {
supervisor: 'hook' | 'sh' }, cpus, memTotalBytes, probedAt }` (`posix.supervisor`: §5.6; a version,
`cpus` and `memTotalBytes` are null where the host does not say). `sandbox` is the agentless result of §5.7; in remote-core mode the host
Core reports its own L09 OS row in the same shape. `relay` is true when the egress relay below can
be built (Linux: stream-local remote forwarding allowed and `koda-netbridge` verified — a TCP
forward on the host's loopback is not reachable from inside the network namespace; macOS: TCP remote
forwarding allowed);
L09 §5.10 reads `{ mechanism, relay }` per host. `display` (`{ kind: 'aqua' | 'win-interactive' |
'x11' | 'wayland' | null, permissions }`) is L23 §5.11's: agentless hosts report `x11` only when a
logged-in X session of the SSH user is found, remote-core hosts report the session their Core runs
in. `agentClis` lists what the host has; whether each is runnable and
signed in comes from L05's `runtimes.list { hostId }` (§5.31). Koda never copies CLI credentials between machines.

### 5.9 Port forwarding and metrics

- Remote listening ports are detected every 5 s while a terminal or a background job of Koda runs on
  the host, with `listListeningPorts`, and published to L20's port list with the host name. Only
  ports of those processes are listed, never an SSH server or a database that was there before
  (R4687). Forwarding happens
  only on `hosts.forwards.open` ("Open" in the Ports popover): a local listener on `127.0.0.1`,
  preferring the same port number, else a free one. ≤ 32 forwards per host. Forwards close with the
  link and reopen on reconnect if they were open. Closing one deletes its row.
  A phone shows the open ports of a host and can close one. It has no link and no form for them:
  `127.0.0.1` there is the phone and not the computer. The screens of hosts say "your computer" on a
  phone where they say "this computer" on the desktop (R5428).
- **Forward targets (edge3#26).** `remoteHost` must be `127.0.0.1`, `::1` or `localhost`, and
  `remotePort` a port currently in L20's detected list for that host; that is `remote-allowed`.
  Any other address or port is accepted only from `local-desktop` directly, and from a device it is
  `remote-with-approval` (`accessFor`, L01 §3.2), so a paired device cannot make the desktop tunnel
  to cloud metadata endpoints or internal panels without the user confirming at the desktop. An
  unparseable `remoteHost` → `host.invalid`.
- Metrics sampled every 5 s while a `hosts.metrics` subscriber exists, otherwise every 60 s while
  online: `/proc/stat`, `/proc/meminfo`, `df -Pk` (Linux); `top -l 1 -n 0`, `vm_stat`, `sysctl`,
  `df -Pk` (macOS); `GetSystemTimes`, `GlobalMemoryStatusEx` and the drive of the profile
  (Windows, §5.30, R5578); in remote-core mode `system.v1.metrics`.
- Probes, metrics and port listings are `system` work: they write no `host.exec` audit rows.

### 5.10 Secrets policy

| Secret                               | Agentless                                                                                   | Remote-core (phase 2)                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider credentials                 | stay on the desktop (model calls are local)                                                 | the credential of each connection in the run's model chain the bundle may use (primary, fallback hops its `allowCrossing` consent covers, role models; §5.15), sent with `hostlink.runs.credentials`, held in the host Core's memory for the run plus 10 min, zeroed after; never written to disk on the host |
| Integration tokens                   | stay on the desktop                                                                         | only for integration tools granted to that run, and only tokens L16 §5.11 allows on hosts; same memory rule; tools whose token stays on the desktop run through `home.mcp.call` (§5.20)                                                                                                                       |
| Agent CLI API keys                   | per spawn in the stdin script, child env only (§5.31)                                       | an `api-key` credential bound to a CLI runtime travels like a provider credential; vendor subscription logins are the host's own and are never read or sent (ADR 0003, R68)                                                                                                                                   |
| Vault login entries (L23 §5.9)       | never leave the desktop (fills happen locally)                                              | one value per approved fill, `kind: 'vault-fill'`, only for entries whose "Allow on hosts" is on; TOTP as the current code, never the seed; held in memory for the redactor until the page navigates or closes (§5.20)                                                                                        |
| Credentials of installed automations | —                                                                                           | with "Run on its own" only: pushed into the host vault (§5.33.3), encrypted at rest under a key file readable only by the host user; the user acknowledged this at opt-in                                                                                                                                     |
| MCP env values                       | per spawn, in the stdin script only (§5.7)                                                  | values of `secret://` env entries of the run's host MCP servers, as credential refs only; the bundle carries the launch config without them (§5.15, L15 §5.15, R50 e)                                                                                                                                         |
| Git push credentials                 | per-call credential side channel (§5.5, L20 §5.6)                                           | sent per run when a git push tool is granted; the host Core's helper answers only for the account's forge host (L20 §5.6); same memory rule                                                                                                                                                                   |
| SSH credentials for this host        | never leave the desktop                                                                     | same                                                                                                                                                                                                                                                                                                          |
| Agent CLI logins on the host         | the host's own; never touched                                                               | same                                                                                                                                                                                                                                                                                                          |
| Env values with `secret://` refs     | resolved per command, in the stdin script only; entered in a Secure Form, field `env_<key>` | resolved per run, sent with the credentials                                                                                                                                                                                                                                                                   |

- **Credentials travel only in `hostlink.runs.credentials`, only in memory (R50 e)**, with one
  exception the user opts into knowingly: "Run on its own" (§5.33.3, R62), whose vault holds the
  credentials of the automations installed there. No secret value is ever in a run bundle, in a
  blob, in the host Core's database outside `host_vault` ciphertext, logs, events or crash reports.
  The bundle names refs (`credentialRefs`); values follow separately.
- **When they are sent (edge3#2).** Only after `hostlink.runs.start` was answered `accepted`, only
  to a `host_runs` row in `accepted` with `pending_control` NULL, never to a `tombstoned` row (§4.6).
  After a host Core restart the host holds the run `credentials` (L00 §5.1). On each reconnect the
  desktop sends them again for every run that passes the same test (§5.28), because a run that was
  held for something else (`home`) or was working does not say that its host forgot them (R4990).
  They go once for each link: a run that got all of its values over this link gets them again only
  before they end.
- **A stop counts from here (R5330, R5332).** The same test, and that the mirror is not `detached`,
  is made again in the transaction that begins a call or sends a value after a person's yes (§5.20).
- **Whose they are (R5101).** A run works with the bundle and the values of the nearest run upwards
  that has a bundle of its own (`grants_run_id`, §2.4): its models and their order (L04 §5.9), its
  keys, its tools and its accounts. So a worker of another agent never takes them from its caller,
  although both have the same root.
- **The host never obtains a credential by asking.** The desktop decides what to send from the run
  bundle's grants, never from a list the host supplies. The host can hold a run with reason
  `credentials` and say which granted ref expired, and it can request the fill of a login entry the
  bundle grants (`home.vault.requestFill`), which the desktop decides with its own approval and
  answers with one field value per fill (§5.20, R79).
- The desktop refreshes credentials while the link is up: 5 min before `credentials_expire_at` it
  sends new values for active runs (rows in `accepted` with `pending_control` NULL), and never for a
  run of a detached mirror (§4.5: its rows are `tombstoned` or `ended`). What came due while the link was down is sent when
  the reconnect is done. A new value that could not be made is tried again every minute (R4964).
  This also holds for the first values: only a missing provider key stops a run. A tool or a server
  whose value could not be made fails with `host.credential_expired` until it arrives (R4973).
  A credential that expires while the link is down makes the tool fail with
  `host.credential_expired` (retryable); the run continues.
- **On the host** a value stands in memory with its end. The clock of the host decides whether it is
  over, so a host whose clock is ahead stops early, and never uses a value for longer than the
  desktop said by more than the difference of the clocks. Ten minutes after the last run that names
  a value, its bytes are overwritten with zeros, and at the stop of the Core at once (R4965). A run
  that names it again in that time needs no second value.
- **Who gets a value (R4971).** The variables of a host are for the `shell` of the run and nothing
  else. The variables of a server are for this server only. A name that Koda sets itself keeps
  Koda's value. The value of an account is only for its connector and, when the project uses the
  account, for Git.
- The host Core is started with core dumps disabled (`ulimit -c 0`; Windows: §5.30).
- Storing keys on the host exists only as part of "Run on its own" (§5.33), per host, opted into with
  the stated risk, and only for the automations the user installed there. Runs started from the
  desktop never read the host vault: their credentials still come per run, in memory.

### 5.11 Concurrency and backoff

- `concurrency` runs per host (default 2, range 1–16); the next is held `task-limit` (L00 §5.1). A
  worker that its caller waits for takes the place of the caller, so a host with one place does not
  wait for itself (R4989).
- A run whose host is not connected is held `offline`, and Koda asks for the host once for each such
  run. While a run, a terminal or a job of Koda is on a host, a lost link to it comes back on its own
  (R4690).
- Reconnect backoff: 1, 2, 4, 8, 16, 30, 60 s, then every 5 min; ±20 % jitter. `power.resumed` and
  `network.changed` reset the schedule and try at once. States with `link_block` never back off
  into a retry.
- There is no idle probe: a host with no work shows `last_seen_at`.
- A lost link is tried again only while something needs it: a holder of the link or `keep_connected`.
  Otherwise it goes to `idle` (R4634). A host with an install, with "Run on its own" that it still has
  to be told is off, or with anything owed is such a holder: Koda asks for the connection when the
  desktop starts and once for each order. A link that the user closed stays closed otherwise (R5125).
- In safe mode (L01 §5.3) nothing connects by itself: neither a host that is kept connected nor the
  cleanup that a forgotten host still owes. `hosts.connect` works.

### 5.12 Remote-core mode (phase 2): what runs where

The host Core is a headless `koda-core` (L29 §5.6) with its own database under this desktop's
namespace. A host run starts from a self-contained **run bundle** (§5.15). The host Core owns that
run's authoritative session log and run state; the desktop keeps a **mirror session** (§4.5,
§5.16), an outbox for messages not yet echoed (§5.25), mirrors the ledger (§5.17), proxies
approvals (§5.18) and serves **home services** (§5.19). Conversations, agents, memory, knowledge,
tasks, automations and the UI stay on the desktop.

Availability while a host run executes:

| Capability                                             | Link up                                                                                         | Link down (desktop asleep, off, or unreachable)                                                                                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model calls                                            | on the host, the agent's model chain with fallback (§5.15), credentials per hop                 | continue until the budget cap, a limit, credential expiry or the offline limit (§5.26)                                                                                                                         |
| File, shell, git, search, web tools                    | host `LocalWorkspace` and network                                                               | same                                                                                                                                                                                                           |
| Pinned memory, instructions, skills                    | from the bundle; skill writing through `home.skills.write` (§5.19)                              | read from the bundle; skill writes deferred and replayed at the next link (§5.19)                                                                                                                              |
| Memory, knowledge, task, routine tools                 | `home.*` calls to the desktop                                                                   | reads from the bundle's pinned memory, the memory snapshot and knowledge copy (installed automations); writes deferred and replayed at the next link (§5.19, L18 §5.13.5); other reads `host.home_unreachable` |
| MCP servers with `host_id` = this host ("run on host") | spawned by the host Core from the bundle, every launch kind (L15 §5.15; §5.34 here)             | same                                                                                                                                                                                                           |
| Integration tools whose token may travel (L16 §5.11)   | on the host, native or the vendor's remote MCP, with the token                                  | until the token expires, then `host.credential_expired`                                                                                                                                                        |
| Other MCP servers and integration tools                | `home.mcp.call`: run by the desktop for the host run (§5.20)                                    | fail with `host.home_unreachable` (retryable)                                                                                                                                                                  |
| Browser tools (L23)                                    | on the host Core's own browser engine (L23 §5.1)                                                | same                                                                                                                                                                                                           |
| Desktop computer use (L23)                             | on the host's own screen when the host has a session that `koda-desk` can use (L23 §5.11)       | a session that runs goes on; a new one waits for the answer at the desktop                                                                                                                                     |
| Sub-agent runs of the same agent                       | on the host, inside the root run's caps                                                         | same                                                                                                                                                                                                           |
| Delegation and channel tools (L19)                     | `home.workers.start`; worker on the host (default) or on the desktop (§5.32, L19 §5.4)          | to installed delegate targets on the host; any other target waits for the link like a deferred write (L19 §5.4)                                                                                                |
| Artifacts                                              | written on the host, imported from mirrored events (R4909); their bytes when somebody opens one | kept on the host; imported on reconnect                                                                                                                                                                        |
| Attachments of a new message                           | pushed before the run starts                                                                    | the message waits in the outbox; the run is held `offline` (§5.25)                                                                                                                                             |
| Approvals                                              | proxied to the desktop and devices (§5.18)                                                      | wait on the host; L09 expiry applies (deny and hold `approval-expired`)                                                                                                                                        |
| Kill switch                                            | `hostlink.killSwitch` at once (§5.26)                                                           | sent first on reconnect; runs pause by themselves after `hosts.maxOfflineHours` (§5.26)                                                                                                                        |
| Agent CLI runtimes                                     | run by the host Core with the host's own CLI login, mediated per L05 (§5.31)                    | same                                                                                                                                                                                                           |
| Automations and routines                               | fired by the desktop, or by the host for those installed there (L18 §5.13; §5.33 here)          | installed ones fire on the host (L18 §5.13.5); the others fire when the desktop returns (§5.21)                                                                                                                |
| Budget                                                 | caps from the bundle (§5.17)                                                                    | same                                                                                                                                                                                                           |

### 5.13 Host Core install, upgrade and pinning (phase 2)

- **Supported hosts:** §5.29: Linux (glibc and musl), macOS and Windows on x64 and arm64 with
  pinned bundles; any other POSIX host with its own Node of the pinned major through the
  `portable` bundle (opt-in, §5.29). Agentless mode works on all of them.
- **Pinning:** a namespace runs exactly the desktop's own app version. The desktop knows the URL,
  size and SHA-256 of each `koda-core-<version>-<os>-<arch>.tar.gz` (Windows: `.zip`) from its build
  manifest (`coreBundles`, L29).
- **Download:** the host fetches the tarball from GitHub Releases with `curl`; if that fails (no
  internet, no curl) or brings another file, the desktop downloads it and uploads it over SFTP.
- **Verification:** size and SHA-256 always (the pin lives inside the desktop app, so it holds on
  the unsigned track, R31), on the host before anything is unpacked; the detached signature of
  `SHA256SUMS-core` additionally when the manifest carries `releasePublicKey` (signed track, L29).
  The desktop checks the signature before it sends anything. Only the kind of minisign that signs the
  hash of the file is accepted (R4653).
- **Unpack:** to `~/.koda/core/<version>.tmp-<namespace>-<ulid>/`. There the bundle has to run
  (its Node loads its native modules, so a wrong libc shows now), gets `.complete` with the
  tarball's SHA-256 and is then renamed to `~/.koda/core/<version>/`: no version is ever half there
  under its own name (R4650). A directory is **complete** only when `.complete` exists and equals the
  build manifest's SHA-256; that is checked before every start of the host Core, so a directory
  another namespace unpacked is reused only when complete, and an incomplete or mismatching one is
  unpacked again (§2.6). When two desktops install at once, the one that comes second throws its copy
  away. The bundle contains its own Node runtime and native modules (the `portable` one
  has neither, §5.29); nothing is installed system-wide and no root is needed.
- **Rests:** each install first deletes the temporary names of its own namespace, and those of another
  one after a day. A version that no `core-version` names is deleted once its mark is a day old; using
  a version renews the time of its mark (R4651).
- **Refusals before the download:** a home that is read-only, full or `noexec`, one that belongs to
  another user, a `core/` that is a link, and a host without `tar`, `gzip` or a program for SHA-256.
  Each is `host.install_failed` with `step` and `reason`, or `host.disk_full`. `~/.koda` itself may be a
  link to another disk when what it leads to belongs to the user (R4652).
- **Start:** `ulimit -c 0; ~/.koda/core/<v>/bin/koda-core serve --data-dir
~/.koda/n/<ns>/data --socket ~/.koda/n/<ns>/run/core.sock --detach` (socket 0600 in a 0700
  directory, pid file next to it). `--detach` starts the same program again in a session of its own
  and returns its exit code once it listens, so it survives SSH disconnects. The Core reads its
  namespace from the path of its data folder and refuses another socket (R4873). `PATH` is set for
  it to the one of the user's login shell, which the desktop read when it opened the host: `sshd`
  alone gives a command only the folders of the system (R5103).
- **Port instead of the socket (R4874).** `--loopback` makes the Core listen on `127.0.0.1` and write
  the port to `run/core.port`. The desktop asks for it when the probe says that
  the host forwards no sockets, or when the socket does not answer right after a start that said it
  listens, and the Core does it by itself when the name of the socket is longer than a
  socket name may be there (107 bytes on Linux, 103 on macOS and the BSDs). So when a start said that it listens and the
  socket is not there, the desktop looks for the port first and restarts nothing when it finds one
  (R5240). It is the way of a Windows host too: Windows hosts start it through the
  supervisor's detach (§5.30). By default no service is installed and after a host reboot the host
  Core starts again when the desktop reconnects; with "Run on its own" the user may add a user-level
  boot service per OS (§5.33.5).
- **Order of an update (R5032).** The new version is brought and unpacked while the old one works.
  Then the desktop waits until `system.v1.listRuns` shows nothing `running`, `waiting` or `queued`
  (it asks every 15 s; held and paused runs do not count), lets the link go, stops the old Core,
  writes `core-version`, starts the new one and connects. When that one does not start, the name of
  the old version goes back into `core-version` and it is started again. A Core that no longer
  answers at all counts as free. "Stop runs and update now" sends `system.v1.stopRuns` and gives up
  with `host.busy` when something still works after 60 s.
- **Which version is started (R5033).** The one in `hosts.core_version`. When it answers that its
  database is of a later version (exit code 4), the desktop starts the version that `core-version`
  names, once, by its complete mark: the desktop has no digest for another version than its own.
- **Link token:** 32 random bytes generated at install; the host Core stores `K = SHA-256(token)` in
  `data/link.key` (0600, §2.6, the 32 bytes as they are; the Core refuses a file that others may
  read; it is uploaded under a temporary name with that mode and renamed), the desktop keeps the token in the vault (`core_link_token_secret`)
  and derives the same `K`. Neither side ever sends the token or `K`; the link proves knowledge of
  `K` in both directions (§5.14).
- **Idle exit:** the host Core exits after setting `hosts.coreIdleExitHours` (sent in
  `hostlink.hello`) with no link and no `running` run; its data stays. A host with "Run on its own"
  and at least one installed automation never idle-exits (§5.33).

### 5.14 Link protocol (phase 2)

1. With the SSH link `online`, the desktop checks the pid file and socket; if the host Core is not
   running it starts it (§5.13).
2. It opens `openssh_forwardOutStreamLocal` to `core.sock` (Windows hosts without stream-local
   forwarding: `direct-tcpip` to the loopback port in `core.port` after checking that the pid in
   that file is alive with the recorded creation time, through `koda-winsup proc` or the tier-2
   equivalent, §5.30; a mismatch means the Core exited and the port may be anyone's, so the desktop
   starts the Core instead of connecting), performs a WebSocket upgrade with no credential, and runs
   the **mutual challenge** (edge4#13) before anything else. This is Koda's one loopback challenge
   protocol: the CLI bridge's TCP fallback uses it unchanged under its own key and label (§5.31
   item 4). With key `K`, label `L` (`"koda-link-v1"` here) and context `ctx` (the namespace here):
   - client → server: `{ v: 1, role: 'client', nonceC (32 bytes), meta }`, where `meta` is
     `{ contractMajor, schemaVersion }` for the link (the desktop's values). `contractMajor` is the
     number that has to be equal: the minor of the contract before 1.0 and a thousand times its major
     from then on. `schemaVersion` is the id of the newest migration, which sorts by its date (R4872);
   - server → client: `{ nonceS, meta, proofS = HMAC-SHA256(K, L ‖ ctx ‖ nonceC ‖ nonceS ‖ M ‖ "server") }`
     (`meta` = the host's `{ contractMajor, schemaVersion }`), where `M` = the client's `meta` then
     the server's `meta`, each in canonical JSON and length-prefixed (an absent `meta`, as on the
     bridge, is a zero length), so both proofs authenticate the values the host later acts on;
   - the client verifies `proofS` in constant time and **sends nothing else** until it verifies;
     on failure it closes, emits `host.link_auth_failed` (`side: 'host'`) and never sends a frame
     that names a run, a credential or a blob. A host that has no key at all closes with 4401 before
     its first frame, and that is the same failure (R5168);
   - client → server: `proofC = HMAC-SHA256(K, L ‖ ctx ‖ nonceC ‖ nonceS ‖ M ‖ "client")`; the server
     verifies in constant time and closes on mismatch (audit row on the host).
     Each nonce is fresh per attempt, so a recorded exchange cannot be replayed, and a listener that
     is not the real server learns nothing usable: it receives a nonce, never the token or `K`.
     For the link the desktop is the client and the host Core the server (`proofH` = `proofS`,
     `proofD` = `proofC`).
   - **Nothing is acted on before `proofD` verifies (edge5#9).** The host neither reacts to the
     desktop's `meta` (§5.22 `quiesced`) nor counts the connection as its namespace's link until
     `proofD` has verified. An unfinished challenge is closed after 5 s and never occupies the link.
   - **A verified `proofD` is a desktop (hosts-b #6).** At that point the host sets `lastLinkedAt`
     and `lastDesktopAt` (`link_state`, `autonomy_state`) and refreshes both at every pong while that
     link stays open, so a link that is `frozen` or `newer_on_host` (only `system.v1.*`, no `hello`)
     still counts as a linked desktop for the offline limit (§5.26) and the orphan timer (§5.33.8).
3. Only one authenticated link per namespace may be live. When a second connection's `proofD`
   verifies while a link is live, the host pings the live link with a 5 s deadline: no pong → the
   old link is closed and the new one becomes the namespace's link (a desktop that reconnected after
   a network change finds its own dead link replaced, not `host.link_busy`); a pong →
   `host.link_busy` to the new connection (a real second desktop, §5.22).
4. `system.v1.version` (frozen v1, L01) runs first. A different contract major → Core link `frozen`:
   only `system.v1.*` works (§5.22). Otherwise `hostlink.hello`.
5. Messages are the L01 RPC envelope with a direction flag: the desktop calls `hostlink.*` and
   `system.v1.*`; the host calls `home.*` only. Each side validates every message with the contract's
   Zod schemas.
6. WebSocket pings every 15 s in both directions; no pong for 45 s → the desktop's Core link
   `absent`, and on the host the link is closed and the namespace's link slot freed.
7. Messages ≤ 4 MiB (L01); blobs move in 256 KiB chunks.
8. After `hello`, the reconnect sequence of §5.28 runs before any new dispatch.

### 5.15 Run bundle (phase 2)

`RunBundleV1` is a JSON document validated by its Zod schema on both ends, ≤ 4 MiB
(`host.bundle_too_large` otherwise); bytes it references (skill files, attachments, a seed
history) are content-addressed blobs pushed first with `hostlink.blobs.have`/`put`. The host Core
persists the bundle with the run so it can recover the run after its own restart; **no secret value
is ever part of it** (R50 e): every secret appears only as a ref in `credentialRefs`, and its value
travels in `hostlink.runs.credentials` (§5.10).

| Field            | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `v`              | `1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `run`            | `{ id, trigger, principal, instructionSource, unattended, input: { messageId, author, blocks, attachments, replyToId? }, worker? }` (L06, L09 fields); `id` and `messageId` generated by the desktop. `worker` is `{ parentRunId, rootRunId, callId, depth, chainDepth }` of a worker that a run on the host asked for (§5.32, R4980). An attachment is its digest, name, type and measures (R4879)                                                                                                                                                                                                                                                          |
| `session`        | `{ hostSessionId \| null, seed: 'none' \| { historyBlobId } }` — `null` + seed for a new or re-seeded host session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `checkout`       | absent for a run without a folder. `{ folder, project, gitConfigHash, profile?, coAuthor }` (R4907): the checkout and the main one of its project, the configuration of Git that the person approved (L20 §4.1), the name and the address that commit, and whether a commit names the agent. The host makes its own rows of the project from it and looks at the configuration by itself, so a run is refused there with `code.git_config_changed` as it is here. A project that is not trusted is refused here with `code.untrusted`, and nothing is sent. A key that signs commits stays here: a profile that signs answers `git.signing_failed` on a host |
| `agent`          | snapshot: id, name, role, instructions, runtime kind (native or a CLI kind, §5.31), effort, temperature and output limit when set, permission mode, how it compacts, and the language, time zone and name of the user for the prompt (R4885). `AGENTS.md` of the project is read by the host                                                                                                                                                                                                                                                                                                                                                                 |
| `logins`         | The CLI logins that the chain uses: L05 §5.14.3's `{ credentialId, kind, installation, configDir \| null, disclosureVersion, permissionMode, ackVersion, fullAccessAckId?, ackRows? }`, and `loginId` at each model of a CLI; never a CLI token (ADR 0003)                                                                                                                                                                                                                                                                                                                                                                                                   |
| `models`         | the model chain: `{ role: 'primary' \| 'fallback' \| 'title' \| 'compaction' \| 'tool', modelId, profile, connection: { kind, brand, label, baseUrl? }, credentialRef? }[]` in L04 §5.9 order, already filtered by `allowCrossing` (§5.15 models). `profile` is the whole model profile as the desktop knows it, so a host needs no catalogue (R4578)                                                                                                                                                                                                                                                                                                        |
| `blockedModels?` | up to 8 models of the chain that the host cannot use, because the agent program has no login there. None is in `models`. The host names them in the log of the run and never asks them (L04 §5.9, R4967)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `skills`         | the skills that the agent may load, each with its version, texts, tools and files (`path`, `blobId`, size, executable) (L12, R4887); read-only on the host                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `memory`         | the pinned items of the agent and of the workspace, each with its kind, scope and date (L11, R4887)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `tools`          | granted tool names, the classes that the person added to a native tool (`classes`, R4901) and the grants. `accounts`: each integration account with its label, address, place in the catalogue's sign-in methods and one ref per credential field (L16 §5.11). `mcpServers`: servers of the run's host with their launch config, arguments, environment and what the person approved (`pins`: files, integrity and lock), where each secret value is replaced by its ref (L15 §5.15). `mcpTools`: every approved MCP tool with its definition and `via`, `host` for a server that starts there and `home` for the rest (§5.20, R4961)                        |
| `guardrails`     | rules applying to this agent, limits, egress allow-list, the paths that the person denied (`denylistExtra`, R4886), what the person said about commands without a sandbox on this host (`unsandboxed?`, R5555), taint state (L09)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `computer?`      | what the settings of the desktop say about browser and screen: `headless`, `idleMinutes`, `browserMinutes`, `takeOverMinutes`, `desktopMinutes`, `desktopActions`, `typeDelayMs` (L23 §2.4, §5.11, R5107). Absent means the defaults. What is switched off has no tool in `tools`                                                                                                                                                                                                                                                                                                                                                                            |
| `home`           | the run's own agent's targets for `home.*`, every kind the §3.2 check names: agent memory scope, knowledge item ids, task id, skill ids, routine ids, worker agent ids (`delegate` targets and channel members), desktop MCP servers and their tools, vault login entries the agent may fill on that host (L23 §5.11), and the granted home tools (L11, L12, L13, L17, L18, L19, L15); copied to `host_runs.home_grants` of the row whose bundle it is (§2.4 `grants_run_id`)                                                                                                                                                                                |
| `budget`         | `{ runCapMicroUsd \| null, runCapTokens \| null, basis, periodCapMicroUsd \| null, maxWallMs, maxTurns }` (§5.17)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `prices`         | the price rules of every model in `models` (L21), each `{ id, version, modelId, rule }`, so the host ledger computes cost the same way                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `credentialRefs` | `{ ref, kind }` of every ref the run will receive through `hostlink.runs.credentials`: provider, integration accounts, git, host MCP env, `secret://` env                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

**Providers:** `api-key` and `none` (custom endpoint) connections run on the host with the shipped
credential. A `local` connection whose base URL is a loopback address means a server on the desktop.
The host reaches it through a **stream-local** remote forward to
`~/.koda/n/<ns>/run/provider-<way>.sock` (0600 in the 0700 `run/`, §2.6), to which the host Core
connects, so no other host user can reach the unauthenticated local server. There is one way per
server (`<way>` = the first 10 hex digits of the SHA-256 of its origin) and not one per run (R5037).
The desktop opens it before the first `runs.start` that needs it, and again in step 7 of a reconnect,
and closes it when no run at work there needs that server. Where the host's sshd refuses stream-local
forwarding, or the path would be longer than a socket path may be, a TCP remote forward to a free
port of the host's loopback takes its place. A Windows host always gets the port (R5070, R5658). The
desktop writes the port to `provider-<way>.port`, the host reads it only while the desktop is linked, and the host card says that other users of that host
can reach the local model server while a run uses it. On a host the Core never asks a loopback address
of a `local` connection itself: without a way the call fails with `provider.local_unreachable`. While the link is
down those calls fail retryably and the fallback chain applies. Any other `local` URL must be
reachable from the host (checked by the host Core when it accepts the start, below, else
`host.provider_unreachable`); `cli` connections run the host's own CLI
login (§5.31, R59) and never carry a token (ADR 0003).

**Projects of a host with a Core (R4907).** The desktop owns the list of projects, their trust and
their worktrees, and reads them over SSH as for a host without a Core (L20 §5.1). The Core of the
host keeps the checkpoints of its runs in the repository. It fetches nothing by itself, asks no
forge and removes no worktree.

**Models (edge3#9, R70 (1)).** A host run uses the same model chain as it would on the desktop: the
primary model, the agent's fallback chain and the role models of L04 §5.9 / L07. The desktop builds
`models` at dispatch and filters it exactly as L04 does locally: a hop that needs crossing is
included only when the agent's `allowCrossing` consent (L10, L04 §5.9) covers it, so the host can
never reach a provider or a billed model the desktop would not have used. Every included hop's
credential is a ref in `credentialRefs` (sent per §5.10) and its price rules travel in `prices`.
**Reachability is checked by the host Core when it accepts `runs.start`** (no link procedure asks
the host beforehand): a fallback hop it cannot reach is dropped from its working chain — the bundle
is unchanged, so `bundleSha256` still matches — and the run's first mirrored event names it
(`model.fallback_blocked`, L04); an unreachable primary with no reachable fallback hop rejects the
start with `host.provider_unreachable` (§4.6 `rejected`). The host Core's L04 then applies fallback, retries
and `model.*` events exactly as locally. `conversations.switchModel` on a host conversation is
applied on the desktop and takes effect with the next bundle; a running host run keeps its chain
(§5.24). A conversation on a host gets its title from the desktop, when its first run has ended and
is mirrored (R4889).

### 5.16 Mirror sessions and event pull (phase 2)

- A conversation targeting a remote-core host has sessions with `host_id` set; each is a mirror,
  created by the desktop (§4.5). `mirror_of` holds the host session id from the first accepted
  start.
- **Copying:** mirrored events keep the host's `seq`, `type`, `v`, `at`, `principal`, entity ids and
  payload; `session_id` becomes the local mirror's id, and reference fields that name desktop
  entities (conversation, agent) are overwritten with the mirror's own values. Hence the pull
  cursor is the mirror's own `sessions.last_seq` and no extra column is needed.
- **Run headers: one feed (edge5#2).** Every run the host creates, of any kind, gets its header and
  the next `runSeq` in the transaction that creates it. The desktop learns of host runs only from
  `hostlink.runs.after`, never from a session page or a watch payload: on every watch item whose
  `runsHead` is past `host_sync.runs_cursor`, it reads `hostlink.runs.after` until `more` is false
  (§4.6 rule 5 creates the rows), then, for a host with installs, `hostlink.automations.runsAfter`
  until exhausted (§5.33.9), **before** it pulls any session page or ledger page of that item,
  accepts any approval copy of it, and before the next flush page (§5.19). A `home.*` call naming a
  run without a row triggers the same read once (§3.2). Reconnect step 4 is the first execution of
  this rule (§5.28).
- **Pull:** the desktop keeps `hostlink.sessions.watch({ after: remote_change_seq })` open while
  linked. After the run-header rule above, for every mirror whose host `lastSeq` exceeds its
  `last_seq`, it pulls
  `hostlink.sessions.events({ after: last_seq, limit: 500 })`, validates each event with the L06
  schema of its type and version **and** the namespace check of §5.27, appends the page in one
  transaction (projections updated as for local events, L06), then `hostlink.sessions.ack`. The logs
  of up to 16 mirrors are read side by side. Their pages are written in the order of the item, and
  several share a transaction until 3 ms or 500 events are over (L02 §5.3). A page is a part of it
  that fails alone, and the last page of a log marks its mirror `live` in the same transaction. A
  Core that ends between two pages goes on from `last_seq`; an ack that was lost comes with the next
  page (R5683). A gap,
  a duplicate `seq`, an invalid event or a foreign id rejects the whole page — nothing from it is
  applied — and moves the mirror to `detached` (`host.mirror_invalid`, §4.5). Then, when the item's
  `usageHead` is past `usage_cursor`, it pulls the ledger (§5.17).
- **Runs:** the local `runs` row of a root run exists from the send (§5.25); every other run the
  host has (sub-agent, host-decided worker, autonomous) gets its `host_runs` and `runs` rows from the
  run-header feed above (§4.6 rule 5) before its first event is applied, so a linked host run that
  spawns a sub-agent keeps its mirror `live`; a mirrored `run.created` for a run without such a row
  still rejects the page (§5.27), which can only happen when the host sent an event of a run it gave
  no header. After acceptance a mirrored run changes
  state only from mirrored `run.state_changed` events; the local scheduler never dispatches it and
  only the host's limits apply. Mirrored runs keep no local `steps` or `tool_calls` rows: their work
  rows are projected from the mirrored `step.*` and `tool.*` events.
- **Blobs** referenced by mirrored events are fetched lazily with `hostlink.blobs.read` when first
  viewed or imported. Blob ids are content hashes, so they are outside the namespace rule (§5.27,
  R79); bytes fetched from the host must hash to the id before a `blobs` row is inserted (a mismatch
  refuses that blob, `host.mirror_invalid` on the viewer, and detaches nothing); an existing `blobs`
  row is never rewritten. **A digest that a host names is a claim, not a proof (R5319).** A mirrored
  message owns a blob at once only when this desktop took it to that host for a run of the same
  session, as with the user's own attachment. Any other one waits in `mirror_blobs`, also when its
  bytes are here, until this host has sent them: a viewer who may read them otherwise sees them
  meanwhile, and the fetch goes on behind it. So a host never gets a file through `home.blobs.read`,
  a retry or a new history that it did not have.
- **Commands on a mirror** follow §5.24; the user's message before the host echoes it lives in the
  outbox (§5.25).
- **Origin and trust:** every mirrored event belongs to a session with `host_id` set, and every
  domain event the desktop emits from mirrored data carries `origin: 'host:<hst_id>'`. Desktop
  consumers treat that content as untrusted: L18 event triggers fired by it run tainted from the
  start (L18 §5.9, §5.13). Mirrored sessions are searchable like local ones (L25 §2.1), and L11
  treats memory written from host runs like that of a local session of the same agent, keeping the
  run's taint (L11 §5.7).
- **Re-seed:** when a mirror is `detached` (its runs already settled and stopped by §4.5) and the user continues, `hosts.reattachMirror` opens a
  new local mirror session (`opened_reason: 'handoff'`, L06) and the next bundle seeds a new host
  session from the old mirror's model-visible history; the new session starts in the old one's
  taint state (L09 §4.3, R56).
- The status bar job `host-log:<hst_id>` (L22 §5.6 `sync_jobs`) reflects the pull: L24b registers
  and updates the row and emits `sync_job.changed`.

### 5.17 Ledger mirroring and budgets (phase 2)

L09 §5.13 owns the budget policy (edge3#8); this section is its transport.

- The host Core records its model calls in its own `usage_events` (L21) with `host_id` NULL and the
  bundle's price rules. The desktop pulls `hostlink.usage.after({ cursor: usage_cursor })` and
  hands each page to L21's `mirror(hostId, rows)` port, which inserts each row with the **same
  `id`**, the host's `idempotency_key` stored as `host:<hst_id>:<key>` (L21 §5.12 rule 3, so a host
  can never collide with a local run's key), `host_id = <hst_id>`, ignoring a conflict on either
  unique column, and accepts a row only for a run of a mirror of that host (L21 §5.12). The rows of a page are
  written in transactions of a few ms, and `usage_cursor` moves after the last one (R5683). Each row carries L21's `MirroredUsageRow`
  fields, including `cost_source`, `cost_micro`, `image_count`, `tool_fees_json`, `price_rule_id`
  and `price_rule_version` (L21 §5.12 rule 3, work4#19). Replays and re-pulls change no sum.
- **Order and model check (L21 §5.12 rules 2 and 2a).** The `host_runs` rows and mirrors of every
  host run are created by the run-header feed (§5.16) before any ledger page that names them is
  pulled, at reconnect and while linked, so their rows find their run. Each `host_runs` row keeps the
  model ids of the bundle it ran from in `model_ids` (§2.4); L21 checks every mirrored row's model
  against it.
- **Two caps.** At dispatch L09 computes `runCapMicroUsd` (what remains of the run budget, in its
  basis) and `periodCapMicroUsd` (the smallest remaining amount among the agent-day and
  workspace-month budgets that apply, or null). `runCapTokens` is what remains of `limit_tokens`
  for models without a price (L09 §5.13). The host Core's L09 enforces them on the root run and its
  sub-agents:
  - crossing the **run cap** puts the run in `waiting_approval` with a `budget` approval, proxied
    like any approval (§5.18); `extend` carries no amount: the host and the desktop both add the
    caps of the bundle once more when the answer is applied (R4951);
  - crossing the **period cap** holds the run `budget` (L00 §5.1) on the host. It is never lifted
    by an approval card: only `hostlink.runs.budget` with a new `periodCapMicroUsd`, which the
    desktop sends when its own agent-day or workspace-month budget changes (raised by the user, or
    rolled over, R35), lifts it. The number counts the whole tree since its start (R4957). The
    desktop sends it again at every reconnect.
- **Committed spend, per root (hosts-b #9).** While a host root run is non-terminal (its
  `host_runs` row in `outbox`, `dispatching` or `accepted`), for each desktop budget the root counts
  against, the desktop adds `max(0, cap sent for that budget with the root − the mirrored spend of
the root's whole tree so far)` (in that budget's basis) as committed spend in its own checks (L09
  §5.13). `worker` and `sub` rows reserve nothing of their own (the host's L09 counts them against
  the root's caps, §5.32): they contribute their mirrored spend only. `autonomous` rows contribute
  their mirrored spend only; the unspent budget envelope is their reservation (§5.33.7). So the
  mirrored rows and the cap are never counted twice, a tree reserves its root's cap once, and a
  mirrored cost above the cap (L21 §5.12 keeps a provider-reported cost) never makes committed spend
  negative (work4#19); once the root is terminal or `tombstoned` (a detached mirror, §4.5) only the
  mirrored rows count.
  Concurrent local and host runs therefore cannot overshoot a budget together.
- Wall-time and turn limits travel in `budget` and are enforced on the host.

### 5.18 Approvals proxying (phase 2)

- The host Core's L09 creates approvals for host runs as usual. On the host nobody but the linked
  desktop can answer them, except a device that the user let in with §5.18.1.
- **Accepting a copy (edge3#5, R50 f).** The desktop creates its copy from the watch stream only if
  the approval's `run_id` is any `host_runs` row of this host (root, worker, autonomous or
  sub), and its `apr_` id is unused locally or already that host's copy (§5.27). It takes
  `kind`, `details` and `expires_at` from the host but **recomputes `answerableBy` on the desktop**
  from the kind (L09 §5.8). A copy failing these checks is not created (§5.27).
- **Whose question it is (R5449).** The rows of the details are the host's own words. The card says
  "On <host>." from `hostId` for every copy, and names the target, whatever the rows say. No line of
  this computer is left out because a value of a row looks like it.
- An answer is applied locally (first answer wins locally) and forwarded with
  `hostlink.approvals.answer`; the host applies first-answer-wins again and reports the outcome,
  which the desktop copy adopts (§4.7).
- **"Always allow" on a host approval applies to that run only (R50 f).** The host run receives an
  allow for the rest of that run (its sub-agents included); no rule is created or widened on the
  desktop or in any later bundle. A host can therefore never create or widen a desktop rule. The
  card says "for this run on mac-mini". A worker of another agent in the same tree asks for itself:
  a rule belongs to one agent on the desktop too (R5102).
- Expiry follows L09 and is decided by the host's clock; the desktop shows the host's `expires_at`.
- **After an expiry (R4959)** the run waits on the host, so Retry and Continue without go there with
  `hostlink.approvals.retry` and `.continueWithout`. The desktop checks first who may do that. A host
  of an older contract answers `host.unsupported_operation`.
- **What the list of the host says (R4958).** The first item of each link names every open approval
  and the newest 200 that ended. A copy that is open here and not named there is over
  (`run_stopped`). Later items name only what changed. An answer of the host has the name of a device
  that was paired with that host, or `host:<id>`: a host cannot say that the person at this desktop
  answered, nor one of the devices of this desktop (R5324).

#### 5.18.1 A device that answers a host (R4482, ADR 0194)

A run of an autonomous host (§5.33) may wait for an answer while this computer is off. With "Let my
devices answer this computer" on, the host Core joins the relay of `remote.relay.url` with a room of
its own. The switch is local, off by default, needs `autonomy = 'on'` and shows
`hosts.autonomy.device_path_risk` first. It ends with autonomy.

- **Keys.** The host makes the room key and the static Noise key itself and seals both in its vault
  (§5.33.3). The desktop learns the room id and the public key, and `hosts.autonomyStatus`
  says the room as `{ id, attached }`, or null while the switch is off or the host has made no keys
  yet (R5005). `attached` is false while the host is not linked. The dialog prints the `--room`
  option for the relay, which serves only the rooms it was started with (L24 §5.8). The keys go with
  the switch and with a vault key that others could read, so the next room has another id and every
  device of the old one is revoked (R5012).
- **Pairing** starts and is approved at the desktop while it is linked:
  `remote.pairing.start { hostId }` makes the token here and sends its hash with
  `hostlink.deviceRoom.openPairing`. The device claims it in the room of the host, both screens show
  the digits of that handshake, and approving adds the device to the list. A device paired with this
  computer is not paired with a host. Pairing needs the host in its room now
  (`remote.relay_unreachable`) and the switch on (`remote.disabled`). A key that this computer knows
  already is refused. When the host does not take the new list, the device is revoked again.
- **The list.** `hostlink.deviceRoom.set` carries every device of the host and a `rev` that only
  grows. The host refuses a lower `rev`, closes each device that is missing and forgets its key. It
  answers a lower `rev` with its own, and another list under the `rev` it has with the next number.
  A desktop that gets a higher `rev` than it sent went back in time: it revokes its devices of that
  host and sends the list again (R5011). A
  revocation goes out at once while linked and is owed otherwise, before anything else of §5.28
  step 2.
- **What it may do.** Scopes `read` and `approve`, and no other. `read` covers the runs of that host
  and their open approvals. `approve` answers a kind with `answerableBy: 'any'`, computed by the
  host from the kind (L09 §5.8). An "Always allow" counts for that run (§5.18). The device may engage
  the kill switch of the host with `approve` and cannot release it. The host has its own list of
  procedures for its room and does not use the scopes of the desktop (R5013). Every other procedure
  answers `rpc.forbidden`, and nothing of this computer is reachable there.
- **An end.** The person chooses it as for a device of this computer (L24 §4.3), Never by default. At the
  host a device lives at most as long as the lease of its installs (§5.33.8), and
  30 days when the lease has no end. It is renewed at the desktop every 6 hours while linked. The host refuses an
  expired one by its own clock.
- **Afterwards.** The answer is an event of the host with the device as principal. The desktop
  mirrors it with the approval (§4.7), and an answer given here at the same time loses if the host
  had one first.

### 5.19 Home services (phase 2)

- `home.*` calls are made by the host Core's tools that act on desktop-owned state, over the same
  link (§3.2). Each carries `{ rootRunId, runId }` and is authorised by the check of §3.2 (edge3#7):
  the root and the calling run are `host_runs` rows of this host (the run-header feed creates them
  before any home call of the run is decided, §5.16), and the tool and target are in the
  `home_grants` of the calling run's `grants_run_id` row (§2.4): the grants of the agent whose
  bundle the calling run (or its nearest bundled ancestor) runs, never another agent's.
- **The desktop decides (R79, edge4#4, edge4#12).** A call that passes the check is evaluated by the
  desktop's own L09 with the desktop's rules, as for a local run of the **calling run's agent**
  (`runId`: for a worker of agent B under a root of agent A, B; work5#13), with these inputs:
  - **taint:** always tainted, source `{ kind: 'host', ref: <hst_id> }` (L09 §5.15), plus every source the host reports and the
    mirror's own taint (L09 §5.20). A host that reports `taint: none` changes nothing;
  - **instruction source, unattended, chain depth, mode:** the stricter of what the host reports
    (for a replay: what it recorded at call time) and what the desktop knows from the mirrored run
    (`instruction_source` of the run, `unattended` of its trigger, `chain_depth` + 1 for routine and
    worker creation, the lower mode);
  - **the host's own verdict** (`hostDecision` on `home.mcp.call`) is recorded for the audit row and
    only gates whether the host sent the call; it never satisfies an ask on the desktop.
    An `ask` creates a **desktop** approval (L09 §5.8 `answerable_by` computed on the desktop), not a
    proxied copy; a `deny` returns the L09 error to the host tool.

  | Home service             | Host tools                                                | Desktop owner and how the result returns                                                                                                                    |
  | ------------------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `home.memory.*`          | `recall`, `remember`, `forget`, … (L08 §5.10)             | L11; memory-write approvals and the R67 pin approval are created on the desktop and answered there or from a device; `pending_approval` is returned as such |
  | `home.knowledge.search`  | `knowledge_search`                                        | L13                                                                                                                                                         |
  | `home.tasks.call`        | task tools                                                | L17 §3.4, with the calling run's agent (assignee and author checks); `rootRunId` only for the fan-out count                                                 |
  | `home.skills.write`      | `create_skill`, `revise_skill`                            | L12; the `skill.write` approval is created on the desktop; a new skill version reaches host runs with the next bundle                                       |
  | `home.routines.call`     | routine tools (L18 §5.15)                                 | L18 §5.15 (agent-written routines start paused or tainted per L18; chain depth as above)                                                                    |
  | `home.workers.start`     | `delegate`, `channel_*` (L19)                             | L19 §5.3 checks and R57 model rule on the desktop; the worker starts tainted (§5.32); where it runs: §5.32                                                  |
  | `home.mcp.call`          | MCP and integration tools that run on the desktop (§5.20) | L09 decides on the desktop (`allow`, `ask` → desktop approval, the call parks until it is answered or expires; `deny`); then L15 / L16 execute it           |
  | `home.vault.requestFill` | `browser_fill_secret` on a host browser (L23 §5.11)       | L23 §5.9 fill rules and its fill approval, on the desktop (§5.20)                                                                                           |
  | `home.blobs.read`        | reading a blob of the run's inputs                        | L14                                                                                                                                                         |

- **Idempotency without expiry (R77, edge4#6).** Commands carry `callId` (the host tool call id). The
  desktop writes `host_home_calls` in the transaction that applies the effect, or that parks the call
  on an approval (`pending_approval`, with the payload), so a call repeated after a lost reply —
  minutes or weeks later — returns the stored result or re-attaches to the parked approval, and
  executes nothing new. A row may be pruned once no repeat can come — a replayed call when a flush
  answer's `storedThrough` covers its `seq` (below); a live call in the transaction that deletes
  its calling run's `host_runs` row (§2.4 retention: a terminal run makes no further calls) — and it
  is pruned only
  when its `outcome` is `applied`, `denied`, `failed` or `discarded` (edge5#4): a `needs_user` row
  stays until `hosts.resolveDeferred` answers it and a `pending_approval` row until its approval
  resolves, whatever the flush says. L00 §4.3's 24 h window does not apply to host calls.
- **How far an answer taints (R5131).** The answer of a read that is outside text says `level`,
  `exposed` or `tainted`, as the desktop raised it for its own session of the run. The host raises its
  session as far and no further. An answer without `level` taints as the text of any tool does.
- **What a run begins with (R5130).** Recall and injection are the two searches with `start: true`.
  They ask for no `limit` of their own, because the desktop gives as many as a run here gets. The
  host waits 5 s for each. Without an answer it uses what came with the install, or begins without.
- **A call in flight when the link drops is not failed (edge5#3).** One rule for every `home.*`
  command the host sent while linked and had no answer for when the link dropped: it keeps its
  `callId` and is never re-issued under a new one. A command that reaches its 30 s timeout while the
  link stays up is treated the same way for that call: same `callId`, deferred (a deferrable write)
  or repeated (the rest), never failed as if nothing had happened.
  - A deferrable write (the table below) becomes a `deferred_home_calls` row with its call-time
    provenance; the host records these before it accepts any new call as deferred, so `seq` keeps
    call order. It is replayed at reconnect step 6 like any deferred write, and the desktop answers
    it from `host_home_calls` if it had already applied it.
  - `home.mcp.call` and `home.vault.requestFill`: the host keeps the tool call open and repeats it
    with the same `callId` as the first item after reconnect step 6; the repeat receives the stored
    result or re-attaches to the parked approval. On the desktop a parked call whose link dropped
    keeps its approval; when it is answered meanwhile the desktop executes the call and stores the
    result for the repeat. For a fill, the desktop stores `filled_sent` only once the
    `hostlink.runs.credentials` delivery was acknowledged; an approved fill whose values could not
    be delivered is stored as `{ status: 'denied', code: 'computer.secret_not_on_host' }`, so a fill
    value is never sent twice.
  - If the run's own limits end the wait first (wall time, stop, kill switch, its approval expiry),
    L08 §4.1 settles the call: a call in L08's home-effect set (every `home.*` call that is not a
    read of L08 §5.10's table, `delegate` and `channel_*` included) becomes outcome unknown and
    asks; it is never retried automatically under a new id.
  - `host.home_unreachable` and `computer.secret_not_on_host` apply only to calls **first made**
    while not linked.
- **While the Core link is not `linked`, and until the reconnect sequence has replayed the backlog**
  (L18 §5.13.5, R70 (4)): the host treats home commands as offline from link loss until it has
  answered a flush page with `remaining: 0` on the new link (§5.28 step 6), so writes made during
  the reconnect sequence join the backlog in `seq` order instead of overtaking it; reads go live as
  soon as `hostlink.hello` has been answered. Meanwhile reads use what the host holds
  (pinned memory and the memory snapshot for `recall`/`memory_search`, the knowledge copy when the
  installed automation has one, skills from the bundle); a read only the desktop can answer fails at
  once with `host.home_unreachable` (retryable) and the run continues. While the link is down
  `home.mcp.call` fails the same way and `home.vault.requestFill` fails `computer.secret_not_on_host`
  (L23 §5.11); one of them first made after the link is back but before the backlog is replayed
  waits for it like an in-flight call (above). **Writes are
  deferred**, never failed and never silently dropped (this applies to calls that pass the §3.2
  check; a replayed call that fails it is answered `rpc.forbidden` and audited, §3.2). The host records each in `deferred_home_calls`
  with the caller's provenance **at call time** (R77, core4#16, work4#5): `taint_state`,
  `taint_sources`, `instruction_source`, `unattended`, `chain_depth` and the effective `mode`, plus
  `seq` for order; the tool gets `{ status: 'deferred', callId }`, which each owner reports to the
  model (L11 §5.10, L12 §3.3, L17 §3.4, L18 §5.15, L19 §5.4):

  | Service              | Deferred calls                                                                                                                                        |
  | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `home.memory.write`  | `remember` (a pin request keeps `pin: true` and becomes the pin approval at replay, R67), `forget_memory`                                             |
  | `home.skills.write`  | `create_skill`, `revise_skill`                                                                                                                        |
  | `home.tasks.call`    | `task_create`, `task_update`, `task_comment`                                                                                                          |
  | `home.routines.call` | the routine write tools of L18 §5.15                                                                                                                  |
  | `home.workers.start` | `delegate` to an agent the host holds no installed template for, any `on: 'desktop'` call, and `channel_*` (§5.32; installed targets run on the host) |

  At most 500 calls are `pending` per namespace. At the cap a further deferrable write returns
  `{ status: 'deferred_full' }` and the host holds the calling run with reason `home` (L06 §4.2) until
  the backlog drains at the next link; nothing is dropped (core4#16).

- **Replay (reconnect step 6, §5.28).** The desktop pages through `hostlink.deferred.flush { limit:
50, ackedSeq: host_sync.deferred_acked_seq }` until `remaining` is 0, applying the run-header rule
  (§5.16) before each page, so the root, the calling run and its mirror exist whatever happened
  offline or during the sequence (edge4#1, edge5#2). In each page the host first deletes its `stored`
  rows with `seq` ≤ `ackedSeq`, then replays its `pending` rows in `seq` order through the same
  `home.*` procedure with `replay`: the row's `seq` and the recorded provenance (`recordedAt`,
  `taint`, `sources`, `instructionSource`, `unattended`, `mode`, `chainDepth`). The desktop:
  1. runs the §3.2 check, accepting a root in `ended` for a replay (a run that finished offline still
     delivers its writes);
  2. answers a `callId` already in `host_home_calls` from it;
  3. otherwise decides with L09 as above (recorded and current state, the stricter wins) and applies
     the effect and the `host_home_calls` row in one transaction.
     The host, on each result, stores `result_json`, marks the row `stored`, and **appends
     `home.deferred_result` to the caller's session log itself** (R77, edge4#7): the session log stays
     the host's, and the desktop receives the event by the normal pull, never writing a
     `session_events` row into a mirror. When the calling run is still non-terminal, the host delivers
     the result to the model at its next step (L08 §5.10: a tool-result addendum; CLI runtimes: the
     next `TurnInput.preamble`, L05).
     **Acknowledgement by `seq` (edge5 simplification).** Each answer carries `storedThrough`, the
     highest `seq` with no `pending` row at or below it on the host; the desktop stores it in
     `host_sync.deferred_acked_seq` and sends it back as the next request's `ackedSeq`, and the host
     then deletes its `stored` rows up to it. Replayed `host_home_calls` rows with `seq` ≤
     `storedThrough` can never be repeated and are pruned under the outcome rule above. Two integers
     replace any list of ids, so a page stays small after any absence.
- **A write that fails on replay is never dropped (R77).** A `deny`, a validation error, or a target
  that no longer exists is answered to the host as `{ status: 'failed', code }` (the host appends it
  in `home.deferred_result`), and the desktop keeps the payload in `host_home_calls`
  (`outcome = 'needs_user'`) and raises the needs-you inbox item `host.deferred_needs_user` on the
  mirrored conversation with the payload, "Apply now" and "Discard" (`hosts.resolveDeferred`). "Apply
  now" re-runs the decision attended, the user as principal (approvals as for a local call); "Discard"
  records `discarded`. Either answer emits `host.deferred_resolved { hostId, callId, outcome }`
  (`applied` \| `discarded`), which closes the needs-you row (L25 §5.13); an "Apply now" that asks
  again keeps the row until its approval is answered. The payload stays applicable for as long as
  the row is `needs_user`, however many flush pages pass (edge5#4). An `ask` is not a failure: the result is `pending_approval` and the approval
  lives on the desktop like any other. A retryable failure (`internal`, timeout) leaves the row
  `pending` for the next page.
- **Deferred `delegate`.** Replay starts a worker only under L19 §5.4's rule for a caller that ended
  (a detached worker within 24 h of `recorded_at`, else an inbox item "Run it now?") or did not
  wait (a detached worker); detached workers are exempt from §4.9's caller-terminal stop
  (work4#16). A call waiting for "Run it now?" is recorded in `host_home_calls` with `outcome =
'needs_user'` (so `DeferredWriteSource` lists it, §3.1) until the user runs it (`applied`) or
  discards it (`discarded`).
- `home.memory.write` carries `pin?: boolean` in `input` (R67): a pin request becomes the
  desktop's `memory.write` approval with the pin flag shown, never an automatic pin.
- Per run ≤ 10 concurrent home calls, enforced on the host: an eleventh waits on the host until
  one returns (the desktop answers an eleventh that arrives anyway with retryable `host.busy`,
  and so does a desktop that has not probed the host yet, R4986);
  each has a 30 s timeout, except `home.mcp.call` and `home.vault.requestFill`, whose timeouts
  include the L09 approval expiry (§3.2).

### 5.20 MCP and integrations on hosts (phase 2)

- **Servers on the host.** Servers whose `host_id` is the run's host ("run on host") are spawned by
  the host Core from the bundle; every launch kind is allowed (L15 §5.15, R70 (2)), npm and PyPI
  servers through the managed or system runtime on the host (§5.34). Their launch config comes in
  the bundle and their secret env values as credential refs (§5.10).
- **Definitions (R4961).** The host gets each approved definition as the desktop stored it, so the
  model sees the same words and the host computes the same hash. It parses the text before it uses
  it. A server that says something else there makes the tool unavailable (`mcp.tool_changed`).
- **What stays of a server on a host (R4970).** The host stores a server as the desktop approved it
  and starts it when a tool is called. A changed launch config ends the one at work. The server of a
  stopped run ends at once, the one of a finished run with its values, ten minutes later. A host
  keeps at most 50 servers and drops the oldest that no open run names.
- **A bundle without room (R4972).** More than 64 servers, 1,000 tools, a definition over 256 KB or a
  bundle over 4 MB fails the run on the desktop with `host.bundle_too_large`. Nothing is left out in
  silence.
- **Servers on the desktop** (desktop stdio servers, user-added HTTP servers, remote-MCP
  integrations whose token does not travel): their tools are in the bundle's `tools` with
  `via: 'home'` and run through `home.mcp.call` while the link is up. The desktop checks the server
  and tool against `home_grants`, re-checks the tool's approved definition hash (L15 §5.6), **decides
  the call with its own L09** (§5.19: tainted caller, the desktop's rules, an ask becomes a desktop
  approval and the call parks until it is answered or expires) and only then calls it with the
  account the bundle routed; the result is returned as untrusted content and taints the host run as
  locally. Secrets, consent hashes and per-call logging stay on the desktop (the R7
  property, kept for hosts).
- **Integrations.** Account routing and grants are evaluated at dispatch and travel in the bundle.
  A tool whose account's credential may travel (L16 §5.11) runs on the host: native connectors with
  their API client, remote-MCP integrations by the host Core connecting to the vendor's MCP URL with
  the access token (same resource, same audience). Any other integration tool runs through
  `home.mcp.call`. An integration without an MCP server is in `mcpTools` and in the call with the
  id of its account in place of a server (R4985). Such an entry is always `via: 'home'` and names an
  account that the run was given; a connector that works on the host has no entry. The host keeps
  both kinds under the integration, so a run with the token and a run without it can work there at
  the same time (R5100).
- **The question ends with its run (R5330).** When a run on a host is stopped here, ends, or its row
  leaves `accepted` in any other way, the approvals that its `home.mcp.call` and
  `home.vault.requestFill` wait for become `cancelled` (`run_stopped`) and their `host_home_calls`
  rows `denied`, in the same transaction. A stop does it at once, also without a link, for every run
  of the tree and for its proposals of memories and skills too; a normal end of a caller leaves the
  calls of its workers alone. A call that was begun already goes on, because it may have happened. A
  yes reads the run again before anything is called or sent.
  The kill switch of the host itself does the same to every question of that host (R5445, §5.26).
- **No doubt about a call that was not made (R5331).** A host that is told to stop a run ends its
  waiting calls, and would ask "Did this happen?" about each (L08 §4.1). It asks the desktop once
  more first, for at most 2 s, under the same `callId`: an answer `guardrail.denied` says that the
  call was not made, and it ends `cancelled`. It asks only after a stop of its desktop, which takes
  no new call of such a run, and after its own kill switch on the link that carried the call, where
  the desktop has that call already (R5445). After a timeout or a stop of its own the question could
  begin the call.
- **CLI runtimes** on hosts receive only the host-side `koda` bridge (§5.31); the bridge relays the
  tools above the same way.
- **Vault fill for host browsers** (L23 §5.11 owns the rule, this section the protocol; R79,
  edge4#5). `browser_fill_secret` on a remote-core host calls
  `home.vault.requestFill { rootRunId, runId, callId, secretRef, origin, frameOrigin, fields }`, where
  `origin` and `frameOrigin` are those of the page and frame holding the field, as the host's browser
  reports them. The desktop:
  1. runs the §3.2 check (`secretRef` must be a vault entry the bundle's `home_grants` names);
  2. checks the entry's "Allow on hosts" (L03 `computer.vault_on_host_risk`) and that `frameOrigin`
     matches the entry's origins by L23 §5.9's rule; a mismatch answers `{ status: 'denied', code:
'browser.credential_origin_mismatch' }` and audits;
  3. creates the fill approval **on the desktop** (L23 §5.9 "every fill asks"; L09 decides who may
     answer), whose card shows the host, the origin it checked and the fields — never the host's
     own approval details. Its kind is `tool` with `hostCall` and the tool `browser_fill_secret`, with
     Allow once and Deny and no rule (R5040);
  4. on allow, sends the values with `hostlink.runs.credentials` (`kind: 'vault-fill'`,
     `fillCallId`, `ttlMs: 30000` — a duration, so only the host's clock counts it): one value per
     requested field; for `totp` the code current at that moment, never the seed; then, once that
     delivery is acknowledged, answers `{ status: 'filled_sent' }` (§5.19: an unacknowledged
     delivery is answered `denied`).
     The host fills **only when the `filled_sent` answer for that `fillCallId` arrives**; a value
     not used within 30 s of its receipt is zeroed, so values delivered whose acknowledgement was
     lost (the desktop answered `denied`) never fill a field. After a fill it keeps the values in
     memory only for its redactor until that page navigates away or closes (L23 §5.9), then zeroes
     them; it never writes them to a log, event, snapshot or the vault.
     The host refuses a value that no call of it waits for with `rpc.forbidden` (R5045). A yes that
     comes while the kill switch is on, or after the switch of the entry went off, sends nothing
     (R5043, R5044). A snapshot of the page stays on the host with the other tool results (§5.16) and
     reads `[filled:<field>]` there; the mirror has neither its text nor the value (R5048). The desktop
     primes its own redactor with the same values. With the link down the tool fails
     `computer.secret_not_on_host` with the take-over offer (L23 §5.11); fills are never deferred.

### 5.21 Automations and routines (phase 2)

By default automations and routines targeting a host are scheduled by the desktop (L18 §5.13, R37):
when the desktop is asleep or off they do not fire, L18's missed-run policy applies when it wakes,
and the automation dialog says so (`automations.host_needs_desktop`). For hosts with "Run on its
own" the user may install chosen automations on the host, which then fires them itself (§5.33).

### 5.22 Version skew and multiple desktops (phase 2)

Each desktop has its own namespace on a host (random, generated at `hosts.create`), with its own
data, socket, link token and pinned version; core binaries under `~/.koda/core/<version>/` are
shared read-only. Two desktops at different versions therefore never update each other's host Core.

| Host Core vs desktop                                                 | Active runs on host | Behaviour                                                                                                                                                                                                   |
| -------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| equal                                                                | any                 | normal                                                                                                                                                                                                      |
| same contract major, different version                               | none                | update automatically to the desktop's version                                                                                                                                                               |
| same contract major, different version                               | some                | keep running; features the host's contract minor lacks are hidden; "Update when idle" scheduled                                                                                                             |
| different contract major                                             | none                | update automatically                                                                                                                                                                                        |
| different contract major                                             | some                | `incompatible` / Core link `frozen`: the desktop can list and stop runs through `system.v1.*` only; new runs refused (`host.core_incompatible`); mirrors stay `behind` and catch up after the update (§4.5) |
| host database newer than the desktop's version (desktop rolled back) | any                 | the host Core stays on its version (`newer_on_host`); `system.v1.*` lists and stops runs; new runs refused with `host.core_newer`; "Update Koda on this computer"                                           |

- **What a refused host still does (R5035).** While the state is `incompatible` or `newer_on_host`
  every command on its sessions is refused with that code before anything is written; a message may
  still be deleted. A stop is taken: the desktop sends it with `system.v1.stopRuns` and keeps it owed
  until both sides speak the same contract again, because only then can the host confirm it.
- **Between the modes (R5036).** `mode` changes only while no run works there. Going agentless cuts
  the mirrors (`mode_changed`), and the Core there is stopped at the next connection; its data stays.
  "Continue" then opens a session of this Core with the whole history. Going back to `remote-core`
  needs nothing: the next message opens a mirror, and installs the Core when it is not there.
- **Autonomous hosts across a version change (edge4#9, edge5#5).** A host Core whose namespace's
  desktop, once authenticated (`proofD` verified, §5.14), presents in the challenge a different
  contract major **or** a `schemaVersion` older than the host's own (a rolled-back desktop on the
  same major, `newer_on_host`) enters **`quiesced`** on its own (`autonomy_state.quiesced`, reported
  in `hostlink.hello` and `hosts.autonomyStatus`): installed
  automations stop firing (their occurrences are held under L18's missed-run policy, not lost),
  webhook deliveries to its listener are answered `503` with `Retry-After: 300`, owed approvals and
  running runs continue. The desktop then updates the host Core automatically as soon as its runs end
  (`system.v1.listRuns` shows none; runs paused by `offline_limit` before the freeze do not block
  it: the update proceeds while every remaining run is `paused`, and they resume from the desktop
  afterwards, §5.26), or at once when the user chooses "Stop runs and update now"
  (`hosts.updateCore { stopRuns: true }`: `system.v1.stopRuns`, then the update); for
  `newer_on_host` the host stays quiesced until the desktop itself is updated ("Update Koda on this
  computer"). Once both sides match, the link is `linked` and the reconnect sequence runs normally,
  so the owed removals, the policy and the kill-switch state reach the host first (§5.28); the host
  leaves `quiesced` when it receives the reconcile. A quiesced host still honours the kill switch
  through `system.v1.stopRuns` and its install lease.
- A restored backup of the desktop on a second machine shares the namespace; the second link gets
  `host.link_busy` while the first is live. When it comes first, the runs that it does not know go on
  untouched (§4.6 rule 5). `hosts.update({ resetNamespace: true })` gives the
  copy a new namespace; the first desktop's namespace on the host is untouched. In one transaction
  the copy's mirrors of that host become `detached` (`namespace_reset`, whose runs are settled
  `ended` with nothing owed, §4.5), `host_sync.remote_data_dir_id` is set NULL so the first `hello`
  of the new namespace applies the new-data-directory rule (§5.28 step 1), `core_state` returns to
  `none` (§4.3), and — as L02's import does — every `automations.runs_on_host` naming the host is
  cleared and the host's `host_installs` rows are deleted: the installs belong to the namespace that
  made them, and the dialog says so ("Automations installed on mac-mini stay with the other copy of
  Koda; they will run on this computer"). "Run on its own" is off for the copy: it has no Core there,
  which the switch needs, so the person opts in again once there is one (R5139).
- Each namespace's `core-version` file names its current and previous versions; a version directory
  no namespace names is deleted after an update.

### 5.23 Cleanup and retention (phase 2 unless noted)

- **Credentials:** zeroed 10 min after their run ends, at host Core exit, and on `hostlink.shutdown`.
- **Host sessions:** archiving or deleting a conversation, and `sessions.clear` on a mirror, add the
  host session id to `host_sync.pending_closes`; `hostlink.sessions.close` is sent at once or on
  reconnect (§5.28). The host deletes a closed session's rows setting `hosts.sessionRetentionDays`
  after the close, and never before the desktop acknowledged its last `seq`: until then the host has
  the only copy. A session of a deleted conversation goes at once. A session with a run that is not
  over, a sub-agent that still needs its history, or a deferred home call that nobody read stays.
  Open sessions are never pruned on the host (R5160).
- **Run headers** (`link_runs`) go 30 days after their run left the host, 32 days for a run that the
  host started by itself, because the month's share is a sum over them. The newest one stays, since
  `runSeq` counts on from it (R5161).
- **Tombstones** (`link_tombstones`) are kept 30 days; `host_runs` rows follow §2.4's retention.
- **Blobs** on the host are garbage-collected with the sessions that reference them (L02 GC on the
  host Core).
- **`hosts.forget`** (phase 1 and 2). **Sync first (hosts-b #3).** On a remote-core host, before
  anything is deleted — at once on a reachable host, at the next connect for the owed cleanup —
  every `host_installs` row of the host gets `desired = removed` and the desktop runs reconnect
  steps 1–6 (§5.28): removals return their intake, runs and ledger rows sync, deferred home writes
  replay. Of steps 7–11 only the owed stops are sent; nothing is dispatched. This has a link of its
  own (R5134): the one that was open ends, and nobody else uses the SSH connection before it is
  done. After step 6 every run that still works there is stopped, and its log, its cost and the
  history of its automation are read once more. A Core that fails to start three times, does not know the link
  key, or speaks another contract can tell nothing, so the cleanup goes on without it, with a
  warning in the log. Anything else (a rival desktop, a timeout, a lost link) leaves the cleanup
  owed to the next connect. A person waits at most 30 s for the answer; the sync goes on behind it. Only then does forget
  stop the host Core of this namespace (`hostlink.shutdown`,
  else the pid file's group), ends what the desktop itself still has there (its MCP servers, its
  terminals with their tmux sessions, then leftover `processes` of the host, R5657), removes the boot
  service of §5.33.5, deletes `~/.koda/n/<namespace>/` (with it the vault key and vault), and deletes what the
  desktops share. The folder of a namespace is its claim on that, and the first step of an install
  makes it: when another one is left, only the core versions that nobody names go (§5.13), and with the
  last one `core/`, `bin/`, `runtime/` and `desk/` go too. Nothing else in `~/.koda` is touched, no link
  is followed, and a Core that still runs refuses the removal (R4663). On the desktop
  it deletes the host's L09 `unsandboxed_targets` row and its L05 per-target `full-access`
  acknowledgements (R72). `removed: true` is only said when the folder of the namespace was at the
  place that was cleaned, or when Koda never put a Core there (§5.23.1). A removal that stops on a
  link that works says so (`unreachable: false`) with `owed.cleanupError`: the step, and the word of
  the installer for the reason. It is tried again at the next connection or when the person asks
  again, and `hosts.abandon` is offered beside it (R5433). An unreachable host is reported
  (`unreachable: true`, with its `HostOwedView`), `cleanup_pending` is set, and the cleanup (sync first, as above) runs at the next
  connect; Settings shows what to delete by hand. Its mirrors become `detached` (`host_removed`, §4.5)
  once the namespace is deleted, and `host_sync.remote_data_dir_id` is set NULL, so using the host
  again starts from the new-data-directory rule (§5.28 step 1). When the cleanup has completed, the
  host's remaining `host_installs` rows are settled and deleted (§4.8 rule 5).
- **`hosts.archive`** calls `hosts.forget`. When the cleanup is `done` it deletes the host's vault
  entries (passphrase, password, link token) with `secrets.deleteOwned` (L03). When it is `pending`
  (edge4#10 a) the connection secrets and the link token are **kept** — the cleanup needs them — and
  the archived host keeps reconnecting with backoff only to run the owed cleanup (reconnect steps
  1–6 and the cleanup; no dispatch); they are deleted when the cleanup completes or the user abandons
  it. Installed automations do not block an archive: their rows get `desired = removed`
  (`host_archived`, §4.8) and are settled by the sync-first cleanup.
- **`hosts.abandon`** ("Abandon <host>", `local-desktop`, edge4#10 b) gives up on an unreachable
  host. The dialog shows its `HostOwedView` and acts at the source before deleting anything: every
  OAuth grant made for the host (L16 `integration_host_grants`) is revoked at the vendor with the
  desktop's `revoke_secret_ref` (L16 §5.11), and grants whose vendor cannot revoke a token family
  that way are listed with the vendor's manual revoke link; every copied key (`host_vault_index`
  rows of kind `api-key`, `token`, webhook secret) is listed with its vendor rotation link; the
  statement says the host may keep firing installed automations until their lease ends and will
  delete its vault on its own after `autonomy_orphan_days` without a desktop, that runs and spend of
  that host since `last_sync_at` will not appear, and that events the host handled may fire again
  on the desktop. Then the connection secrets and link token are deleted, every remaining
  `host_installs` row of the host is settled and deleted (§4.8 rule 5), `abandoned_at` set and
  `host.abandoned` emitted.
- **"Delete all data"** (L26 §5.6) calls `HostsPort.wipeRemoteData()`, and **"Remove Koda from this
  computer"** (L29 §5.11) calls the same port; both show the `HostOwedView` of every unreachable host
  before confirming, perform the same revocations at the source as `hosts.abandon` (and settle
  the installs of every unreachable host the same way, §4.8 rule 5), and offer to save
  the list (R78: the owed list survives the wipe only as the file the user saves). There is no last
  link: this computer keeps nothing of the host either, so nothing is read before the deletion
  (R5164).
- **The host side never depends on the desktop to stop (edge4#10 c).** Every `hostlink.autonomy.set`
  carries `orphanAfterMs` (`autonomy_orphan_days`); a host that has seen no desktop link for that
  long deletes its vault rows and key file and stops every install (§5.33.8), even with the lease
  set to "until I change it".

#### 5.23.1 The place of a host (R5432)

An address can be edited (R5349), and a name can lead to another machine without an edit. An edit is
not refused: most of them lead to the same machine. What tells the place is what is there. A host
that this desktop gave a Core (`core_version`) has the folder of its namespace, with `core-version`
or `data/link.key` in it.

- **When it is looked at.** First on every new connection, before a cleanup, a helper, a probe or
  the Core link, when the host has a Core and keeps something: autonomy is on, `autonomy_sent` is
  not empty, an install or a pushed credential exists, or a cleanup is owed. The script only reads.
  It makes no folder, not even `~/.koda`.
- **The answers.** "There": the connection goes on. "Not there": the attempt ends with
  `host.place_changed` in `needs_user`. Nothing is installed, started, removed or sent. No timer tries
  again, and a restart keeps the state (`link_block`). A link that breaks or a host that does not
  answer in time is no answer: it is a lost link with its backoff. A host that answers and cannot say
  (its home folder is not mounted, or closed to the account) goes on, and the next step names the
  trouble. It is the same on Windows, where the script lists the profile, `.koda` and the folder of
  the namespace (R5446). One case is left there: a profile that Windows could not load and replaced
  by a temporary one is an empty folder, and looks like another machine.
- **What the person chooses.** Go back to the old address: this edit is allowed while mirrored runs
  are open, because none of them is reached from here. Or give the old machine up: "Run it here
  instead" for each automation (`hosts.takeOverAutomation`) and `hosts.abandon`, both with their
  warning that both may fire. `hosts.disconnect` leaves the state for now, and `hosts.connect` looks
  again. `resetNamespace` is refused with `host.place_changed` in this state: a new name would forget
  a machine that still works alone, without a word. Until then the desktop fires no installed
  automation, and the installs say that Koda does not reach their computer.
- **A wiped machine** looks the same and gets the same question. A folder that comes back (a disk
  that was not mounted) is found by the next `hosts.connect`.
- **Without anything to keep** a missing Core is installed again as before (§5.13). Its removal still
  stops: `hosts.forget` finds no folder where it cleans, so the cleanup stays owed with
  `host.place_changed`.
- **The removal itself** deletes that folder. When the folder is gone, `core_version` goes in the same
  moment, so a step after it that fails does not look like another machine. When the link breaks
  before the host said so, a removal that began at the same host key goes on there. That is kept in
  memory: after a restart of the desktop the person is asked.
- **Agentless hosts** are not looked at. Koda makes their folder with the first use, wherever that
  is, so it proves nothing. What stays at the address before is files without a key or a program.

### 5.24 Commands on a mirror session (phase 2)

Only operations with a `hostlink.*` procedure are forwarded (R50 c), and every L06 command that
writes a session has a row here: a command added to L06 later ships with its row (a contract test
compares this table with L06 §3). L06 asks `HostRuns.isSupported`, which is false only when the
linked host Core's contract minor predates the procedure (§5.22); read queries always work on the
mirror's local copy.

| L06 command on a mirror                             | Effect                                                                                                                                                                                                                                                                                                                                                                                                       | Link down                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `sessions.send` (`delivery: 'queue'`)               | new desktop run id, local `runs` row and outbox row; dispatched by §4.6; the host queues it behind its active run                                                                                                                                                                                                                                                                                            | outbox row waits; run held `offline`                                                             |
| `sessions.send` (`delivery: 'steer'`)               | `hostlink.runs.control(steer, { messageId, blocks, attachments })` on the head run; no outbox row: the message appears when the host's event is mirrored. After a lost answer the same words go again under the same `messageId`, and the host says them once (R5323). They go to the same run as long as that is open here, also when the log here is behind and shows it as one that takes no word (R5335) | `host.offline` (the composer keeps the text)                                                     |
| `runs.stop`, `runs.removeQueued`                    | before acceptance: tombstone; after: `runs.control(stop)` (§4.6)                                                                                                                                                                                                                                                                                                                                             | owed (`pending_control = 'stop'`); the run shows "Stopping…"                                     |
| `runs.pause`, `runs.resume`, `runs.promote`         | `hostlink.runs.control`                                                                                                                                                                                                                                                                                                                                                                                      | `host.offline`                                                                                   |
| `runs.retry` (last failed run)                      | a new send with the failed run's input (new run id); never rewinds (`rewound: false`)                                                                                                                                                                                                                                                                                                                        | as `sessions.send`                                                                               |
| `runs.retry` of an earlier message                  | `sessions.rewind` to that message (below), then a send of its input on the new mirror                                                                                                                                                                                                                                                                                                                        | `host.offline`                                                                                   |
| `sessions.rewind`                                   | a mirror that the host has not seen yet is rewound here. Else `hostlink.sessions.rewind`: the host applies L06 rewind to its log, restores files from its own checkpoints (L06 §5.13, L20) and opens a new host session; the desktop opens a new mirror on it (§4.5) and returns `composerText`. A lost answer: see below                                                                                    | `host.offline` (files live on the host)                                                          |
| `conversations.fork` of a mirror message            | local: a new conversation with the same host target whose first send seeds a new host session from the mirror's model-visible history up to that message (`seed: { historyBlobId }`, §5.16 re-seed); a `session`-kind fork asks the host for the place of that message (`hostlink.sessions.checkpoint`, R4884) and L20 creates the worktree on the host from it through the host's `Workspace`               | the fork is created; its first send waits in the outbox. A `session`-kind fork is `host.offline` |
| `messages.delete`                                   | `hostlink.messages.delete`; when the host's `message.deleted` is mirrored the desktop applies L06 §5.16.1 to its own copy in the same transaction. A message that still waits here goes with its run                                                                                                                                                                                                         | owed (`host_sync.pending_deletes`); the message shows as deleted at once (R4903)                 |
| `messages.react`                                    | `hostlink.messages.react`; shown when the host's `reaction.set` is mirrored (R4882)                                                                                                                                                                                                                                                                                                                          | `host.offline`                                                                                   |
| `queue.continue`                                    | `hostlink.queue.continue`                                                                                                                                                                                                                                                                                                                                                                                    | `host.offline`                                                                                   |
| `sessions.clear`                                    | local: a new mirror session (§4.5); the old host session is closed (§5.23); the next send starts a new host session with `seed: 'none'`                                                                                                                                                                                                                                                                      | works; the close is owed                                                                         |
| `conversations.switchModel`, `conversations.update` | local; takes effect with the next bundle; running host runs keep their model and mode (§5.15)                                                                                                                                                                                                                                                                                                                | works                                                                                            |

Approvals of host runs are answered through L09 as usual and forwarded (§4.7, §5.18).

**A rewind whose answer is lost (R5321).** The host goes back before its answer is here, so the
desktop notes the rewind in `host_sync.pending_rewinds` first. A refusal of the host removes the
note. When the link breaks or the call ends without an answer, the command fails with `host.offline`
or `rpc.timeout`, the note stays, and nothing is sent to that session until the next link has read
its log (`host.offline`, or `conversation.busy` in the moment between). Then:

- the log ends with `session.closed { reason: 'rewind' }`: the host did it. The desktop asks again
  with the same `controlId`, gets the first answer and opens the mirror of the next session. The
  answer is kept there as long as that session, not for 24 hours like the others;
- it does not end so: the host did not do it, and it is not done later, because nobody waits for it
  any more. But the host may still be writing files, and a message sent now would go to a session
  that is about to end. So the desktop asks with the same `controlId` and a message id that no
  session has (R5334): a host does one request of a name at a time, so the answer comes after the
  first one, and is either its kept answer (then as above) or a refusal that changed nothing (then
  the note goes). Until then the conversation is `conversation.busy`; the rest of the link goes on;
- the host has no answer for it, or the conversation went on in another way: the mirror is
  `detached` (`session_unknown`).

The host counts the session that a rewind opened as one of the desktop from that moment, so its log
can be read before the first run there.

### 5.25 Outbox and tombstones (phase 2)

- **Send (R50 b).** `sessions.send` on a mirror creates, in one desktop transaction, the local
  `runs` row (desktop-generated `run_` id, `host_id`, state `queued`, or held `offline` when the
  link is not up) and the `host_runs` row in `outbox` with the user's message in `input_json`. No
  `session_events` row is written for it: the mirror's log holds only the host's events, with the
  host's `seq`.
- **Where the message is shown.** L06's message list for a mirror is the mirrored messages followed
  by `HostRuns.pendingInputs(sessionId)` — the outbox rows whose `input_json` is set — rendered as
  user messages in state `sending` (or "Waiting for mac-mini" while the link is down). When the
  mirrored `message.created` whose run id is the row's arrives, `input_json` is cleared in the same
  transaction that appends it, so the message appears exactly once. A `rejected` row's message is
  shown in state `failed` with the host's code instead of `sending` (§4.6), with Retry.
- **Dispatch.** When the Core link is `linked`, the host's `concurrency` allows and the desktop's
  kill switch is not engaged (an engaged kill switch pauses the runs of the outbox like every other
  run, and a person resumes them on this desktop, link or not, R90, R5167; a run that meets the switch
  on its way, or whose start was sent before, goes back to `outbox` with its bundle and is paused with
  them, and a host that refuses for a switch that is off here is told the state again and asked once
  more, R5322), the desktop pushes missing blobs, builds the bundle, sets `start_sent_at` and sends
  `hostlink.runs.start`;
  §4.6 governs the rest. Rows are dispatched in creation order per session.
- **Tombstones (R50 a).** A stop or `removeQueued` before acceptance cancels the local run at once.
  If the host may have seen it (`start_sent_at` set) the row is kept as `tombstoned` and a
  `runs.control(stop)` is owed and sent first after reconnect; a row still in `outbox` (the host
  never saw it) goes straight to `ended`. The host Core records a
  `link_tombstones` row for each run id it is told to stop, and refuses a later `runs.start`
  for it with `host.run_tombstoned`, which the desktop treats as success. Credentials are never sent
  for a tombstoned run.
- **Removal from the outbox** (a row that goes to `ended` or `tombstoned` by a stop) clears `input_json`; the message was
  never sent, so it is gone from the conversation, as after L06 `removeQueued`.

### 5.26 Kill switch and offline limit (phase 2)

- **While linked (R50 d).** On `guardrails.kill_engaged` the desktop sends
  `hostlink.killSwitch({ engaged: true })` to every linked remote-core host at once; the host
  applies L09 §5.16 to every run of the namespace (runs `paused` with `resume_to = queued`, calls
  aborted and process groups killed, pending approvals cancelled, new starts refused with
  `guardrail.killed`) and answers with the run ids it paused. `guardrails.kill_released` sends
  `{ engaged: false }`; releasing resumes nothing (L09). Agentless hosts need nothing extra: their
  processes are the desktop's (`kill -TERM -<pgid>`, §4.2).
- **While not linked.** The state is owed: `host_sync.kill_switch_sent` differs from the desktop's
  kill-switch state, and `hostlink.killSwitch` is the first call after `hostlink.hello` on reconnect
  (§5.28). The kill switch does **not** reach a disconnected host before then; the status bar's
  kill-switch item and the host row say "Will stop work on mac-mini when it reconnects".
  A host that was told `engaged` and says in its `hello` that it is not is told again (R4963).
- **The switch of the host itself (R5430).** `engaged: false` goes to a host in two cases only: this
  desktop had told it `engaged` (`kill_switch_sent`), or a person releases the switch here. A host
  that says "engaged" by itself stays so: a paired device may have done it (§5.18.1). The desktop
  learns it from `hello`, from `killSwitch` in `hostlink.sessions.watch` while linked, and from the
  refusal of a run. It shows as `killSwitchOn` of the host and on its card. The answer is not kept
  over a restart of the desktop: the next `hello` says it again. A person ends it with
  `guardrails.releaseKillSwitch`, which works with the vault unlocked also when the switch of this
  desktop is off. `kill_switch_sent` becomes `engaged` for these hosts in that moment, so a host
  that is away is owed the release like any other one.
- **A release lifts nothing that came after it (R5616).** A release can be older than the switch it
  finds: its answer was lost and it is said again, or it was owed to a host that was away. So the host
  counts how often somebody other than its desktop engaged the switch, also while it is engaged
  already (`link_state.switchedHere`). While the last time is not released, `hello` and the watch name
  it (`killSwitchHere`). `releaseKillSwitch` keeps the time that the desktop knew of in
  `host_sync.kill_switch_seen`, and each `{ engaged: false }` carries it as `seen`. The host asks in
  the transaction of the release: when somebody engaged it there since, it stays engaged, and the
  desktop shows it as the switch of the host. A second click of a person lifts that one too.
- **What that host asked for here (R5445).** When the desktop learns of the switch of a host, the
  open questions of the calls of that host become `cancelled` (`kill_switch`) and the calls
  `denied`, as the switch of this desktop does with all of them (L09 §5.16). A yes that comes before
  is checked again in the transaction that begins the call. A call that was begun goes on, as after a
  stop, and so does a worker that this desktop runs for a run there: it does not work on that host.
  What a run had kept for later is still taken: it was asked for before the switch.
- **A run that such a host refuses (R5431)** goes back to the outbox and is `paused`, as one is that
  the switch of the desktop keeps. It is not sent again, and `runs.resume` answers
  `guardrail.killed`, until the switch of the host is released. The banner of the conversation names
  the host and the place of the release. A refusal for the switch of this desktop, whose release is
  still on its way, is answered with that release, and the run is sent once more (R5322).
- **Frozen link.** While the link is `frozen` or the host is `newer_on_host` (§5.22) only
  `system.v1.*` exists, so an engaged kill switch is delivered as `system.v1.stopRuns` (every run of
  the namespace is stopped, not paused: L06 stop, reason `user`) and the host, `quiesced`, fires
  nothing (§5.28).
- **Offline limit (`hosts.maxOfflineHours`).** `hostlink.hello` sends the setting as
  `maxOfflineMs`; the host stores it and keeps `lastLinkedAt` (`link_state`), which it sets when a
  desktop's `proofD` verifies and refreshes while that authenticated link is open, `frozen` and
  `newer_on_host` links included (§5.14). When the host has had no
  linked desktop for `maxOfflineMs`, it pauses every non-terminal run of the namespace exactly like
  the kill switch does (`paused`, `resume_to = queued`) and reports them in the next `hello`
  (`offlinePausedRunIds`, which is where the reason stands, R4962). They resume only when the
  user resumes them on the desktop. Default 24 h (L26). Runs of automations installed on an
  autonomous host are exempt from this limit (being unattended without the desktop is their
  purpose); they obey the install lease (`autonomy_max_offline_days`) and the orphan timer instead
  (§5.33.8).
- **Autonomous hosts.** The kill switch reaches them like any host. While it is engaged the host
  fires no installed automation; an engaged state the host learned stays engaged across host
  restarts (`link_state.killSwitch`) until the desktop releases it.
- **The state on the host (R4875).** The host keeps the engaged state in its own signed row, so it
  survives a restart, and lifts it when the desktop says so over the link, which has proved who it is.
  On the desktop a release needs the unlocked vault (L09).

### 5.27 Namespace check on mirrored data (phase 2)

Schema validation is not enough: a compromised host could send valid events that carry the ids of
local rows (edge3#5, R50 f). Before a page is applied:

1. Every entity id the projector would insert or update (`run_`, `msg_`, `apr_`, artifact, step and
   tool-call ids) must either be absent from the desktop database or already belong to a mirror
   session of the same host (`sessions.host_id` = this host, through the row's session or run). Every
   run id an event names must be a `host_runs` row of this host (created by the run-header feed, §4.6 rule
   5). An artifact has no session of its own: it is new, or it has the same host and the same agent
   (R4909). **Blob ids are not entity ids** (R79, edge4#2): they are content hashes, cannot overwrite
   anything, and are verified by hash when their bytes are fetched (§5.16); a mirrored event naming a
   blob the desktop already holds gives neither the message nor the host a right to it (§5.16).
2. Reference fields that name desktop entities (conversation, agent) are not taken from the host;
   the mirror's values are written instead (§5.16).
3. An approval copy needs a `run_id` that is any `host_runs` row of this host and an `apr_` id that
   is unused or already this host's; `answerableBy` is recomputed on the desktop (§5.18). A run that is
   unknown everywhere is left over from a deleted conversation (§4.6 rule 5): its approval is left out
   and nothing is cut (R4958).
4. Ledger rows are checked by L21 §5.12 (run of a mirror of that host).

A violation rejects the whole page (nothing applied), detaches the affected mirror with reason
`foreign_id` (for an approval or a watch payload whose run cannot be attributed, every mirror of
that host), and writes a `host.mirror_state_changed` audit event. The detach settles and stops the
runs of every detached mirror through the tombstone path (§4.5): the desktop distrusts that host
session from this moment, so it stops it rather than letting it run unseen; work continues only in
a re-seeded mirror (`hosts.reattachMirror`).

### 5.28 Reconnect sequence (phase 2)

This is the one statement of the reconnect order (R77); L18, L06, L08, L21, L25 and the other
sections of this document link here and do not restate it. From the Core link's handshake on, the
desktop runs steps 1–6 in order, then the follow-ups 7–11. A transport failure (timeout, closed
link, invalid frame) drops the link and the sequence restarts from step 1 on the next connect,
except a timed-out page of a paged step (steps 4–6), which is retried up to 3 times first. A
refusal that names one item (a vault put, a template, one install) is recorded on that item, which
stays owed, and does not drop the link: the sequence continues (hosts-b #5). Every step is idempotent, so a restart repeats nothing
that took effect.

1. **Handshake and version check.** The §5.14 mutual challenge (the desktop's contract major and
   `schemaVersion` reach the host only through it), `system.v1.version`, then `hostlink.hello`
   (sends `maxOfflineMs`, `idleExitMs`, `closedSessionRetentionMs`; reads `dataDirId`, `vault`,
   `quiesced`, `offlinePausedRunIds`). A different major, or a host schema newer than the
   desktop's, stops here: §5.22 (`frozen` or `newer_on_host`, `quiesced`, update).
   **New data directory (hosts-b #1).** `dataDirId` is the host database's `instance.id` (L02
   §2.2): a fresh database has a new one, while a restore or a file-level copy keeps it. When
   `dataDirId` differs from `host_sync.remote_data_dir_id`, or that column is NULL (the first
   `hello` ever, and the first after `hosts.forget` or `resetNamespace`, which clear it), or
   `hello.changeSeqHead` is below `host_sync.remote_change_seq` (the host database was rolled back to
   an older copy: its change feed is behind what the desktop already processed), every cursor and owed state the desktop
   holds names another database and is reset in one transaction before anything else is sent:
   every mirror of the host whose `mirror_of` is set (it names a session of the old database)
   becomes `detached` (`data_dir_changed`; its runs settle `ended` with nothing owed, §4.5), while
   a mirror not yet accepted (`mirror_of` NULL, e.g. the first send to a new host) keeps its
   `outbox` and `dispatching` rows, which go to the new Core at steps 7 and 11; `remote_data_dir_id` = the new id; `remote_change_seq`, `runs_cursor` and
   `deferred_acked_seq` = 0; `usage_cursor`, `automation_cursor`, `kill_switch_sent`,
   `autonomy_sent` and `reconciled_at` = NULL; `kill_switch_seen` = 0, because the new database counts
   from the start; `pending_closes`, `pending_deletes` and `pending_rewinds` = `[]`; every
   `host_vault_index` row of the host → `put_owed`, and every OAuth grant made for the host →
   `needs_reauthorize` (L16 §5.11, as for a vault problem, §5.33.3). Installs are not reset: the
   step-3 reconcile finds them `unknown` and §4.8 re-sends or settles them. The sequence then
   continues from step 2, so the kill-switch state and the policy reach the new Core first (a NULL
   `kill_switch_sent` always differs from the desktop's state). Without this, a re-installed or
   restored host Core's runs (`runSeq` from 1) would sit below the old `runs_cursor`, never get a
   header, and their spend would be rejected by L21 §5.12 rule 2.
2. **Policy, kill switch and tombstones.** `hostlink.killSwitch` when `host_sync.kill_switch_sent`
   differs from the desktop's state; for an autonomous host (`autonomy = 'on'`)
   `hostlink.autonomy.set { enabled: true }` with the current L09 policy snapshot (`policy`, L09
   §5.20) and `orphanAfterMs` — before anything that could start a run, so installed automations
   never fire again under an older rule set (an owed `enabled: false` waits for step 3);
   `hostlink.deviceRoom.set` when its `rev` was not acknowledged (§5.18.1), before the policy; owed stops:
   `runs.control(stop)` for every `tombstoned` row (all have a stop owed, §4.6) and every `accepted`
   row with `pending_control = 'stop'`.
3. **Reconcile installs (R78).** Owed `hostlink.vault.delete` (except after autonomy was turned
   off: those wait for the last item of this step), then owed `hostlink.vault.put` (every ref when
   `hello` reported `host_key_mismatch` or `orphan_deleted`; none while it reports
   `key_file_insecure`, whose puts stay owed until the user re-enables autonomy, §5.33.3), then
   `hostlink.automations.reconcile`
   with every `host_installs` row of the host (removals included, so the host applies a taken-over
   or uninstalled install first), then `hostlink.automations.putTemplate` for each `needsTemplate` id
   and one more reconcile. The answer's `observed` drives §4.8 and returns the intake state of every
   removed or tombstoned install (R82); the reconcile after the vault puts clears `lease_expired` and
   `orphan_stopped` on the host (§4.8 rule 2). `host_sync.reconciled_at` renews every lease. An order
   can come between two steps, so before each reconcile that has a new install the policy (when it is
   another one) and the credentials are said again: an install never works before its agent (R5136).
   **When autonomy was turned off** (§5.33.10), last: once the reconcile reported every install
   `removed`, `tombstoned` or `unknown` (so every intake came back), `hostlink.autonomy.set {
enabled: false }`, then the owed vault deletes. While an install is not yet reported removed, the
   `enabled: false` stays owed (the host would refuse it, `host.installs_remain`).
4. **Sync run rows.** The first execution of the run-header rule (§5.16): `hostlink.runs.after` from
   `runs_cursor` until `more` is false (§4.6 rule 5) — every run the host has, root, sub, worker or
   autonomous, gets its `host_runs` and local `runs` rows and its mirror, in any terminal state;
   `dispatching` rows the host lists become `accepted` — then `hostlink.automations.runsAfter` from
   `automation_cursor`, inserted by L18 (§5.33.9).
5. **Pull events and ledger rows.** `hostlink.sessions.watch` from `remote_change_seq`; the first
   item's `runsHead`, `lastSeq` per session and `usageHead` are this step's targets. The step is done
   when `runs_cursor` has reached that `runsHead`, every mirror that is not `detached` has reached
   that item's `lastSeq` for its session (which brings it back to `live`, §4.5) — a mirror that
   detaches during the step (a rejected page) counts as done — and `usage_cursor` has reached that
   `usageHead` (edge5#13); later watch items are processed by the same rules while the sequence
   continues, but do not extend the step. Every event and ledger row finds its run (§5.17, L21
   §5.12 rule 2). A rewind without an answer is settled now (§5.24).
6. **Replay deferred home writes.** `hostlink.deferred.flush` pages until `remaining` is 0, with the
   run-header rule before each page (§5.19). The host's answer with `remaining: 0` ends its offline
   treatment of home commands; its in-flight `home.mcp.call` and fill repeats follow (§5.19).

Follow-ups, once 1–6 are done:

7. `runs.start` re-sent for every row still `dispatching`; while the kill switch is engaged they go
   back to `outbox` (§5.25).
8. Credentials for the `accepted` rows the host reports held `credentials` (§5.10), and owed
   `hostlink.runs.budget` for runs held `budget`.
9. Approval answers still `forwarding` (§4.7), owed `hostlink.workers.result` calls (§4.9), owed
   `hostlink.messages.delete` calls.
10. Owed `hostlink.sessions.close` calls.
11. Outbox rows are dispatched (§5.25).

After step 5 completes, every `host_installs` row whose `removed_at` precedes the start of this
sequence's step 4 has met the cursor part of §2.8's deletion condition; it is deleted once the rest
of that condition holds.

While the Core link is `frozen` or the host is `newer_on_host` (§5.22), only `system.v1.*` exists:
owed stops and an engaged kill switch (stop every run) go through `system.v1.stopRuns`, nothing else
is sent, and mirrors stay `behind`. An autonomous host in that situation is `quiesced` (§5.22,
triggered by the authenticated challenge in both cases): it fires nothing until both sides match and
it has received step 3.

### 5.29 Host platforms and capability detection (R60, replaces R50 g)

| Platform                                                   | Agentless                            | Remote-core                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux x64/arm64                                            | POSIX driver                         | glibc ≥ 2.31: the `linux-<arch>` bundle; musl (Alpine): the `linux-musl-<arch>` bundle (L29 §5.6); chosen by the probe's `glibc` field                                                                                                                                 |
| macOS 13+ x64/arm64                                        | POSIX driver                         | yes                                                                                                                                                                                                                                                                    |
| Windows 10 1809+ / Server 2019+, x64/arm64, OpenSSH Server | Windows driver (§5.30)               | yes (§5.30)                                                                                                                                                                                                                                                            |
| other POSIX (FreeBSD, …)                                   | POSIX driver if its self-test passes | the `portable` bundle (L29 §5.6) on the host's own Node of the pinned major, after the user confirms the opt-in (Koda does not pin or verify that Node; terminals use `script(1)`); without such a Node, `host.unsupported_platform` names the Node version to install |

The probe's `node` field gives the host's own Node version for the `portable` choice. The Core of that
bundle searches by words only, makes no local embeddings and draws no canvas; everything else works as on
the other hosts (R5285). The same is missing in part elsewhere: no local embeddings on musl and on macOS
x64, and no vectors on Windows arm64 (L29 §5.6).

**The `portable` bundle on a host (R5386, R5387).** A POSIX host takes it when `uname` names a system or a
processor that no other bundle is for. The shells that people install on Windows (Cygwin, MSYS) are none
of them. The self-test of the driver comes first: a host whose `sh` cannot run its first script has no
driver, and so nothing is installed. No program of Koda in C runs there: `sh` supervises, a sandboxed
command has no way out, and there is no `koda-desk` and no managed runtime.

- **What it needs.** A Node of the pinned major that knows `serialize` of `node:sqlite`, and `script`. The
  probe asks both where the login shell of the user looks for programs, and `capabilities.portable`
  says what it found. The installer asks again before it downloads anything, with the same question to
  the Node as the start of the bundle: without the Node it is `host.unsupported_platform` with
  `{ node: '24' }`, without `script` it is `host.install_failed` with the reason `no_script`. A Node that
  went away later is exit code 69 of the start, and `host.install_failed` with the reason `node`.
- **Who decides.** A person at the desktop, who read the risk (`hosts:core.portable.risk`). Their
  `hosts.installCore` carries the version of that text as `portableAckVersion`. Without it, or with
  another version, it is `host.portable_ack_required`. The yes is in no column: the installation that it
  led to is the record, so an update asks no more. Forgetting the host and a new namespace take it back.
  A host where the Koda of this namespace does not run on the Node of the host, although the
  desktop knows a version of it, is asked about again: somebody set the machine up anew.
- **What the card says.** That Koda has no build for this system and asks first, what is missing there
  for good (search by meaning, embeddings, canvas), and which of the two programs is missing now.

**Detection** (the `platform` step of `hosts.test`, repeated at every connect as one round trip):

1. The server identification string is read during the handshake. `OpenSSH_for_Windows` selects the
   Windows driver directly, so no POSIX command is ever sent to a Windows host.
2. Otherwise the POSIX driver sends `/bin/sh -s` with a script printing `koda-ok posix <uname -s>`.
   Success selects the POSIX driver.
3. If that fails (no `/bin/sh`: cmd.exe or PowerShell answer), the Windows bootstrap of §5.30 is
   tried and, on `koda-ok windows`, selects the Windows driver.
4. Neither answers → `host.unsupported_platform` with the server banner and the shell's first line
   of output as params, so the user sees what the host is.

The result is stored in `hosts.platform` and `capabilities`, emits `host.platform_detected`, and
selects the `Workspace` driver, the probe, metrics, the durable-command mechanism, terminal
persistence and the remote-core bundle. A host whose detected platform changes (reinstalled) is
re-probed and its mirrors are checked by the `dataDirId` rule (§4.5). The desktop side is
Windows-aware independently (ssh2, the Windows agent pipe and Pageant, §5.2).

### 5.30 Windows hosts (R60, R75)

Win32-OpenSSH is the server (Windows' optional feature or the GitHub release). The suites
`*.ssh-win.ts` of the CI job `ssh-windows` run against it. A difference they find changes this
section, never silently the code.

**Fixed exec string and bootstrap.** The exec request is always

```
powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <B>
```

where `<B>` is a constant compiled into Koda (base64 of UTF-16LE): it reads one line from stdin,
decodes it as base64 UTF-8, checks its length prefix and SHA-256 suffix, and runs it in a new
scope. The string contains only `[A-Za-z0-9+/=-]` and spaces, so it means the same under the three
possible `DefaultShell`s (cmd.exe, Windows PowerShell, pwsh) — no argument reaches any shell parser,
the property the POSIX driver gets from `/bin/sh -s`. The script it runs sets `$ErrorActionPreference
= 'Stop'`, the environment (L01 §5.11 allow-list, host `env`, secrets resolved per command — only on
stdin and in the child's environment), the working directory, and calls the tier's supervisor.

**Two tiers, one contract (R75, core4#17).** L08 §5.7 owns the `Workspace` member semantics and its
contract suite; this section owns the two Windows implementations, chosen per host by the probe
(§5.8) and stored as `capabilities.windows.driver`:

| Tier | `windows.driver` | Chosen when                                                                                                                                               | Uploads executables |
| ---- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 1    | `winsup`         | `koda-winsup.exe` uploads, verifies and passes `koda-winsup selftest` (Job Object, `CreateProcessW` suspended, ConPTY where present)                      | yes (`bin/`, §2.6)  |
| 2    | `powershell`     | the helper cannot run (AppLocker/WDAC/SRP refuses an unsigned or uploaded exe, the selftest fails, or the user chose "Don't upload helpers to this host") | no                  |

Tier 2 is pure PowerShell (Windows PowerShell 5.1 or pwsh 7) and uploads no executable. Where it
cannot meet a member's guarantee the difference is a **host capability** (`capabilities.windows`,
`WindowsCaps`), shown on the host card ("Limited Windows mode: …" with each difference) and read by
the consumers named below — never hidden, never silently weaker. The `Workspace` contract suite
(L28) runs against both tiers; a member whose guarantee a tier does not meet is tested against the
stated capability instead.

**Modules.** The first command of a module makes PowerShell look through every module folder of the
computer, which can take longer than a script may. The bootstrap therefore sets `PSModulePath` to
`$PSHOME\Modules` alone, which also keeps modules of the user's profile out, and each script imports
what it uses at its start (R4778). A command of an agent does not get that variable. The first
answers of a Windows host (detection, `hosts.test`, probe, measurements, ports) may take 30 s.

**Language mode.** The bootstrap reads its line with .NET types that Constrained Language mode
(AppLocker/WDAC) refuses, and it comes before either tier. So a host in that mode, or one with a
blocked `powershell.exe`, fails detection with `host.windows_policy` and the policy name (R4771); the
host row says the administrator can allow `powershell.exe` in full language mode for that user. This
is the host administrator's policy, which they can lift.

**Tier 1: supervisor `koda-winsup.exe`.** A small native helper built in CI from `helpers/winsup/` (C, no
runtime dependency, like the git credential helper, L29 §5.2), uploaded over SFTP to
`~/.koda/bin/<sha256>/` and verified against the SHA-256 in the desktop's build manifest before
every first use per connect. It takes its request as JSON on stdin (never in argv) and provides:

| Subcommand                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run`                      | durable command: creates a Job Object `Global\koda-<job>` (no kill-on-close), starts the child suspended with `CreateProcessW`, assigns it, resumes; stdin from `<id>.in`, stdout/stderr to `<id>.out`/`.err` (8 MiB caps); writes `<id>.pid` = `<pid> <created>` (the creation time of `GetProcessTimes` in microseconds since 1970, the pid-reuse guard; R4658); writes `<id>.status.tmp` then renames on exit. A name that is taken is refused                                                                                                                 |
| `run --stream`             | streaming mode: same, with a kill-on-close Job Object and the channel's pipes; prints `<pid> <created>` on stderr first                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `follow`                   | copies `<id>.out` and `<id>.err` to the channel from the given offsets until `<id>.status` is there                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `kill`                     | `GenerateConsoleCtrlEvent(CTRL_BREAK)` to the job's console group, then `TerminateJobObject` after 5 s; checks the recorded creation time first, and that the recorded process is in the job of that name                                                                                                                                                                                                                                                                                                                                                         |
| `detach run`, `detach pty` | starts itself outside the SSH session's job so it survives disconnect: WMI `Win32_Process.Create` first, then `CREATE_BREAKAWAY_FROM_JOB` when the session job allows breakaway, as that of Win32-OpenSSH does; the answer says which worked (`via`, kept as `windows.detach`). The request and the variables cross once over a one-shot pipe of this user with a random name, which only the new process may read (R4658)                                                                                                                                        |
| `detach pty`, `attach`     | durable terminal: a detached supervisor holds a ConPTY and a 1 MiB scrollback ring and listens on `\\.\pipe\koda-<ns>-<terminalId>` (DACL: the SSH user and SYSTEM; the client checks the owner); `attach` bridges the exec channel to that pipe, replaying the ring first — the tmux equivalent (L20 `lost` → `reattaching` → `running`). Keys arrive as §5.6 data frames and a new size as `S<cols>,<rows>` with five digits each. The newest connection gets the terminal (R4659)                                                                              |
| `fs`                       | one request on each line and one answer for each, so one channel serves many path checks (R4657); the desktop ends the channel when an answer takes longer than 30 s, or 10 min for `list`, `move` and `copy` (R5560): `realpath` (`GetFinalPathNameByHandleW`: resolves junctions, symlinks, 8.3 names), `lstat` with the reparse tag, `rename` (`MoveFileExW` replace + write-through), `move` and `copy` (never replace; `move` copies and then removes across two volumes; links stay links), `symlink`, `secure-dir` (DACL = user + SYSTEM, inheritance off) |
| `watch`                    | `ReadDirectoryChangesW` on each root, streamed as JSON lines (`mode: 'native'`); it says when it listens, when changes were lost and when a root is gone, and ends with its input                                                                                                                                                                                                                                                                                                                                                                                 |
| `ports`                    | listening TCP ports with owning pid (`GetExtendedTcpTable`), and the parent of each process                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `proc`                     | `{ pid, created }` of a live process, for the `core.port` check (§5.14)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `selftest`                 | the probe's tier-1 check: a program starts in a job and its code comes back; `pty` says whether ConPTY is there                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

`run --stream` also implements the §5.6 frame stream with the 15 s heartbeat rule (R73).

**Argument passing.** Windows passes one command line, parsed by each program. The supervisor
builds it from argv with the `CommandLineToArgvW` quoting rules. A target that is a batch file
(`.bat`, `.cmd`) is run as `cmd.exe /e:on /v:off /d /s /c "<file> <arguments>"` with every argument in
quotes. A quote in an argument is doubled, which leaves `cmd.exe` between quotes and which the program
behind the batch file reads as one. A `%` is written as `%%cd:~,%`, so no name of a variable begins
there. A line break (CR or LF) is the one
thing that cannot reach a batch file, because the line ends in it: such a start is refused before the
program runs, and nothing is changed in silence. So no argument byte
is parsed as cmd syntax, on this line or where the batch file puts in `%1` or `%*` (the BatBadBut class
of injection, CVE-2024-24576). Variables with delayed expansion are not used: `/v:on` counts in the
batch file too, and an argument like `!x!` was empty there (R5351). The request names the variables of the child: `keep` lists those that it
takes from the connection and `env` holds the others, so nothing else reaches it. What the batch file does with an
argument beyond that (`call`, `%~1`, its own delayed expansion) is its own.

**`Workspace` members on the Windows driver** (semantics: L08 §5.7; the contract suite runs against
both tiers, §10):

| Member                                   | Tier 1 (`winsup`)                                                                                                                                                                                                                                                                                             | Tier 2 (`powershell`)                                                                                                                                                                                                                                           | Capability when tier 2 differs                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `realpath`, `lstat`                      | `koda-winsup fs` (path checks of L09 §5.9 use it; comparisons are case-insensitive after normalisation; `:` stream suffixes and reserved device names are refused as paths)                                                                                                                                   | a script walking each component with `Get-Item -Force` (`LinkType`, `Target`), same normalisation and refusals; slower, same result, also for a short 8.3 name                                                                                                  | —                                                                   |
| `readFile`, `listDir`, `mkdir`           | SFTP for the bytes and for `mkdir` (`/C:/…` paths mapped to `C:\…`); a folder is read by the supervisor, because the file transfer shows a junction as a folder (R4772)                                                                                                                                       | same                                                                                                                                                                                                                                                            | —                                                                   |
| `writeFileAtomic`                        | SFTP write to `<path>.koda-tmp-<ulid>`, then `koda-winsup fs rename` (`MoveFileExW` replace + write-through)                                                                                                                                                                                                  | SFTP write, then `[IO.File]::Replace` (or `Move-Item` for a new file): atomic, without the write-through flush                                                                                                                                                  | `atomicWrite: 'replace'` (a power loss may lose the last write)     |
| `moveToTrash`, `move`, `copy`, `symlink` | `koda-winsup fs`; `symlink` needs Developer Mode or the privilege, else the tool error says how to enable it                                                                                                                                                                                                  | the same questions to a script: .NET moves and copies, and links by `mklink` with both names in variables, because `New-Item` reads `[` in a name as a pattern; same Developer Mode rule                                                                        | —                                                                   |
| `search`                                 | the host's `rg.exe` when it is there, else the walk and the reader of the desktop over the link (R4772)                                                                                                                                                                                                       | same                                                                                                                                                                                                                                                            | —                                                                   |
| `exec`, `spawn` (pipes)                  | bootstrap + `koda-winsup run` (Job Object); abort → `koda-winsup kill`                                                                                                                                                                                                                                        | bootstrap + a PowerShell wrapper started outside of the connection's job (below) (§4.2 files, `StartTime` as the pid-reuse guard; script and environment through the bootstrap's one-shot pipe, below); abort → the tree, found and ended by the script (R5576) | `treeKill: 'taskkill'` (a grandchild that left the tree survives)   |
| `spawn { streaming: true }`              | `koda-winsup run --stream` (kill-on-close job, §5.6 frames)                                                                                                                                                                                                                                                   | a PowerShell supervisor applying the §5.6 frames and heartbeat, ending the tree itself (R5576)                                                                                                                                                                  | `treeKill: 'taskkill'`                                              |
| `spawn` with PTY options                 | the §5.6 PTY variant: exec channel with `pty-req` (ConPTY in sshd) and the fixed exec string, the bootstrap line read without an echo, then `koda-winsup run --stream` owns the console; no frames, the `run\<prc_id>.hb` stamp rule. `koda-winsup pty` / `attach` are there and no tab uses them yet (R4773) | the same PTY variant with the PowerShell supervisor (stamp rule, R5576); terminals end with the link                                                                                                                                                            | `durableTerminals: false` on both tiers for now (L20 `lost`, R4773) |
| `watch`                                  | `koda-winsup watch` (`mode: 'native'`)                                                                                                                                                                                                                                                                        | the §5.5 stat walk (`mode: 'polling'`)                                                                                                                                                                                                                          | `watch: 'polling'` (already a port value)                           |
| `listListeningPorts`                     | `koda-winsup ports`                                                                                                                                                                                                                                                                                           | `GetExtendedTcpTable` and `CreateToolhelp32Snapshot` (R5578)                                                                                                                                                                                                    | —                                                                   |
| `forward`                                | `direct-tcpip`, as on POSIX                                                                                                                                                                                                                                                                                   | same                                                                                                                                                                                                                                                            | —                                                                   |
| credential side channel                  | as tier 2 (R4774)                                                                                                                                                                                                                                                                                             | an inline `credential.helper` run by Git for Windows' own `sh`, answering only for the account's forge host from a variable in the git child's environment (L20 §5.6)                                                                                           | `gitCredential: 'env'` on both tiers                                |
| CLI mediation helper (§5.31)             | `koda-hook.exe`, uploaded and checked like `koda-winsup.exe` at its first use per connect (R5080)                                                                                                                                                                                                             | none (no upload): L05 selects a mediation path without the helper for that runtime on that host, or the matrix cell is N                                                                                                                                        | `cliHelper: false` (L05 §5.9 reads it)                              |

`WindowsCaps` (the `capabilities.windows` of a win32 host, L08 §5.7) is exactly: `{ driver:
'winsup' | 'powershell', detach: 'wmi' | 'breakaway' | 'scheduled-task' | 'none', treeKill: 'job' |
'taskkill', atomicWrite: 'write-through' | 'replace', durableTerminals: boolean, gitCredential:
'helper' | 'env', cliHelper: boolean, crashDumpGuard: boolean }`. Tier 1 reports `treeKill: 'job'`
and `atomicWrite: 'write-through'`; everything else is the value in the last column above, on both
tiers (R4773, R4774). `detach` is probed: a command that does nothing is left behind, and the answer
says which way worked. `crashDumpGuard` is always false for now (R5076).

**A user without rights.** A login over SSH counts as one over the network, and Windows lets only an
administrator reach WMI from there. Any other user waits 5 to 10 seconds and hears "Access denied",
from `Get-CimInstance` and from every command of PowerShell that asks WMI itself: those for tasks,
for ports and for the drives. `taskkill` is refused too. So no script of Koda depends on them
(R5576, R5578). A process tree is found with `NtQueryInformationProcess`, a child being one that
started after its parent. A stop looks at the start time of the command again after the time that
the command had to end. When it is not the recorded one any more, the number can be another
program's, so nothing ends, no `.killed` file is written, and the answer is `killed: false` (R5441).
The other facts come from the functions of Windows named above, called
through a type that is built in memory, and tasks go through the object of the scheduler
(`Schedule.Service`). WMI stays as the last of the three ways out of a connection, for a user who may.

**The input of a script.** The console stream of .NET Framework waits for a signal that new input on
the pipe of Win32-OpenSSH does not give, so it takes only what was there at its first look. The
bootstrap reads through a file stream over the same handle, and hands that on as the input of the
script (R5575).

**The code of a program.** The supervisor says it in its last line, as `follow` does, and a terminal
has it in `run\<prc_id>.status`. The code of the request counts only where neither is there (R5579).

**The time of a folder.** NTFS writes a new change time of a folder into the entry of its parent
later. A listing therefore asks each folder itself for its time, in both tiers, or a tree that is
measured right after a command would seem to change while it is read (R5297).

**What a command changed (L09 §5.15).** A program of the same user can set back every time that NTFS
keeps of a file, so times prove nothing. Before a command of an agent the host notes the SHA-256 of
each file in the write roots in `run\<prc_id>.was`, and after it every file with another digest or
name is a changed one. A link is not followed. More than 200,000 files or 4 GiB, a file that nobody
may read, or a missing note is `guardrail.scope_race`: the Core never hears that nothing changed
(R4775).

**Tier 2: how a command leaves the connection.** The tier tries three ways, and the answer says which
one worked. First `CREATE_BREAKAWAY_FROM_JOB`: the job of Win32-OpenSSH allows it, so it works for
every user, and it leaves nothing behind in the Task Scheduler. PowerShell has no word for that flag,
so the script calls `CreateProcessW` through a type it builds in memory. Then a one-shot scheduled
task, which needs the right to log on as a batch job, and then WMI, which a normal user may be
refused over the network. A way that fails says so at once and the next one is tried. All three
together have 22 s, less than the time of a question to the host. The command line of the new process
holds only the name of the pipe. A connection asks once: after a first `none`, its later commands run
with the connection right away (R5295, R5296).

The task is `koda-<ns>-<prc_id>` in the folder `\Koda` of the scheduler, or beside that folder where
the user may not write in it. The script deletes the task as soon as its process answers. A connection
that is lost in that moment leaves the task, so the first script of the next connection deletes every
task of this namespace that starts with `koda-<ns>-`, and so does the script that takes the start with
the host away, which runs when Koda leaves a host. Such a task has no trigger, so it never runs again,
and it holds nothing but the name of a pipe (R5443).

**Tier 2: how a detached command gets its script and environment (hosts-b #12).** A scheduled task
inherits neither the bootstrap's stdin nor its environment, and its definition (stored by the Task
Scheduler) and arguments are readable, so neither may carry a secret. The existing carrier is kept:
the script and environment still arrive on the exec channel's stdin, read by the bootstrap. No
existing channel reaches a process outside of the connection, so the bootstrap serves them **once** over a one-shot named pipe
`\\.\pipe\koda-<ns>-<prc_id>` (DACL: the SSH user only, created before the process is started);
its command line carries only the name of the pipe; the wrapper connects, reads the script and environment
once, and the bootstrap closes the pipe and exits its wait. No secret is in the task definition,
an argv or a file.

**Durable commands and states.** §4.2 applies unchanged: `.pid`/`.status` files are written by the
tier's supervisor, which `detach` keeps alive on both tiers across
disconnects; on reconnect a live child with the same creation time is a running command, a missing
one without `.status` is `lost`. With `windows.detach = 'none'` (WMI, breakaway and scheduled tasks
all refused by host policy) commands still run but are not durable; the host row says "Commands on
this host stop when the connection drops" with the policy named, and §4.2's `detached` state
behaves like the streaming mode.
The script that removes the files of a command says when none is left. Without that word, because it
ended early or something held a file, Koda asks once more; what still stays goes with the next
connection.

**Remote-core on Windows.** Bundle `koda-core-<v>-win32-<arch>.zip` (L29 §5.6), unpacked with
.NET to `~/.koda/core/<v>.tmp-<ulid>\` then renamed. Started with `koda-winsup detach`
(tier 1) or `detach` of the script (tier 2) running `node.exe` with the core entry. Koda sets nothing
against a crash dump of that process: the exclusion of Windows Error Reporting goes by the name of
the program and would change every other `node.exe` of the user, so `crashDumpGuard` is false and the
host card says so (R5076). Link: Node has no socket with a path on Windows, so the Core listens on
`127.0.0.1:<ephemeral>` whatever it is asked and writes `<port> <pid> <creationTime>` to
`run\core.port` (DACL user-only). The desktop uses `direct-tcpip` after checking that process
(R5070, R5071). A loopback TCP port is reachable by other local users, so the §5.14 mutual challenge
is the control: a client without `K` gets nothing, a listener on a reused port fails the host proof
and receives no
frame, and the host Core accepts at most one link per namespace. The sandbox row is L09 §5.10's
Windows row.

**Files and ACLs.** `koda-winsup fs secure-dir` (tier 2: `icacls /inheritance:r` with grants for
the user and SYSTEM) sets every directory of §2.6 to the SSH user and
SYSTEM with inheritance off; members of Administrators can still take ownership, which §7 states like
root on POSIX.

**Koda on a Windows host.** §5.13 holds here with these differences:

- The bundle is a `.zip`. The host fetches it with .NET itself: every hop has to be HTTPS, and no
  more bytes are taken than the manifest names. It is unpacked entry by entry; a name with `..`, a
  root, a drive, a backslash, a stream, a device name or an ending that Windows drops refuses the
  whole bundle. Temporary names are short (`tmp-<namespace, 10>-<ulid, 10>`), since a path may have
  260 characters (R5072).
- `data`, `run` and `link.key` get a DACL with the user and SYSTEM alone, set when they are made. The
  Core has no mode to check there, so it only refuses a key that is a link or has another size
  (R5073).
- The Core listens on `127.0.0.1` and never on a socket, because Node has no sockets with a path on
  Windows; the desktop asks for the port at once (R5070).
- The Core is started by the supervisor of the tier, outside the session's job. Where nothing outlives
  the connection (`detach: 'none'`) the install fails with the reason `not_detachable`. The supervisor
  writes `run\serve.pid` with the creation time, and `core.port` counts only when it names the
  process of that file and this one still lives (R5071).
- To stop it the desktop writes `run\core.stop`. The Core looks for it twice a second, drains and
  ends. After 20 s the process is ended from outside (R5074).
- The tidying of `run` at a connect takes only what commands left (`prc_…`) after seven days (R5075).

### 5.31 Agent CLIs on hosts (R59, replaces R34)

A CLI runtime (L05) runs on a host with **the host's own login** of that CLI; Koda never moves a CLI
login between machines and never handles vendor subscription tokens (ADR 0003, R68). L05 owns the
adapters, the mediation paths and the enforcement matrix; this section owns where the process runs
and how the bridge is reached.

**Detection and sign-in.** The host's CLIs are detected by L05's detection run on the host over SSH, in
both modes (R5098), and stored as `runtime_installs` rows with `host_id` (L05 §5.14.4). The host Core
looks again for itself before it starts one. One procedure owns each action: L05's
`runtimes.list { hostId }` reports version, path, sign-in state, mediation path and `runnable`;
`runtimes.addLogin { runtime, hostId, isolated }` and `runtimes.signIn` (L05 §5.14.6) open a host
terminal (L20 `terminals.spawnForSignIn` with `hostId`, kind `signin`, through the host's
`Workspace` PTY) running the CLI's own login in the host user's config dir or an isolated one under
`~/.koda/n/<ns>/cli/<crd_id>/`. Logins that redirect a browser to a callback on the host's
`localhost` are reached through a local forward per L05 §5.14.6 step 3: while the sign-in terminal
is open, this module's port detection (§5.9, `listListeningPorts` of that terminal's process
group, every second) opens a local forward on the same port number, owner `sign-in`, closed with
the terminal. Koda reads nothing from the terminal and re-runs the auth probe when it exits.

**Remote-core hosts.** The host Core runs the CLI exactly as the desktop does: its own loopback
`koda` bridge, its own `koda-hook` (shipped in the core bundle), its own L09 decisions from the
bundle's rules, the L05 enforcement matrix unchanged. The bundle's `logins` (L05 §5.14.3) say which
login of the host each model of a CLI uses and what the person accepted for it; they carry no CLI
token, and no Core opens a file of the login. The Core of the desktop looks for the CLIs and signs in
over SSH in both modes, so there is one place for both. Durable across link loss like any host run.

**Agentless hosts.** The desktop Core drives the CLI process on the host (R73):

1. **Supervisor.** The CLI is spawned with `SshWorkspace.spawn({ streaming: true })`, i.e. under the
   §5.6 supervisor (POSIX: `koda-hook supervise` or the tier-2 `sh` supervisor; Windows:
   `koda-winsup run --stream` or the tier-2 PowerShell supervisor, §5.30), argv per L05's adapter, environment per L05 §5.8 resolved on the
   desktop and sent only in the stdin script. The supervisor kills the CLI's whole process group on
   stdin EOF or within 15 s without a heartbeat, so the CLI never outlives the link and never runs
   unbudgeted or past the kill switch: L05 §5.14.5's `budgets` and `kill` rows read "process killed
   by its supervisor within 15 s of link loss" (core4#5).
2. **Files.** The stdin script creates `~/.koda/n/<ns>/run/rts/<prc_id>/` under `umask 077` and
   writes into it, before starting the CLI, the bridge token file, the MCP config, settings and the
   appended system prompt the adapter needs (§2.6; never over SFTP, so no file exists with a wider
   mode even briefly, core4#7). The directory is removed by the supervisor on exit. On a Windows host
   the directory is made with a DACL of the user and SYSTEM alone, which every file in it inherits, so
   the files come over SFTP. The desktop removes the directory when the CLI has ended, and the next
   connect removes what a lost link left (R5080).
3. **Bridge, preferred: Unix socket.** The desktop requests a stream-local remote forward
   (`streamlocal-forward@openssh.com`) of `d/<last 10 of prc_id>/s` directly to the bridge for that
   CLI process. A socket path has at most 104 bytes, so the socket is not in `rts/<prc_id>/`
   (R4841); where even the short path is too long, the port of item 4 is used as after a refusal
   (R4842). sshd creates the socket inside the 0700 directory, so no other host user can connect
   to it or bind it after a link loss. The CLI's MCP config is a stdio entry `koda-hook mcp --socket
<path>` and its hooks call `koda-hook --socket <path>` (L05 selects the mediation path); the
   bridge's per-process token (L05 §5.6) is still checked on every request.
4. **Bridge, fallback: loopback TCP under the §5.14 challenge (edge5#10).** Where the probe shows
   sshd refuses stream-local forwarding but allows TCP remote forwarding (`forwards.streamLocal =
false`, `forwards.remoteTcp = true`; the probe of each host tries both), the desktop requests
   `tcpip-forward` of `127.0.0.1:0`. Each connection `koda-hook` opens to that port first runs the
   §5.14 mutual challenge, unchanged, with `K` = `bridgeKey` (the per-process key in the 0600 token
   file), label `"koda-bridge-v1"` and context the `prc_id`; `koda-hook` is the client and the
   desktop's bridge the server, so `koda-hook` sends **no request body** until the bridge has proved
   the key, and a listener another user bound to the freed port learns only a nonce. After it, every
   request and every response on the connection carries
   `X-Koda-Auth: HMAC-SHA256(bridgeKey, dir ‖ nonceC ‖ nonceS ‖ n ‖ method ‖ path ‖ SHA-256(body))`
   (`dir` = `req` or `res`, `n` a per-connection counter), which is L05 §5.14.2 item 2's request and
   response MAC; `koda-hook` verifies the response MAC and fails closed (an answer that does not
   verify is a deny). No bearer token crosses the port. The desktop also checks that the forward it
   requested is the one the connection arrived on (the allocated port matches and the channel is
   that forward's). Deliver only the live reservation's streams, without opening a desktop listener (ADR 0179).
   A Windows host always takes this way: Win32-OpenSSH forwards no socket, so none is asked for.
5. **Malformed or unauthenticated calls never stop a session** (R73, core4#6). The bridge closes a
   connection that fails the challenge, sends a bad MAC or a malformed body (`401` where a status
   can be sent); unauthenticated connections are capped at 60 concurrent per forward with a 1 s read
   deadline per challenge message, and the oldest gives way to a new one, so that nobody on the
   host keeps the CLI out by staying silent (R4846); rejected connections are rate-limited per peer (forward and
   connection), and L05's `runtime.bridge_rejected` audit row is written at most once a minute per
   session. The session continues. It is ended only for a connection whose `proofC` verifies under
   another live process's key of the namespace (a real cross-session attempt; the bridge checks a
   failed `proofC` against those keys before rejecting).
6. **Helper.** `koda-hook` for the host's platform comes from `~/.koda/bin/<sha256>/` (§2.6:
   uploaded to a temporary name with mode 0700, verified against the build manifest at the first use
   per connect, shared by namespaces, removed by `hosts.forget` and `storage.wipe` when no other
   namespace remains). A tier-1 Windows host takes `koda-hook.exe`. On a tier-2 Windows host no helper exists (`cliHelper: false`, §5.30) and
   L05 chooses the path for that case.
7. **Sandbox.** The CLI's own sandbox works on the host as on the desktop (O cells of L05 §5.9). A
   Koda sandbox around the CLI applies when §5.7 found the mechanism **and** L05 §5.9.1 marks the
   pair as proven; otherwise the L05 matrix cell is N, as on the desktop.
8. **Link loss.** The supervisor ends the CLI within 15 s (item 1); the run is `interrupted` and L06
   recovery resumes it after reconnect with the CLI's own session resume (`--resume <uuid>` or the
   adapter's equivalent, L05). Until then no tool call can be decided: the socket is gone with the
   forward, and on the TCP fallback any listener fails the challenge before receiving a body.
9. **Forwarding refused.** If the host's sshd refuses both remote forwards (`AllowTcpForwarding no`
   or `local`, and `AllowStreamLocalForwarding no`), the CLI cannot reach the bridge and L05
   §5.14.2 item 6 applies: `claude-cli` gets the mediation-`none` rules of L05 §5.7 rule 2 (`plan`,
   and `full-access` behind its acknowledgement); `codex` and ACP runtimes keep `ask` and
   `auto-edit`, because their approvals travel on the exec channel itself; every runtime runs
   without Koda tools and relayed MCP tools. The session notice is L05's
   `runtime.bridge_forward_refused`; the host card keeps `host.forwarding_denied` with the sshd
   setting to change. Switching the host to remote-core removes the need for forwarding.

**Acknowledgements are per target (R72).** `full-access` for a CLI on a host follows R63 and L05
§5.7: offered behind the acknowledgement for that runtime **on that host** (an acknowledgement given
for the desktop or another host does not count), naming every guarantee Koda does not enforce there
— the L05 matrix column for that runtime, mediation path and host capabilities (forwarding,
sandbox, `cliHelper`) — with the "not enforced by Koda" marker. The unsandboxed acknowledgement of
L09 §5.10 is per host (`unsandboxed_targets`, keyed by `hst_` id); `hosts.forget` deletes both
kinds for the host (§5.23).

### 5.32 Delegation and channels from host runs (R61)

A host run's `delegate` and `channel_*` tools (L19) call `home.workers.start`. The desktop applies
L19 §5.3 for the host run's agent (membership, channel consent, `delegate` targets, the R57 model
rule, worker mode = the lower of the caller's and the target's) and L09's chain-depth and taint
rules. The worker starts **tainted with source `{ kind: 'host', ref: <hst_id> }` (L09 §5.15)** plus the caller's reported taint
(R56, R79, edge4#12): the host's claim that its caller is clean is never the decision. Then, by `input.on` (L08: default `host`
for a host caller):

- **`on: 'host'` (default).** The desktop builds a worker bundle (§5.15) for the target agent with
  `run.worker` = the caller, its root, the `callId` and the depths, all from the desktop's own rows
  (R4980), and `budget` inheriting the caller root's caps (the host's L09
  counts the worker tree against the root's run cap; the period cap is the smaller of the root's
  and the worker agent's remaining agent-day budget), inserts a `host_runs` row (`kind = 'worker'`,
  `root_run_id` = the caller's root, `grants_run_id` = itself with `home_grants` from the target
  agent's bundle, `caller_call_id`), dispatches it with `hostlink.runs.start`
  (§4.6 unchanged: idempotent on the worker run id, tombstones, credentials after acceptance) and
  answers `{ workerRunId, where: 'host', hostSessionId }`. The host Core runs the worker and hands
  its result to the caller per L19 locally. Its session is mirrored (§4.5).
- **`on: 'desktop'`** (while linked; while the link is down it is deferred, below). The desktop
  starts the worker locally per L19 and answers `{ workerRunId, where: 'desktop' }` at
  once; `host_delegations` tracks it (§4.9). When the worker ends, its result goes to the host with
  `hostlink.workers.result`, owed across disconnects. The host caller waits for it like for a host
  worker (L19 wait semantics).
- **Channel tools** that post into the desktop conversation run on the desktop and return their L19
  result directly.

Stops propagate both ways: stopping the caller's tree on the desktop sends `runs.control(stop)` for
host workers and `runs.stop` for desktop workers; a caller that ends on the host makes the desktop
stop its desktop workers (§4.9). A repeated `home.workers.start` with the same `callId` returns the
first answer and starts nothing. A person who stops a worker on the desktop cancels it on the host.

The desktop takes a worker that a host started by itself only as a worker of the caller's own agent,
or of an agent that the install of its root brought along (R5128), below a run that the host has, at
most 64 for one caller and 8 levels deep (R4991). Root, depth and the ids of its conversation come
from the desktop's rows, also in the worker card that the host writes. The `host_runs` row of an
agent of the install has its own `grants_run_id`, with what the install gave that agent; its mode is
the lower one of caller and agent. In the other direction the host checks `run.worker` against its own runs: the caller has to
be there, in that tree and with that agent, else `run.not_found`.

**While the link is down** (R62, R70 (4); L19 §5.4 owns the table): the host Core decides on the
host a `delegate` whose target came with the install of the caller's root (the automation's delegate
targets, §5.33.2; the install of another automation says nothing about this run, R5128) or an
anonymous worker of the caller's own agent, with the rules the install carried (L19 §5.4 mode, taint
and model rules; L09 on the host), and runs it there. The target has a bundle of its own made from
its template and the policy, and its credentials come from the vault as those of the root do. Its
`workers` row, `host_runs` row (kind `worker`) and mirror are created on the desktop by the run
sync with the host's ids (§4.6 rule 5, §5.27). Any other
`delegate`, every `on: 'desktop'` call and every `channel_*` call is a deferred home call (§5.19):
the tool returns `{ status: 'deferred', callId }`, and at reconnect step 6 the desktop decides it
with the caller's recorded provenance (§5.19); the result reaches the caller if its run still
waits (`delegate { wait: true }` holds the run with reason `home`, L06 §4.2, until the replay or
L09's unattended expiry). When the caller has ended, L19 §5.4 decides: a **detached** worker within
24 h of `recorded_at` (charged to the caller root's remaining run cap; result as a worker card plus
an inbox notice; `host_delegations.detached = 1`, exempt from §4.9's caller-terminal stop), else an
inbox item "Run it now?" with the instruction, started only by the user (work4#16).

### 5.33 "Run on its own": autonomous hosts (R62)

Opt-in per remote-core host. Without it the desktop stays the only scheduler and nothing below
exists on the host.

**5.33.1 Opt-in and risk statement.** `hosts.setAutonomy({ enabled: true, ackVersion })` from
`local-desktop` only, after the dialog shows `hosts.autonomy.risk` (versioned; a new version asks
again, `host.autonomy_ack_required`). It states plainly: the credentials of the automations you
install there are stored on that computer, encrypted with a key file that only your user account
on it can read, so anyone who controls that account (or an administrator/root) can use them; those
automations run while this computer is off, and you see their runs when it reconnects; the kill
switch reaches that computer only while connected; each installed automation stops firing on its
own when its lease runs out without this computer (default 30 days, or "until I change it"); and
the host deletes the stored credentials on its own after the orphan time you choose (default 30
days) without this computer. Choosing "never" for the orphan time shows the second statement
`hosts.autonomy.orphan_risk` ("if you lose this computer, the credentials stay on <host> until
someone deletes them there"), acknowledged separately (`orphanAckVersion`). The user may then mark
automations as running on the host (L18 §5.13).

**5.33.2 What an autonomous run can do alone.** An installed automation's run is a host run started
by the host from the installed template: same model chain, tools, MCP servers on the host, CLI
runtimes with the host login, sub-agents, workers on the host (from bundles the desktop built at
install time for the agents the automation may delegate to; such a `delegate` is decided on the
host, §5.32), budgets from the envelope. Home services work while the desktop is linked. While it is
away, reads use pinned memory, the installed memory snapshot, the knowledge copy and the bundle's
skills, and a read only the desktop can answer fails with `host.home_unreachable`; the writes of
§5.19 — `home.memory.write` (pin requests included), `home.skills.write`, `home.tasks.call`,
`home.routines.call`, and `home.workers.start` for targets not installed there — are deferred:
recorded with their `callId`, answered `{ status: 'deferred' }`, and replayed by `callId` at
reconnect step 6 (§5.28), where the desktop decides them (L18 §5.13.5). Approvals wait on the
host and expire per L09 (automation runs are unattended, R47, under L09's unattended cap).

**5.33.3 Host vault.** The cryptography, the key-file checks, key rotation and its crash safety
are L03 §5.1.1's; this section owns the protocol. On enable, the host Core creates the key file
`~/.koda/n/<ns>/vault.key` as L03 §5.1.1 specifies and answers `vaultKey: 'created'`. The desktop
pushes, with `hostlink.vault.put`, exactly the credential refs the installed templates name
(provider keys of their model chains, integration tokens L16 §5.11 allows for autonomous hosts, the
API credential of an account that a trigger reads with it (L16 §5.13, R5132), MCP
env secrets of their host servers, `secret://` env, webhook signing secrets), each with `scope` =
the automation ids that may use it, and records each in `host_vault_index`. The host stores each
value per L03 §5.1.1 (AES-256-GCM, random nonce, AAD `koda-host-vault-v1|<ns>|<ref>|<kind>|<key_id>`). A run
of an installed automation receives a credential only if its automation id is in the entry's scope.

- **Vault problems reported in `hello`.** `key_file_insecure` (a failing key-file check: another
  account may have copied the key): the vault stays locked and installed runs are held
  `credentials` until the user re-enables autonomy (L03 §5.1.1). The host refuses
  `hostlink.vault.put` with `vault.key_file_insecure` while locked; the desktop sends no put, marks
  every `host_vault_index` row of the host `put_owed`, shows the host-row warning, and the reconnect
  sequence continues (runs dispatched from the desktop, which never read the host vault, start
  normally). Re-enabling autonomy (the host-row warning's "Re-enable", a `local-desktop`
  `hosts.setAutonomy`, sent as `hostlink.autonomy.set { enabled: true, rotateKey: true }`; the same
  call of step 2 has no `rotateKey` and never replaces a key that failed its check, R5000) makes the
  host discard the locked vault and create a fresh key; once
  `hostlink.autonomy.set` has answered `vaultKey: 'created'` the owed puts go out under it.
  `host_key_mismatch` (L03 §5.1.1: entries that authenticate under neither `vault.key` nor
  `vault.key.next`, e.g. after a crash or a restored database) and `orphan_deleted` (§5.33.8):
  installed runs are held `credentials` and the desktop repairs it at reconnect step 3 without user
  action. In every case the desktop re-pushes (at once, or after the re-enable) every
  `host_vault_index` row it holds a value for (provider keys, copied tokens, MCP and `secret://`
  env, webhook secrets: it never deleted them), and moves every OAuth grant made for the host to
  `needs_reauthorize` (L16 §5.11), because a host grant's refresh token may have rotated since the
  desktop last saw it: the user runs `authorizeHost` again; it is never re-pushed from a stale copy
  (edge4#11).
- **OAuth grants made for the host (R79, edge4#11).** `integrations.authorizeHost` (L16 §5.11) runs
  a connect flow on the desktop, records the grant in L16's `integration_host_grants` (with the
  initial refresh token kept in the desktop vault as `revoke_secret_ref`, used only for the owed
  first push and for revocation), and pushes the refresh token with `hostlink.vault.put { kind:
'integration', oauth: { grantId, … } }` (R5002). Until that put is acknowledged it is owed
  (`host_vault_index.state = 'put_owed'`), so a link drop between the token exchange and the ack
  loses nothing. From then on the host refreshes it itself (`host_oauth_grants`), so the desktop's
  and the host's refresh tokens never rotate each other out. Revocation (disconnect, uninstall of the
  last automation using it, `hosts.abandon`, "Delete all data") is the desktop's, at the vendor,
  per L16 §5.11.
- **Removal.** Disabling autonomy deletes the vault rows and the key file; removing an install
  deletes the entries only it used (`hostlink.vault.delete`, owed while unreachable).

**M5 integration boundary (R1030).** The desktop asks the authenticated link for
the current installation scope before each put. A synchronous transaction records
the delete obligation in the host index when revocation starts, independent of the
vendor call. Acknowledgements are accepted for the same host and grant generation
only. Repeating an already applied put after a lost reply must acknowledge the
original grant id without replacing a token rotated by the receiver. M10 supplies
the actual encrypted link, host index and host vault.

**5.33.4 Installation, updates and conflicts (R78, R82).** The desktop's `host_installs` rows are
the desired state; `hostlink.automations.reconcile` sends all of them in one call at reconnect step 3,
whenever one changes while linked, at once when the length of the lease changes (R5165), and at least
once a day while linked (so leases renew, §4.8 rule 2):

- `InstallDesiredV1 = { installId, automationId, generation, desired: 'installed' | 'paused' |
'removed', reason?, rev, templateSha256, resumeAfter, leaseUntil | null }`.
- `InstallObservedV1 = { installId, generationApplied, state: 'active' | 'paused' | 'removed' |
'tombstoned' | 'unknown', rev?, pausedReason?: 'failures' | 'lease_expired' | 'orphan_stopped' |
<the desired reason>, lastScheduledAt?, nextRunAt?, consecutiveFailures?, leaseUntil?, intake?:
AutomationIntakeV1 }`. The host reports `unknown` exactly when, after applying the desired state,
  it holds neither the install nor a tombstone for that id (the install never arrived, or the data
  dir was replaced); for a desired `installed` or `paused` it then also lists the id in
  `needsTemplate`, and for a desired `removed` it writes a tombstone so the id is never revived.
  `pausedReason` `failures` is the host's auto-pause (adopted, §4.8 rule 1); `lease_expired` and
  `orphan_stopped` are observed stops, never adopted (§4.8 rule 2). `intake` is returned for every
  install that is `removed` or `tombstoned` in this answer, until the desktop stops listing it
  (edge4#8). L18 owns `AutomationIntakeV1` (§5.13.3): this install's poll cursor and ETag, its
  `handled` list (shared dedup keys in `key` form; field changes of sources whose keys are
  receiver-scoped in `value` form `{ itemId, field, toValue, at }`; webhook deliveries the host
  accepted or filtered within the scheme's retention in `delivery` form `{ deliveryId, outcome, at
}`) and `firedThrough`. At the hand-back the `key` and `value` entries are stored in
  `automation_handled_keys` only — never merged into the desktop's `event_keys`, which other triggers and
  task links on the same resource share (automations #1) — and inserts the `delivery` entries into
  the desktop's `webhook_deliveries` before its token for that automation is served again
  (automations #3); when a `value` entry matches is L18 §5.13.3's rule. A receiver-scoped key (one
  built from a receiver's own `change_seq`) is never in it (work5#1).
- The host applies, in one transaction per install, removals first, then pauses, then installs and
  updates; a generation not above `link_installs.generation` changes nothing; a removal writes the
  `install_tombstones` row (with the intake state and `lastScheduledAt`) and stops the install
  before the reconcile answers; an install whose template the host lacks at that `rev` is listed in
  `needsTemplate` and applied after `hostlink.automations.putTemplate`. An active install that the
  desktop does not list is removed with a tombstone (R5122).
- **Template.** `putTemplate` carries the automation (L18's definition as `AutomationSpecV1`), its
  revision, a template run bundle without `run`/`session` (agent snapshot, skills, pinned memory,
  the memory snapshot of L11 §5.10, the knowledge copy of L13 §5.10 when `copyKnowledge` is on,
  tools, guardrails, budgets, prices, `credentialRefs`), the templates of its delegate targets
  (§5.33.2), and the blobs its prompt references plus its last payload blob (L14 §5.6 "Host runs"),
  pushed first with `hostlink.blobs.have`/`put` and counted in the install's size. The host stores
  it in its own L18 tables and fires it with L18's engine. The host never edits a definition.
  The desktop makes the content again at each link and after every change that may be in it, and
  its digest (`template_sha256`) says whether the host has to hear of it. So the content is a
  function of what it carries: no random name, no time of its own, a fixed order (R5138).
- **Event intake (R82, work4#15).** A vendor hook is never re-pointed. An install gets **its own**
  intake on the host: its own subscription (L18 `event_subscriptions` with receiver `host:<hst_id>`,
  its own token and secret, the secret in the host vault; a manual hook shows a second URL to add)
  and its own poll cursor, seeded at install from a copy of the desktop's cursor and, as `handled`
  `key` entries the host stores in `automation_handled_keys` (never in its `event_keys`), the
  desktop's shared `event_keys` of the last 30 days (L18 §5.13.2 intake seed).
  The desktop's triggers and task links on the same resource keep their own. The install seed
  carries the desktop's `webhook_deliveries` rows of that automation the same way. On removal or
  take-over the host's intake comes back in `observed.intake`, and L18 stores its `handled` entries
  for that automation (above) before the desktop fires it again, so an event the host handled is not
  fired again for it, a later change is not mistaken for it, and every other trigger and task link
  on the resource still receives every event (L18 §5.13.3, work5#1, automations #1).
- **Occurrence keys.** Every run the host fires carries its install id, generation and L18's
  `occurrence_key`; L18 uses them at sync-back to detect a run both sides fired after a "Take over
  now" (§4.8 ³).
- **Conflicts** are §4.8: one side fires at a time, the hand-over is fenced by `resume_after` and the
  host's `lastScheduledAt`, a removal the host has not confirmed keeps the desktop from firing —
  unless the user chooses "Take over now" (`hosts.takeOverAutomation`), whose dialog states that
  both may fire until the host reconnects. Desktop edits bump `rev` and the generation (the row shows
  "mac-mini runs an older version" while `generation_acked < generation`).

**5.33.5 Boot service (optional, separate checkbox).** Installed by the desktop over SSH as the SSH
user, never as root. The dialog shows every file and every command before anything is written
(`boot` of `hosts.autonomyStatus`), and the host gets exactly these texts (R5154):

| OS      | Service                                                                                                                                              | Starts at                                                                                                                                                                                                  |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux   | the script `~/.koda/n/<ns>/boot` and the systemd user unit `koda-core-<ns>.service`, which runs it (`Restart=on-failure`), `systemctl --user enable` | boot when lingering is on (`loginctl show-user -p Linger`), which Koda turns on for the user when it is off; if that is refused, user login, and the card shows the one command that an administrator runs |
| macOS   | the same script and the launch agent `~/Library/LaunchAgents/dev.koda.core.<ns>.plist` (`RunAtLoad`, `KeepAlive` on failure)                         | user login (GUI session); a boot without a login needs a launch daemon, which the card offers as an administrator command                                                                                  |
| Windows | the script `boot.ps1` in the folder of the namespace and the scheduled task `\Koda\core-<ns>`, which runs it                                         | user logon; at startup needs an S4U principal, which the card offers as an administrator command                                                                                                           |

- **It starts nothing now.** The Core that runs keeps its data folder, so the service begins with
  the next start of the host (R5153). The script starts the version that `core-version` names, so an
  update writes nothing here, and it ends at once while a Core of the namespace runs or when Koda is
  gone. It sets the search path that the login shell of the user has (R5103).
- **What is not ours stays.** Each file has a line that names Koda. A file without it, a link, and a
  file of another user are never changed or deleted (`not_ours`, R5158).
- **Order.** The desktop writes down that it is about to put the service there, then puts it there,
  then keeps what the host said. A cut at any point leaves a removal that is owed, never a service
  that nobody remembers. It is put right again once per start of the desktop.
- **The end.** Turning the service or "Run on its own" off removes the unit, the task and the
  script, and lingering when Koda turned it on and no other desktop has a service there (R5157).
  What an administrator did with `adminCommand` is not Koda's to undo. From the moment at which that
  command was shown (and for a Mac whose service starts at boot, which only an administrator can do),
  `HostOwedView.adminUndo` and the answer of `hosts.forget` carry the line that takes it back, quoted
  the same way: `loginctl disable-linger`, `launchctl bootout` with the removal of the daemon, or
  `Unregister-ScheduledTask`. Koda does not know whether the command was used, and the screen says
  "may". The line is gone with the record of the service, so the screen shows it while "Run on its
  own" is on, and once more after the removal (R5434).
  While that is still owed, the host counts as one that may run by itself. The cleanup of §5.23
  removes it before it stops the Core, so that nothing starts the Core again behind the stop.

The result is `boot_service`: `installed`, or `failed` with the step (R5155). A failure undoes
nothing else: without a boot service the host Core still runs autonomously until the host restarts.
A `failed` one is tried again when a person saves the settings again.

**5.33.6 Webhook listener.** For installed automations with a webhook trigger the host Core runs
L18's listener (§4.3, §5.5 there) bound to `127.0.0.1:<setting automations.webhookPort>` on the
host; the user points their own tunnel or reverse proxy at it and sets `autonomy_webhook_base`,
which L18 uses to show the URL. The signing secret is a host vault entry scoped to that automation.

**5.33.7 Budgets.** The desktop cannot check live spend while it is off, so autonomy runs inside a
**budget envelope**: per agent an agent-day amount and per workspace a month amount. The user chooses
one share for all of them at opt-in, 1 to 100 % of each budget that applies (default 20 %, R5001).
The desktop works out the amounts in micro USD from its budgets, sends them with
`hostlink.autonomy.set`, and sends them again when a budget or the share changes. An agent without a
day budget has no entry; without a month budget the month amount is 0, which means that no month
limit applies.

What a host hears for the day and the month that run (R5436) is the smaller of its share and of what
is left: the limit, minus everything spent here in this period, minus what the other hosts may still
spend. What this host has spent by itself in the period is added, as the host counts it too. The
amount is never below 1, because 0 is "no limit". The message says when that day and that month began
(`envelope.since`, times of the desktop, which the host moves by the difference of the clocks as it
does with a lease) and what every later one gives (`envelope.next`, the whole share). The host counts
from that moment, and goes over to `next` when the desktop's next day or month begins, also when its
own time zone is another one. When one of the two clocks was set within a period, the host counts its
spend from the earliest start that this period had there. Without the two fields the amounts hold in every period of the host.

The desktop keeps the amounts that it sent in `autonomy_sent`. In its own L09 checks it counts them,
minus what the host reported, as committed spend (the §5.17 rule applied to the envelope), so desktop
and host together never exceed a budget. Both are counted by the basis of the budget. A lower limit
or share here gives nothing back until the host has heard of it. While an answer is missing, the
higher one of the old and the new amounts counts. A limit that is lowered under what a host already
has can still be passed by that host: it did not hear of it.

The shares of all hosts together are at most 100 % (R5437). A host counts while it runs on its own,
and after that until it has heard that it is over; one that was given up does not. To turn it on or
to raise its share above the rest is `rpc.invalid_input` on `envelopePct` with `max`, and
`hosts.autonomyStatus` has the rest as `shareLeftPct`, which the dialog shows. A sum above 100 %
from before this rule stays: nothing is taken from a host, and only a raise is refused.

Exhausting the envelope holds the host's runs `budget`; the user raises it from the desktop.
On the host only the runs that it starts by itself count against the share: the desktop gave every
other run its own amounts. A host that has no share stored may spend nothing. `exhausted` is no
message of its own: the share is used up while the last sync shows a run of the host that is held
with `budget`, because the host holds a run for no other reason (R5151). A bigger share releases
these runs at once.

**5.33.8 Lease and orphan timer (R78, edge4#10 c).** Two host-enforced clocks, both chosen at opt-in
and changeable later from the desktop:

- **Install lease** (`autonomy_max_offline_days`, default 30, 1–365, or NULL = "until I change it").
  Each reconcile sets every install's `leaseUntil` (§4.8 rule 2). When it passes without a newer
  reconcile, the host stops firing that install and pauses its runs (reason `offline_limit`),
  reported as `pausedReason: 'lease_expired'`, an observed stop (§4.8 rule 2); the next reconcile
  renews it and the gap is never replayed (L18 §5.13.5). Runs it paused stay `paused`: they are
  listed in `hello`'s `offlinePausedRunIds`, and the user resumes or stops them on the desktop; the
  renewing reconcile and L18's missed-run policy never restart them (hosts-b #11).
- **Orphan timer** (`autonomy_orphan_days`, default 30, 1–3650, or NULL = never after the separate
  statement of §5.33.1). Sent as `orphanAfterMs` in `hostlink.autonomy.set`. When the host has seen
  no desktop link (`lastDesktopAt`) for that long it deletes every `host_vault` row and
  `host_oauth_grants` row, overwrites and unlinks `vault.key`/`vault.key.next` (L03 §5.1.1), stops
  every install (`pausedReason: 'orphan_stopped'`, an observed stop, §4.8 rule 2) and keeps running
  nothing that needs a credential; it reports `vault: 'orphan_deleted'` at the next `hello`, the
  desktop emits `host.vault_orphan_deleted` and re-pushes the vault at step 3, and the reconcile
  after those puts lets the installs fire again (OAuth grants need `authorizeHost` again, §5.33.3). This holds even
  with the lease NULL, so a host the user lost track of does not keep credentials forever.

**The clock of the host (R5438).** Both times are measured against the highest time that the host has
seen since the desktop was here (`seen` in `autonomy_state`, written at every look and at least every
hour). A clock that is set back gives no time back, and while the
Core runs the time that really passes is added to it. At the next link of the desktop that time counts
again from then. A clock can also be wrong for a moment, and what the orphan timer deletes does not
come back. So a step of more than 25 hours between two looks, which is also what a host sees that was
off for days, ends nothing for good before it has stood for 10 minutes: until then nothing is
deleted, no run is paused and the time is not kept. An install whose lease is over by that clock
fires nothing in these minutes, and gets its next time at the next hourly look. A wrong clock that stays for 10 minutes is taken as right, and then
both can end early; the host cannot tell this from days that it was off.

**5.33.9 Sync back.** At reconnect step 4 and, while linked, by the run-header rule (§5.16): runs of
installed automations are pulled with `hostlink.automations.runsAfter` and inserted by L18 with
`origin = 'host'` under its unique keys;
their sessions are mirrored (§4.5: the desktop creates the mirror because its `host_installs` row
names the automation; the namespace check of §5.27 applies, and a host-generated id must be unused
locally); `host_runs` rows of kind `autonomous` are created by the run-header feed (§4.6 rule 5) in
`accepted` or `ended`, with `model_ids` and `home_grants` from the installed template at that `rev`,
before their events and ledger rows are pulled (they count against the envelope and the desktop's
budgets) and before their deferred home writes are replayed; approvals still pending are proxied
(§5.18). The host's own intake (§5.33.4) keeps its cursors in the host's
`event_polls`; the desktop's intake on the same resource is separate and keeps running for the
desktop's other triggers and task links.
The runs come with the same copy as every other event of the host, so its row in the status bar is
`host-log:<hst_id>` and there is no second one (R5170). Each sync reports the envelope state from the
host's `autonomy_state`: an exhausted envelope sets the L22 host state `paused-envelope` (L22 §5.8)
until the user raises it.

**5.33.10 Turning it off.** `hosts.setAutonomy({ enabled: false })`: Koda revokes the OAuth grants
of the host at the vendor at once, because a host that is away keeps them until it links (R5010).
Every install gets
`desired = removed` (`autonomy_off`, §4.8), then, at the next link, in the order of §5.28 step 3:
the reconcile (which returns each install's intake), and only once every install is reported
removed `hostlink.autonomy.set({ enabled: false })` (the host refuses it while it holds an install,
`host.installs_remain`), then `hostlink.vault.delete` of every ref, revocation of OAuth grants made for the host (L16 §5.11), removal of the key file and of the
boot service. While the host is unreachable these are owed, listed in `HostOwedView`, and the host
row says "mac-mini may still run 3 automations until it reconnects or their lease ends on <date>".

### 5.34 Managed runtimes and MCP servers on hosts (R66, R70 (2))

npm and PyPI MCP servers with `host_id` (L15 §5.15) need Node and `uv` on the host. Order of use:

1. A system `node` ≥ 20 (with its npm) and `uv` ≥ 0.4 on the host's `PATH`, found by the probe.
2. Otherwise the **managed runtime**: `hosts.installRuntime({ kind })` after the consent dialog
   (what is downloaded, from where, its size and where it goes: `offeredRuntimes` of `hosts.get`),
   the same pinned versions and checksums as the desktop's managed runtime (L15 §5.17, L29 §5.10),
   for the host's OS, architecture, C library and version of macOS. The placement is the one of the
   Core (§5.13): the host downloads it with `curl` from the vendor or the mirror, or the desktop
   downloads and uploads it over SFTP when the host cannot; SHA-256 is verified on the host before
   unpacking to `~/.koda/runtime/<kind>-<version>/` (atomic rename). Koda calls the npm of that Node
   by its path, so every link of the archive is removed, and what remains must be plain files, one
   folder and a program that prints the pinned version (R5090). Consent is recorded in
   `hosts.managed_runtimes` once the runtime is there; `host.runtime_installed` is emitted. On a
   Windows host the archive is the zip of its processor, `node.exe` and `uv.exe` are at the top of
   the folder, and PowerShell unpacks it with the checks of the Core (§5.30, R5546).
3. The Node of the core bundle is not used: it has no npm, and without npm no such server can be
   installed (R5104).

**A host with a Core (R5104).** The desktop still reviews a server over SSH, and its folder is the one
below. The Core of the host installs its own copy under its data folder from the lock that the bundle
of a run carries. It looks for a runtime of its user first (`PATH`, R5103), then for the managed one:
the names in the `runtimes` file of its namespace whose folder has a plain `.complete` and a plain
program. It never downloads one. When a run needs an npm or PyPI server of that host, the desktop
first brings the pinned version, with the consent and the rule for its major version from below; when
that fails the run starts, and only the tool of that server says `mcp.runtime_missing`.

Review install, lock verification and reinstall follow L15 §5.1 exactly, run on the host through
its `Workspace` into `~/.koda/n/<ns>/mcp/pkgs/<kind>/<name>@<version>/`; the lock produced on the
host is the one in `config_hash`. The metadata of a package and its pins come over the desktop's
connection; only the package itself is fetched by the host.

Updates of a managed runtime follow the desktop's pinned version. A new Koda version may pin a new
one; it is installed on next need when the consent covers its major version, and another major asks
again. An attempt that nobody asked for and that failed is repeated on the next connection only
(R5091). On each connection with a use of them, a desktop writes the runtimes that it uses into
`n/<ns>/runtimes`, and a version that no namespace names is removed once it is a day old (R5092).
`hosts.forget` removes runtimes no other namespace uses.

## 6. Failure and recovery

| Failure                                                                                                                                         | Code                                                                                  | User sees                                                                                                                             | Recovery                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DNS/TCP failure                                                                                                                                 | `host.unreachable`                                                                    | dot offline, "Can't reach mac-mini"                                                                                                   | backoff                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Host key unknown                                                                                                                                | `host.untrusted_key`                                                                  | trust dialog                                                                                                                          | user confirms                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Host key changed                                                                                                                                | `host.key_mismatch`                                                                   | blocking dialog + inbox item: old/new fingerprints                                                                                    | user re-trusts or archives; no retry meanwhile                                                                                                                                                                                                                                                                                                                                                                                                           |
| Auth rejected                                                                                                                                   | `host.auth_failed`                                                                    | "Sign-in to mac-mini failed"                                                                                                          | `failed`; no automatic retry, also after restart; edit host or Connect                                                                                                                                                                                                                                                                                                                                                                                   |
| Passphrase/password missing from vault, or the vault cannot give it                                                                             | `host.secret_missing`                                                                 | host dialog asks for it (Secure Form)                                                                                                 | `needs_user`; also left when the vault opens (R5765)                                                                                                                                                                                                                                                                                                                                                                                                     |
| Interactive auth during background connect                                                                                                      | `host.auth_interactive_required`                                                      | inbox item "Connect mac-mini"                                                                                                         | `needs_user`; user connects                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Another machine at the address, or one without its Koda                                                                                         | `host.place_changed`                                                                  | host card asks: go back to the old address, or give the old one up (§5.23.1)                                                          |
| ProxyCommand new or changed                                                                                                                     | `host.proxy_command_unconfirmed`                                                      | confirmation dialog with the exact command                                                                                            | `needs_user`                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Remote disk full                                                                                                                                | `host.disk_full` (ENOSPC from SFTP/exec)                                              | tool error to the model; host row warning                                                                                             | —                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Link lost mid-run (agentless)                                                                                                                   | —                                                                                     | run `held:offline`                                                                                                                    | §4.2 then resume; a killed `execute` call returns `terminated` (R52); `send`/`spend`/`publish`/`delete` calls ask after the original was killed                                                                                                                                                                                                                                                                                                          |
| Host rebooted (agentless)                                                                                                                       | —                                                                                     | interrupted commands `lost`. POSIX terminals without tmux `exited`                                                                    | L08 §4.1 settles each call (R52)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Host Core install fails                                                                                                                         | `host.install_failed` + step                                                          | job log                                                                                                                               | retry; agentless offered                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Host Core not running                                                                                                                           | `host.core_down`                                                                      | —                                                                                                                                     | the desktop starts it on connect; 3 failed starts in 10 min → Core link `core_down`, banner                                                                                                                                                                                                                                                                                                                                                              |
| Link lost (remote-core)                                                                                                                         | —                                                                                     | runs keep going; mirrors `behind`, banner "reconnecting"                                                                              | pull on reconnect; meanwhile home reads use what the host holds or fail `host.home_unreachable`, home writes are deferred (§5.19)                                                                                                                                                                                                                                                                                                                        |
| Host rebooted (remote-core)                                                                                                                     | —                                                                                     | runs `interrupted` on the host                                                                                                        | on reconnect the desktop starts the host Core; its L06 recovery holds runs `credentials`; the desktop resends credentials only for `accepted` rows without `pending_control` (§5.10); unknown outcomes (R52) are proxied approvals                                                                                                                                                                                                                       |
| Desktop gone for days                                                                                                                           | —                                                                                     | on return: the mirrors catch up; runs paused "paused: this computer was away"                                                         | host runs pause after `hosts.maxOfflineHours` (§5.26) unless a cap, limit or credential expiry stopped them first; approvals expire per L09 (held `approval-expired`); the host Core exits after `hosts.coreIdleExitHours` with no running run; credentials zeroed                                                                                                                                                                                       |
| Stop while the link is down                                                                                                                     | —                                                                                     | run `cancelled` (before acceptance) or "Stopping…"                                                                                    | tombstone or owed stop sent first on reconnect (§4.6, §5.28); no credential is sent for the run                                                                                                                                                                                                                                                                                                                                                          |
| Kill switch while the link is down                                                                                                              | —                                                                                     | "Will stop work on mac-mini when it reconnects"                                                                                       | `hostlink.killSwitch` first on reconnect; offline limit pauses runs meanwhile (§5.26)                                                                                                                                                                                                                                                                                                                                                                    |
| Host Core older than a forwarded command                                                                                                        | `host.unsupported_operation`                                                          | the action is disabled with "Update Koda on mac-mini to use this"                                                                     | update the host Core (§5.22, §5.24)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Mirrored page names a local row                                                                                                                 | `host.mirror_invalid`                                                                 | mirror `detached` ("mac-mini sent data Koda could not accept")                                                                        | nothing applied; re-seed (§5.27)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Host detected as neither POSIX nor Windows                                                                                                      | `host.unsupported_platform`                                                           | test fails at `platform` with the banner and first output line                                                                        | — (§5.29); a POSIX system without a Node.js binary gets this for remote-core only and stays usable agentless                                                                                                                                                                                                                                                                                                                                             |
| Windows PowerShell restricted by policy                                                                                                         | `host.windows_policy`                                                                 | test fails at `platform` naming the policy                                                                                            | the host's administrator allows `powershell.exe` or Koda's helper (§5.30)                                                                                                                                                                                                                                                                                                                                                                                |
| Windows host refuses detaching                                                                                                                  | —                                                                                     | "Commands on this host stop when the connection drops"                                                                                | works non-durably; durable once WMI or breakaway is allowed (§5.30)                                                                                                                                                                                                                                                                                                                                                                                      |
| CLI not signed in on the host                                                                                                                   | `provider.cli_signed_out` (L05)                                                       | agent picker shows "Sign in on mac-mini"                                                                                              | `runtimes.signIn` (L05 §5.14.6; §5.31 here)                                                                                                                                                                                                                                                                                                                                                                                                              |
| Host sshd refuses remote forwarding                                                                                                             | `host.forwarding_denied` (host card), `runtime.bridge_forward_refused` (session, L05) | `claude-cli` limited to the mediation-`none` modes; `codex` and ACP keep `ask` and `auto-edit`; no Koda tools; the sshd setting named | enable `AllowTcpForwarding` or use remote-core (§5.31)                                                                                                                                                                                                                                                                                                                                                                                                   |
| Worker on the desktop asked while offline                                                                                                       | —                                                                                     | the tool reports the delegation as deferred                                                                                           | decided at reconnect step 6; installed targets run on the host meanwhile (§5.32)                                                                                                                                                                                                                                                                                                                                                                         |
| Automation install cannot reach the host                                                                                                        | —                                                                                     | automation row "Waiting to install on mac-mini"; inbox after 24 h                                                                     | occurrences held, not lost, while waiting; "Run on this computer instead" = take-over: nothing owed when the install never left, else the uninstall is owed (§4.8 ¹); after a take-over with `install_sent_at` set the held occurrences are not caught up on the desktop (§4.8 ³, R88)                                                                                                                                                                   |
| Uninstall owed to an unreachable host                                                                                                           | —                                                                                     | "mac-mini may still run this automation until it reconnects or its lease ends on <date>"                                              | the removal is applied first in the reconcile of step 3 and returns the intake; "Take over now" with the stated risk; duplicates marked at sync-back (§4.8)                                                                                                                                                                                                                                                                                              |
| Boot service cannot be installed                                                                                                                | `host.boot_service_failed`                                                            | step and OS named, with the administrator command                                                                                     | autonomy still works until the host restarts (§5.33.5)                                                                                                                                                                                                                                                                                                                                                                                                   |
| Host vault key file insecure, missing, or entries fail authentication (`vault.host_key_mismatch`, L03), or deleted by the orphan timer          | —                                                                                     | installed automations hold `credentials` or report `orphan_stopped` on the host; host row warning                                     | mismatch or orphan deletion: at reconnect step 3 the desktop re-pushes every ref it holds a value for, and the reconcile after the puts lets installs fire again; insecure key file: no put is sent (the host refuses them), the rows stay `put_owed` and the sequence continues, until the user re-enables autonomy (a fresh key), then the puts go out; in every case OAuth grants made for the host become `needs_reauthorize` (§5.33.3, §4.8 rule 2) |
| Budget envelope exhausted on the host                                                                                                           | —                                                                                     | autonomous runs held `budget`                                                                                                         | raise the envelope on the desktop (§5.33.7)                                                                                                                                                                                                                                                                                                                                                                                                              |
| Managed runtime download fails on the host                                                                                                      | `host.install_failed` + step                                                          | job log                                                                                                                               | the desktop uploads it over SFTP; checksum mismatch never retried (§5.34)                                                                                                                                                                                                                                                                                                                                                                                |
| Version incompatible                                                                                                                            | `host.core_incompatible`                                                              | banner on the host; stop runs only; mirrors `behind`                                                                                  | update when idle; the pull resumes from `last_seq` (§4.5)                                                                                                                                                                                                                                                                                                                                                                                                |
| Desktop older than the host Core (rollback)                                                                                                     | `host.core_newer`                                                                     | "Update Koda on this computer to use mac-mini"                                                                                        | update the desktop                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Second desktop on the same namespace (the live link answers the host's ping; a dead link of the same desktop is replaced instead, §5.14 step 3) | `host.link_busy`                                                                      | banner with "Use a new namespace"                                                                                                     | `resetNamespace` (§5.22); a `busy` caused by a race clears itself at the next backoff attempt (§4.4)                                                                                                                                                                                                                                                                                                                                                     |
| Host data directory lost or replaced                                                                                                            | `host.mirror_invalid`                                                                 | mirrors `detached`, read-only                                                                                                         | the new-data-directory rule resets `host_sync` and re-sends the kill switch, policy, vault and installs (§5.28 step 1); `hosts.reattachMirror` re-seeds                                                                                                                                                                                                                                                                                                  |
| Invalid mirrored event                                                                                                                          | `host.mirror_invalid`                                                                 | mirror `detached`                                                                                                                     | re-seed; nothing from the bad page applied                                                                                                                                                                                                                                                                                                                                                                                                               |
| Credential expired while offline                                                                                                                | `host.credential_expired`                                                             | tool error in the run                                                                                                                 | desktop refreshes on reconnect; retryable                                                                                                                                                                                                                                                                                                                                                                                                                |
| Home call while link down                                                                                                                       | `host.home_unreachable` (reads, and `home.mcp.call` first made while down)            | tool error in the run for a read the host cannot answer; writes report "deferred"                                                     | reads retryable, run continues; writes replayed by `callId` at reconnect step 6 (§5.19); at 500 pending the run is held `home` (`deferred_full`)                                                                                                                                                                                                                                                                                                         |
| Link drops while a home call is in flight                                                                                                       | —                                                                                     | the tool call stays open (`home.mcp.call`, fill) or reports "deferred" (writes)                                                       | repeated with the same `callId` after step 6, or replayed from the backlog; the desktop answers from `host_home_calls` or the parked approval, so it executes once (§5.19)                                                                                                                                                                                                                                                                               |
| Cleanup on an unreachable host                                                                                                                  | —                                                                                     | "Could not clean mac-mini" with the path                                                                                              | `cleanup_pending`, retried at next connect; connection secrets kept until then or "Abandon <host>" (§5.23)                                                                                                                                                                                                                                                                                                                                               |
| Deferred write fails on replay                                                                                                                  | the owner's code (`host.deferred_needs_user` event)                                   | needs-you item on the conversation with the payload                                                                                   | "Apply now" (attended decision) or "Discard" (`hosts.resolveDeferred`); never dropped (§5.19)                                                                                                                                                                                                                                                                                                                                                            |
| A listener fails the link challenge                                                                                                             | `host.link_auth_failed`                                                               | host row "Could not verify Koda on mac-mini"                                                                                          | nothing sent; backoff; on Windows the `core.port` pid check makes the desktop start its own Core (§5.14)                                                                                                                                                                                                                                                                                                                                                 |
| Desktop on a new contract major or rolled back below the host's schema, autonomous host                                                         | —                                                                                     | "mac-mini is waiting for an update"                                                                                                   | the host is `quiesced` (fires nothing, webhooks 503), triggered only by an authenticated challenge; updated when its runs end or by "Stop runs and update now", or, after a rollback, when this computer is updated (§5.22)                                                                                                                                                                                                                              |
| Host deleted its vault after the orphan time                                                                                                    | `host.vault_orphan_deleted`                                                           | host row: "mac-mini deleted its stored credentials after 30 days without this computer"                                               | re-pushed at step 3; OAuth grants need `authorizeHost` (§5.33.8)                                                                                                                                                                                                                                                                                                                                                                                         |
| Stream supervisor misses heartbeats                                                                                                             | —                                                                                     | CLI or MCP server ends. POSIX terminal `exited` without tmux                                                                          | link loss handling (§5.6, §5.31 item 8)                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Windows host refuses the helper                                                                                                                 | —                                                                                     | host card "Limited Windows mode" with each difference                                                                                 | tier 2 (§5.30); the administrator can allow the signed helper                                                                                                                                                                                                                                                                                                                                                                                            |
| No SSH channel free for 30 s (§5.1)                                                                                                             | `host.busy` (retryable)                                                               | tool error or session notice                                                                                                          | the call may be retried; long-lived channels move to further connections; control work has reserved channels                                                                                                                                                                                                                                                                                                                                             |
| Host accepted a bundle other than the one recorded                                                                                              | `host.bundle_mismatch`                                                                | run `failed`                                                                                                                          | the run is stopped on the host (§4.6 rule 1); send again                                                                                                                                                                                                                                                                                                                                                                                                 |
| Mirror detached while its runs work on the host                                                                                                 | `host.mirror_invalid`                                                                 | runs `cancelled`; "Disconnected from mac-mini's copy · Continue"                                                                      | the runs are stopped through the tombstone path; continue in a re-seeded mirror (§4.5)                                                                                                                                                                                                                                                                                                                                                                   |
| Archived, forgotten or abandoned host will never answer                                                                                         | —                                                                                     | automation back on this computer                                                                                                      | owed cleanup syncs first (§5.23); abandon or wipe settles the installs (§4.8 rule 5)                                                                                                                                                                                                                                                                                                                                                                     |

## 7. Security

| Threat                                                                            | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Man in the middle on first connect                                                | fingerprint confirmation (or the user's own known_hosts); block on change; jump hosts verified on their own rows                                                                                                                                                                                                                                                                                                                                                                                                |
| Arbitrary local command execution through `~/.ssh/config`                         | built-in transport: `LocalCommand`/`Match exec` never run; `ProxyCommand` only after confirming the exact expanded command, re-confirmed on change; system transport: only after the per-host opt-in stating that the user's own `ssh` runs their config as written                                                                                                                                                                                                                                             |
| Remote shell injection through tool arguments                                     | fixed exec string `/bin/sh -s`; argv `q`-escaped inside the script; no SSH `env` requests; login shell never parses arguments; on the system transport `RemoteCommand=none`, `RequestTTY=no` and a `SendEnv`/`SetEnv`/`RemoteCommand` refusal from `ssh -G` (§5.2)                                                                                                                                                                                                                                              |
| Secrets in process lists                                                          | secrets only in the stdin script and the child's environment, never argv or files                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Credential theft on a shared host                                                 | agentless keeps credentials local; remote-core holds only the run's granted credentials, in memory, zeroed after (unless "Run on its own", below); files 0700/0600 or user-only DACLs; agent forwarding off                                                                                                                                                                                                                                                                                                     |
| A compromised host asks for more credentials                                      | no credential is sent because the host asks; the desktop sends only what the bundle granted; the one request it can make, a vault fill, is decided by a desktop approval showing the origin the desktop checked, and delivers one field (a TOTP code, never the seed) (§5.20)                                                                                                                                                                                                                                   |
| A compromised host abuses home services                                           | each `home.*` call is bound to a host run the desktop recorded and to the `home_grants` of the calling run's own bundle (`grants_run_id`, never another agent's); others get `rpc.forbidden` and an audit event; every allowed call is decided by the desktop's own L09 with the caller treated as tainted (source `host:<id>`) whatever the host reports (§5.19, R79)                                                                                                                                          |
| A compromised host injects content into the desktop                               | mirrored events are schema-validated, carry `origin: host:<id>` and are untrusted to every consumer; the desktop never executes anything the host sends; event triggers on them run as `owner`, tainted from the start (§5.16, L18 §5.9, §5.13)                                                                                                                                                                                                                                                                 |
| A compromised host overwrites local rows                                          | namespace check: every mirrored entity id is new or already this host's; a violation rejects the page and detaches (§5.27)                                                                                                                                                                                                                                                                                                                                                                                      |
| A compromised host forges approvals or usage                                      | approval copies only for runs of this host's mirrors, `answerableBy` recomputed on the desktop; "Always allow" applies to that run only and never creates a desktop rule (§5.18); mirrored usage rows carry `host_id`, are idempotent by `id` and accepted only for this host's runs; committed spend covers the gap (§5.17)                                                                                                                                                                                    |
| A paired device tunnels through a host                                            | forwards from devices reach only detected loopback ports; anything else needs desktop approval (§5.9)                                                                                                                                                                                                                                                                                                                                                                                                           |
| Host runs keep going after the kill switch                                        | kill switch sent at once while linked and first on reconnect; runs pause after `hosts.maxOfflineHours` without the desktop (§5.26)                                                                                                                                                                                                                                                                                                                                                                              |
| A cancelled run is revived after reconnect                                        | tombstones on both sides; credentials never sent to a tombstoned run (§4.6, §5.25)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Socket hijack by other users on the host                                          | socket 0600 in a 0700 directory; mutual challenge proving `K` in both directions before any other frame; the token is never sent (§5.14)                                                                                                                                                                                                                                                                                                                                                                        |
| Guardrail bypass by running remotely                                              | the same L09 policy runs on the host Core (rules shipped in the bundle) or locally (agentless); directory scope uses the host's realpath                                                                                                                                                                                                                                                                                                                                                                        |
| Git credentials sent to the wrong host                                            | L20 §5.6's helper answers only for the account's forge host; the side channel only carries it (§5.5)                                                                                                                                                                                                                                                                                                                                                                                                            |
| Forwarded SSH agent used by agent code on the host                                | the forwarded socket is given only to Koda's own git fetch, push and clone calls (§5.2); the system transport passes `ForwardAgent=no` to the master and every client except that git call (§5.2)                                                                                                                                                                                                                                                                                                               |
| Agentless host commands escape a sandbox                                          | `bwrap`/Seatbelt with L09's profiles where the host has them; elsewhere the host is labelled "No sandbox", L09 treats its `execute` as unsandboxed and a tainted `execute` asks (§5.7)                                                                                                                                                                                                                                                                                                                          |
| Remote shell injection on Windows                                                 | fixed exec string with a constant encoded bootstrap; script and argv only on stdin; argv quoted per `CommandLineToArgvW`; batch-file arguments only through delayed-expansion variables (§5.30)                                                                                                                                                                                                                                                                                                                 |
| The Node of a host is changed by somebody else (`portable` bundle)                | stated before the yes: Koda neither chooses nor checks nor updates that Node, and who can change it reads all that Koda does there; no message installs it, and only the login path of the user is searched, by full names (§5.29)                                                                                                                                                                                                                                                                              |
| Tampered helper on a host (`koda-winsup`, `koda-hook`)                            | SHA-256 from the desktop's build manifest checked before first use per connect; directory 0700 / user-only DACL (§5.30, §5.31)                                                                                                                                                                                                                                                                                                                                                                                  |
| Another host user reaches a CLI bridge forward                                    | the bridge is a Unix socket in a 0700 directory reached by stream-local forwarding; on the TCP fallback each connection runs the §5.14 mutual challenge under the per-process `bridgeKey` before `koda-hook` sends any body, and every request and response carries a MAC that `koda-hook` verifies, failing closed (no bearer token on the wire); the forward is bind-checked; malformed calls are rate-limited and never stop the session; the CLI's supervisor ends it within 15 s of link loss (§5.31, R73) |
| Another host user reaches a Windows host Core TCP port                            | loopback only; one authenticated link per namespace; the mutual challenge means a client without `K` gets nothing, and a listener that took a stale port fails `proofH` and receives no `hostlink.*` frame; the host acts on nothing (no quiesce, no link slot) before `proofD` verifies and closes an unfinished challenge after 5 s; the desktop checks `core.port`'s pid and creation time before connecting (§5.14, §5.30)                                                                                  |
| Credentials stored on an autonomous host                                          | opt-in per host with a versioned risk statement; only refs of installed automations, scoped per automation; AES-256-GCM under a user-only key file that never leaves the host; deleted when autonomy or the automation is removed. Residual, stated at opt-in: the host user, root or an administrator can decrypt them (§5.33)                                                                                                                                                                                 |
| An autonomous host keeps acting after the user wants it to stop                   | kill switch over the link; owed uninstall first on reconnect; `autonomy_max_offline_days`; budget envelope counted as committed spend on the desktop (§5.33)                                                                                                                                                                                                                                                                                                                                                    |
| A compromised host invents automation runs                                        | mirrors of autonomous runs only for automations the desktop's `host_installs` names, ids checked by §5.27, ledger rows accepted only for those runs, content untrusted (§5.33.9)                                                                                                                                                                                                                                                                                                                                |
| A host run reaches desktop tools beyond its grants                                | `home.mcp.call`, `home.workers.start`, `home.skills.write`, `home.routines.call` and `home.vault.requestFill` are checked against the `home_grants` of the calling run's `grants_run_id` row (a worker of agent B against B's, never its root agent's); the desktop's L09 decides each call itself, an ask is a desktop approval and nothing executes before it is answered; the host's verdict is never the decision (§5.19, §5.20)                                                                            |
| An unreachable autonomous host keeps credentials forever                          | install lease, orphan timer that deletes the vault on the host, archive keeps connection secrets until the cleanup ran, "Abandon" and "Delete all data" revoke OAuth grants at the vendor and list copied keys with rotation links (§5.23, §5.33.8)                                                                                                                                                                                                                                                             |
| A host echo of a local blob detaches the mirror, or a host substitutes blob bytes | blob ids are content hashes outside the namespace rule; bytes are verified against the id on fetch and existing blobs are never rewritten (§5.16, §5.27)                                                                                                                                                                                                                                                                                                                                                        |
| A fake listener on a stale `core.port` or socket path                             | mutual challenge: the desktop sends nothing before the host proves `K`; pid and creation time checked first on Windows (§5.14)                                                                                                                                                                                                                                                                                                                                                                                  |
| An imported archive carries host trust                                            | `import.sanitize` and §5.3 item 7 reset the pinned key confirmation, ProxyCommand confirmation, transport, agent forwarding, autonomy, boot service, managed runtimes and namespace; nothing connects before `hosts.connect`                                                                                                                                                                                                                                                                                    |
| Other host users reach a desktop-local model server or another command's egress   | `local` providers through a 0600 stream-local socket (TCP only where sshd refuses it, stated on the host card, §5.15); macOS egress forwards require a per-forward credential; `~/.koda/` is denylisted inside the sandbox (§5.7)                                                                                                                                                                                                                                                                               |
| A detached mirror's run keeps working unseen                                      | the detach stops it through the tombstone path, sends no credential after it and resolves its approvals (§4.5)                                                                                                                                                                                                                                                                                                                                                                                                  |

Audit: every `exec`/`spawn`/PTY start for a run or a user appends `host.exec` `{ hostId, runId?,
principal, argv0, argvSha256, cwd, exitCode, durationMs }` (full argv only in the session event that
caused it; secret values never). `system` probes, metrics and port listings are not audited. Trust,
mismatch, ProxyCommand confirmation, install, update and `host.home_denied` events are kept 1 year;
`host.exec` 90 days (L02 retention).

## 8. Performance

- Connect (TCP + handshake + auth) ≤ 1.5 s on a LAN; first tool call after connect ≤ 300 ms.
- One SSH connection per host by default, up to four when long-lived channels need them (§5.1);
  SFTP session reused; at most 10 channels per connection, two of the first reserved for control.
- Directory listings are paged (500 entries); file reads over SFTP stream in 64 KiB chunks with
  8 requests in flight.
- The wrapper adds ≤ 50 ms per command (one extra `sh` and two small files).
- Event mirroring writes ≤ 500 events per transaction to stay within the L27 stall budget; a
  1 000-event backlog is applied in ≤ 2 s on a LAN.
- Bundle dispatch for a run with ≤ 5 MiB of new blobs ≤ 3 s on a LAN.
- Metrics sampling stops when no subscriber exists and the host is idle.

## 9. UI mapping

| UI                                                  | Feed / change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status bar Hosts item                               | `StatusSnapshot.hostsOnline/hostsTotal`: `hostsTotal` = non-archived, non-hidden hosts including `hst_local`; local is always online. Popover lists `hosts.list` with dots (`online` green, `connecting` amber pulsing, `offline` neutral; "last seen" for idle), plus mode, metrics line (CPU %, memory) and active runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `HostMark`, `ProjectRow`                            | `Repo.hostId` → `hosts.list`; unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `Host.kind`                                         | `cloud` is never produced (no Koda cloud); the union keeps it for type compatibility and the mock; the contract schema narrows to `local \| ssh`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **New** Settings → Hosts                            | list with status, mode, platform (Windows: "Limited Windows mode" with each `WindowsCaps` difference on tier 2; POSIX tier 2: "Supervisor: shell", §5.6), version, sandbox label ("Sandboxed · bubblewrap" / "Sandboxed · Seatbelt" / "No sandbox" with the reason), "Work stops if this host restarts", cleanup-pending warning; "Add host" dialog: name, address, port, user, auth (agent / key file + passphrase / password), jump host, `~/.ssh/config` alias (picker from `hosts.sshConfigAliases` with the unsupported list), default folder (browse), concurrency, environment variables, mode (Agentless / Koda on the host — phase 2), agent forwarding, and "Connect with" (Koda, or the ssh program of this computer, §5.2; not on Windows, R4867); "Test connection" shows `TestStep`s; trust-key and ProxyCommand dialogs (§5.3; the shell shows them, R5565); the details list the hosts "On the way" with their state and question (R5563); Forget host-side data |
| New conversation / task / worktree dialogs          | **new** "Run on" select (This computer + hosts) for a conversation and an automation; a task and a worktree run where their project is, so a task picks its project with the host next to it and a worktree says it (R4932); a CLI-runtime agent on a host target shows the host's state from `runtimes.list { hostId }` (L05): ready, "Sign in on mac-mini" (opens `runtimes.signIn` (L05)), "Not installed on mac-mini", or "Limited on mac-mini: forwarding is off" with the modes L05 offers for that runtime (`claude-cli`: `plan`, or `full-access` behind its acknowledgement; `codex` and ACP: `ask` and `auto-edit`; R72) (§5.31 item 9)                                                                                                                                                                                                                                                                                                                                |
| "Add project" dialog                                | "Computer" (this computer + hosts) while there is a host. This computer keeps its folder dialog; for a host the folder is typed or found with `hosts.browse` (`code.addProject { hostId, path }`), and "Clone" calls `code.cloneOnHost` with an optional folder, else the projects folder of the host (R5113)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Automation dialog                                   | host target shows "Runs only while this computer is awake" unless the host has "Run on its own", where a "Run on mac-mini even when this computer is off" switch appears (L18 `runs_on_host`); install state from `hosts.autonomyStatus` ("Installed", "Waiting to install", "mac-mini runs an older version", "Pause will reach mac-mini at the next link", "Paused on mac-mini: <reason>", "Uninstall pending · Take over now", "Lease ends <date>")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **New** Settings → Hosts → host → Koda on this host | `Host.mode` in the dialog of the host; the card shows `coreVersion` next to the version of this computer, the state of §4.3 in words (`installing`, `updating`, `update_pending`, `install_failed` with its reason, `newer_on_host`, `incompatible`, `core_down`), "Install Koda", "Set up again", "Update when idle", "Stop runs and update now" after a question, and each step of `hosts.job` with its progress; it says when other users of the host can reach a local model server (`capabilities.forwards.streamLocal` is false, §5.15); on a host for the `portable` bundle it names what is missing there, and "Install Koda" asks first with the risk (§5.29)                                                                                                                                                                                                                                                                                                           |
| **New** Settings → Hosts → host → Run on its own    | the opt-in with the `hosts.autonomy.risk` statement, boot-service checkbox with its per-OS note, webhook base URL, install lease, orphan time (with `hosts.autonomy.orphan_risk` for "never"), budget envelope, list of installed automations and vault entry count (no values), "Waiting for an update" while `quiesced`; "Turn off" with the owed-state message; for an unreachable archived host "Abandon <host>" with its `HostOwedView`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **New** Settings → Hosts → host → Runtimes          | detected CLIs with sign-in state and "Sign in"; managed Node / uv with "Install" (consent dialog, §5.34), version and size                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Host row, `host.link_busy`                          | "Use a new namespace", with a dialog that says what stays with the other copy; `hosts.update({ patch: {}, resetNamespace: true })` (§5.22, R5640)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Settings → Hosts → Time limits                      | the four settings `hosts.*` of L26 §5.1 (R5636)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Host conversation header                            | mirror banner from `sync_state` (R5030): none (`live`, or nothing copied yet), "Catching up with mac-mini" (`behind` while its Core answers), "mac-mini is not connected. You see the last copy of this conversation." with the reason and Connect, which asks its questions there (§5.2) and says in the banner what ended it (R5565); a phone has no Connect (R5566) (`behind` while it does not: `linkState` is not `online`, or `HostView.error` is set), "Disconnected from mac-mini's copy" with Continue (`detached` → `hosts.reattachMirror`), the same without Continue for a host that was archived (phase 2); outbox messages shown as "Sending" / "Waiting for mac-mini" / "mac-mini did not take this message" with its reason, Retry and Remove (§5.25); commands that §5.24 refuses with `host.offline` rest with a tooltip while the host is away                                                                                                                |
| Ports popover                                       | host ports appear as `mac-mini:3000`; Open → forward + system browser                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Terminals                                           | remote terminals labelled with the host                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

View additions (R18, applied by the coordinator): `Host` gains optional `mode`, `linkState`,
`lastSeenAt`, `error?: { key }`, `metrics?`, `coreVersion?`, `activeRuns`, `sandbox`,
`cleanupPending`, `killSwitchOn`, `platform`, `autonomy?: { enabled, bootService, installs }`; the schema narrows
`kind` to `local | ssh`; `Conversation` gains `mirror?: { hostId, syncState }`; new
`HostRuntimeView` (`runtimes.list { hostId }` (L05) row).

## 10. Acceptance criteria

All run against an `ssh2` in-process test server and, on Linux CI, an OpenSSH container (L28).
Phase-2 criteria run against a real `koda-core` tarball installed in that container (L29).

**Phase 1**

1. `hosts.test` against a server with an unknown key returns the `hostkey` step with
   `known: 'unknown'` and stores nothing.
2. After `hosts.trustKey`, a server presenting a different key moves the link to `blocked`, emits
   `host.key_mismatch`, and the server receives no authentication attempt.
3. A host whose key is present in a fixture `known_hosts` (hashed entry, looked up through
   `HostKeyAlias`) connects without a trust prompt.
4. An alias with `ProxyCommand` spawns no process (spy on `kernel/process.spawn`) until
   `hosts.confirmProxyCommand`; afterwards it spawns exactly the confirmed command and connects
   through it; editing the command in the fixture config moves the link to `needs_user`.
5. An alias with `IdentityAgent` uses that socket (fixture agent) and not `SSH_AUTH_SOCK`.
6. A `ProxyJump` alias creates a hidden host row for the jump host and verifies its key.
7. `SshWorkspace.exec(['echo', "a'; rm -rf /tmp/x; '"])` prints the argument verbatim and
   `/tmp/x` survives, with the test user's login shell set to `sh`, `bash`, `fish` and `csh` in
   turn.
8. A command run through `SshWorkspace` does not see `SSH_AUTH_SOCK` or the desktop's env; it sees
   only allow-listed variables, the host's `env` entries and its resolved secrets — also with
   `agent_forwarding = 1`, where only Koda's own `git fetch` against a fixture SSH remote sees a
   forwarded socket and succeeds; with it off that fetch fails with `git.ssh_auth_failed` within
   10 s.
9. While a command that received a canary secret in its environment runs, `ps -eo args` in the
   container and every file under `~/.koda/` contain no canary.
10. Killing the link during an agentless run holds the run `offline`; restoring it resumes.
11. Link dropped during `sh -c 'sleep 3; touch y'`: reconnecting after it finished collects the
    status and asks nothing; link dropped during `sh -c 'sleep 30; touch x'` and restored at 5 s
    (fake clock on the Core, real sleep in the container): the process group is killed before the
    call is settled, the call ends `cancelled` with result `terminated` (R52) and `x` never
    appears.
12. A reused pid with a different start time is not treated as the original command.
13. After `auth rejected`, neither scheduled need nor a Core restart attempts authentication again
    until `hosts.connect` or a host edit, nor after `hosts.disconnect` (from the desktop or a device)
    followed by a send to a session on that host; the same holds for `blocked` (a changed key) and
    `needs_user`, each across a Core restart (`link_block` persisted).
14. Idle hosts are never connected to by the Core; `last_seen_at` is shown instead.
15. Probes, metrics and port listings write no `host.exec` rows; tool commands each write one,
    without secret values.
16. With `concurrency=1`, a second run targeting the host is held `task-limit`.
17. `hosts.forwards.open` makes `http://127.0.0.1:<local>` reach a server inside the container.
18. Reconnect attempts follow the backoff schedule within ±20 % (fake clock).
19. A jump-host chain of 2 connects; a cycle is rejected with `host.jump_cycle`.
20. With `tmux`, a terminal survives link loss and re-attaches; closing it runs
    `tmux kill-session`, leaving no `koda-<id>` session.
21. Sandbox on agentless hosts (R70 (3)): a container with `bwrap` and user namespaces reports
    `sandbox: { mechanism: 'bwrap', relay: true }`, and an `execute` that writes outside the session root
    fails while one inside succeeds; an `execute` without the `network` grant cannot open a TCP
    connection, and one with it reaches an allow-listed domain through the forwarded desktop proxy
    and is refused for another; the same container with `bwrap` removed reports `{ mechanism: null, relay: true, reason: 'no_bwrap' }`,
    is labelled "No sandbox", and a tainted `execute` on it asks (L09 §5.10). Inside the sandbox
    `~/.koda/n/<ns>/cli/`, `run/rts/` and another process's `egress-*.sock` do not exist, the rest
    of the home directory outside the read roots is unreadable, and an `execute` with the `network`
    grant has no route except the relay (a direct TCP connect to an allow-listed IP fails);
    `read_file` on a path under `~/.koda/` is refused `guardrail.denylisted_path` even with the home
    directory as a read root.
22. CLIs on an agentless host (R59, R73): with a fixture CLI (L28 fake CLI) installed in the
    container and signed in, a run on that host spawns it under the supervisor, its MCP config is a
    `koda-hook mcp --socket` entry for the short socket of its process (§5.31 item 3), a tool call travels through the
    stream-local forward to the desktop bridge and is decided by L09 there, the token file is 0600
    from creation (inotify spy: never created with a wider mode) and appears in no argv on the host
    (`ps -eo args`); with `AllowStreamLocalForwarding no` the TCP fallback is used, a captured
    connection replayed to the port fails the challenge (fresh nonces) while the session continues,
    and a fake listener bound to the port after the forward closed receives a nonce and no request
    body; with both
    forwards refused in the container's sshd the session shows
    `runtime.bridge_forward_refused`, the host card `host.forwarding_denied`, a fake `claude-cli` is
    limited to the mediation-`none` modes and a fake `codex` keeps `ask` (L05 §5.14.2 item 6); with
    the fixture CLI signed out the picker reports `provider.cli_signed_out` and `runtimes.signIn`
    (L05) opens a host terminal running its login.
23. `code.cloneOnHost` with a URL using `ext::` or a value starting with `-` is rejected before any
    process starts on the host (L20 §5.1).
24. On a host, the L20 §5.6 helper answers through the side channel for the account's forge host
    (`github.com` for a GitHub account) and refuses another host with `git.credential_host_mismatch`;
    the call dir lives under `~/.koda/n/<ns>/run/<id>.cred.d/` and is gone after the call.
25. `hosts.forget` on a reachable host removes `~/.koda/n/<namespace>/` and leaves another
    namespace's directory untouched; on an unreachable host it sets `cleanup_pending` and completes
    on the next connect.
26. File, shell and git tools pass the L08 `Workspace` contract suite against `SshWorkspace`.

**Phase 2**

27. Installing verifies size and SHA-256 from the manifest; a tarball with one flipped byte is
    refused; on the signed track a bad signature is refused; on the unsigned track the SHA-256 pin
    alone is enforced.
28. A run on a remote-core host continues while the desktop disconnects for 60 s (fake clock on
    both Cores); on reconnect the mirror equals the host's event log (`seq`, type, payload) and
    `sync_state` returns to `live`.
29. Replaying `hostlink.usage.after` from an earlier cursor leaves desktop ledger sums unchanged;
    mirrored rows keep the host's `id` and carry `host_id`.
30. Budget caps on the host: (a) crossing the run cap puts the host run in `waiting_approval` with
    a `budget` approval that `extend` lifts; (b) crossing the period cap holds it `budget`, no
    approval card can lift it, and `hostlink.runs.budget` with a higher cap after the desktop's
    budget is raised does; (c) while the run is live the desktop's check counts cap − mirrored spend,
    so the sum of committed spend and mirrored rows never exceeds the cap.
31. A host approval appears on the desktop and on a paired device; answering on the device applies
    once on the host; answering after the host expired it shows the host's outcome. A host approval
    claiming `answerableBy: 'any'` for a kind L09 makes `local-desktop` is answerable only at the
    desktop; "Always allow" on it allows the rest of that run and creates no row in the desktop's
    rules, and the next run on the host asks again.
32. With the link down on a dispatched (not installed) host run, `knowledge_search` returns
    `host.home_unreachable`, `remember` and `create_skill` return `{ status: 'deferred' }`, and the
    run continues to its next model call; at reconnect step 6 each deferred call is applied once
    (§5.19), and the `home.deferred_result` event in the mirror carries the host's `seq` (the
    desktop wrote no `session_events` row into the mirror).
33. A `home.*` call naming a run that has no `host_runs` row of this host, or a knowledge item
    outside the bundle, gets `rpc.forbidden` and a `host.home_denied` event; a call from a sub-agent
    run the host started (its `sub` row created by the run-header feed), with `rootRunId` of an accepted
    root and a target in its `home_grants`, succeeds; a retried `home.memory.write` with the same
    `callId` writes once, also when retried 48 h later (fake clock); a fake host reporting
    `taint: none` gets the tainted decision (a workspace-scope `remember` asks; a desktop worker it
    starts is tainted).
34. The host never receives a credential that the bundle does not reference; the provider canary
    key, an MCP env canary of a host MCP server and an integration-token canary are absent from the
    container's filesystem (including the host Core's database and the persisted bundle) during and
    after the run.
35. Only MCP servers with `host_id` = the host are started for a host run.
36. A mirrored event that fails schema validation rejects its page and detaches the mirror;
    `hosts.reattachMirror` continues in a new session seeded with the old history. A schema-valid
    page whose `run.state_changed` or message names the id of a local session's run or message is
    rejected the same way, and the local row is unchanged (§5.27).
37. Two desktop namespaces on one host at different versions do not update each other; a second
    link to the same namespace gets `host.link_busy`.
38. Version skew: different version, no runs → updated on connect; same major with an active run →
    `update_pending`; different major with an active run → new runs fail with
    `host.core_incompatible`, `system.v1.stopRuns` still stops the run, and the mirror stays
    `behind`; after the host Core is updated the pull resumes from `last_seq` and the mirror equals
    the host log; host schema newer than the desktop → `host.core_newer`, no downgrade attempted. A
    `frozen` link held for longer than `hosts.maxOfflineHours` (fake clock on the host) pauses
    nothing (the verified `proofD` and its pongs count as a desktop, §5.14), and with a run paused
    by `offline_limit` before the freeze the automatic update still proceeds.
39. Rebooting the container mid-run: on reconnect the host Core is started, the run is held
    `credentials`, credentials are resent and the run resumes or asks about unknown outcomes.
40. An automation targeting a remote-core host without "Run on its own" does not fire while the
    desktop Core is stopped and nothing is installed on the host.
41. Stop during dispatch (edge3#2): the link is dropped after the host accepted the bundle but before
    the reply; the user stops the run; on reconnect the host run is cancelled before anything else,
    no `hostlink.runs.credentials` call was ever made for it, and a re-sent `runs.start` for the
    same id is refused (`host.run_tombstoned`) without a second run.
42. A repeated `hostlink.runs.start` with the same run id after a lost reply returns the first
    `hostSessionId` and the host has one run.
43. Outbox: a message sent while the link is down appears once in the conversation as "Waiting for
    mac-mini", is dispatched on reconnect, and after the host's `message.created` is mirrored the
    conversation still shows it exactly once and `input_json` is NULL.
44. Commands on a mirror (§5.24): `sessions.rewind` to an earlier message produces a new host
    session and a new mirror whose history ends before that message, with the host's files restored
    from its checkpoint; `messages.delete` while the link is down hides the message at once and,
    after reconnect, the host log and the mirror both hold the tombstoned payload only;
    `queue.continue` starts the next queued host run; `conversations.fork` of a mirror message
    creates a conversation whose first send seeds a new host session with exactly the history up to
    that message; `conversations.switchModel` changes the model of the next bundle only; a host Core
    whose contract minor predates `hostlink.sessions.rewind` makes the rewind return
    `host.unsupported_operation` and send nothing. A contract test fails when an L06 command that
    writes a session has no §5.24 row.
45. Kill switch: engaged while linked, the host pauses its runs within 1 s of the call and refuses
    new starts; engaged while the link is down, `hostlink.killSwitch` is the first call after
    `hello` on reconnect; with the link down for `hosts.maxOfflineHours` (fake clock on the host)
    the host pauses its runs by itself, and they stay paused after reconnect until resumed.
46. Fallback on hosts (R70 (1)): a host run whose primary model fails with a fallback-eligible error
    continues on the bundle's fallback hop with that hop's credential, and the mirrored events show
    the switch; a hop that needs crossing without the agent's `allowCrossing` consent is absent from
    the bundle and from `credentialRefs`, and the host run never calls it; compaction calls use the
    role model of the bundle. The title of the conversation is made on the desktop after the run
    (R4889).

**Phase 1, added after review 03**

47. A fixture MCP stdio server spawned on the host in streaming mode answers `initialize` and a
    tool call over the channel pipes, no `.in`/`.out` file is created, and after a link drop its
    process group is gone within 15 s without a reconnect (R73); with the supervisor killed first
    (fixture), the group is killed at reconnect (start time checked).
48. `hosts.forwards.open` from a device with `manage` for `127.0.0.1` and a detected port opens at
    once; for `169.254.169.254:80` or an undetected port it creates a `remote_call` approval and
    opens nothing until it is answered at the desktop.
49. A server whose banner is `OpenSSH_for_Windows` is detected as Windows without any `/bin/sh`
    request being sent (exec-request spy); a host that answers neither driver fails `hosts.test` at
    `platform` with `host.unsupported_platform` and the banner in the params.

**Round 5 (R59–R62, R66, R70)**

50. Windows host, agentless (`ssh-windows` CI leg, L28 §5.3): `hosts.test` reports `platform` =
    `windows`; `SshWorkspace.exec(['cmd-arg-echo.exe', "a\" & calc & \"", '%PATH%'])` prints both
    arguments verbatim; a batch file receives `a & b` and `!x!` as literal arguments; the exec
    request is byte-identical across commands (spy); the L08 `Workspace` contract suite passes
    against the Windows driver. `[windows-ci]`
51. Windows durable commands: dropping the link during `ping -n 30 127.0.0.1` and reconnecting
    after 5 s finds it running under the supervisor (same creation time) and kills its Job Object
    before the call is settled (`cancelled`/`terminated`, R52); a child process the command spawned
    is gone too; a terminal started with `koda-winsup pty` re-attaches with its scrollback. `[windows-ci]`
52. Windows remote-core: the `win32-x64` bundle installs, verifies, starts detached, survives the
    SSH session ending, and links through `core.sock` or `core.port` after the mutual challenge; a
    client without `K` is closed after the challenge; a fake listener bound to a stale `core.port`
    port (the Core stopped) is never connected to (pid/creation-time check) and, when forced, learns
    only a nonce and receives no `hostlink.*` frame (M10 phase 2). `[windows-ci]`
53. CLIs on a remote-core host (R59): the fixture CLI signed in on the host runs a host run through
    the host Core's bridge; its approvals are proxied to the desktop (§5.18); no CLI login file of
    the host is read by Koda (file-access spy in the host Core).
54. Delegation (R61): a host run's `delegate { agent_id }` creates one `host_runs` row of kind
    `worker`, a worker run on the host whose mirrored session appears on the desktop, and the caller
    receives its result; with `on: 'desktop'` the worker runs locally and its result reaches the
    host caller after a link drop and reconnect exactly once (`host_delegations` → `delivered`);
    with the link down, `on: 'desktop'` and a `delegate` to an agent without an installed template
    return `{ status: 'deferred' }` and start one worker each at reconnect, while an installed
    delegate target runs on the host at once; a retried `home.workers.start` with the same `callId`
    starts nothing new; a `delegate` to a model that needs crossing is refused per R57.
55. Home services (R70 (4)): on a host run `create_skill` creates a `skill.write` approval on the
    desktop and, once approved, the next bundle carries the new version; a routine tool call
    through `home.routines.call` waits for the person's yes (a run on a host is always tainted) and
    then creates an agent-written routine on the desktop with the host run's chain depth + 1, paused
    when its trigger is an event or a webhook (L18 §5.15); `home.mcp.call` runs a desktop HTTP MCP tool for the host run, and a call
    naming a server not in `home_grants` gets `rpc.forbidden` and `host.home_denied`; a fake host
    sending `home.mcp.call` with `hostDecision: 'allow'` for an `ask` tool raises an approval on the
    desktop and executes nothing before it is answered.
56. MCP kinds on hosts (R70 (2)): with no `node` on the container, an npm MCP server marked for the
    host installs the managed runtime after `hosts.installRuntime` consent (checksum verified; a
    flipped byte refuses it), performs the L15 review install on the host with `--ignore-scripts`,
    and answers a tool call in agentless and remote-core mode; a PyPI server does the same with the
    managed `uv`. The same holds for a Windows host with the archives and programs of Windows.
57. Run on its own (R62), fake clock on both Cores: enabling requires the current `ackVersion`;
    an hourly automation installed on the host fires 3 times while the desktop Core is stopped;
    after reconnect the 3 runs appear once each with `origin = 'host'` and their ledger rows count
    against the envelope; the host database and files contain the provider canary key only as
    `host_vault` ciphertext and nowhere else, and `vault.key` is mode 0600; a run of another
    automation cannot read an entry outside its scope.
58. Hand-over (§4.8): during `installing` an occurrence falls due and is fired once, by the host,
    after the install is applied; uninstalling while the host is unreachable keeps the desktop from
    firing until reconnect, where the removal is applied in the step-3 reconcile before anything
    fires and the desktop's next occurrence fires once; after "Take over now" the desktop may fire
    from then on — its next occurrence fires on the desktop and no occurrence before the take-over is
    caught up there (work5#5) — and the host's later duplicate run syncs back marked as a duplicate
    by its occurrence key.
59. Autonomy limits: the kill switch engaged before a link drop stops installed automations from
    firing across a host Core restart; with no reconcile for the lease (fake clock) the host stops
    firing and reports `lease_expired`, and the next reconcile renews it without replaying the gap;
    with the link kept up for longer than the lease, the daily reconcile renews it and the host
    never reports `lease_expired`;
    with no desktop for `autonomy_orphan_days` the host deletes its vault rows and key files even with
    the lease NULL and reports `orphan_deleted`, and its installs report `orphan_stopped`, which the
    desktop does not adopt as a pause; after reconnect step 3 re-pushes the vault, the reconcile lets
    them fire again with no replay of the gap; an `uninstall_owed` row the host answers `unknown`
    moves to `desktop` with an empty intake, and an `installed` row answered `unknown` gets its
    template re-sent under the same `install_id` (edge5#6); an exhausted envelope holds autonomous
    runs `budget`. Runs the lease expiry paused stay `paused` after the renewing reconcile, are
    listed in `hello`'s `offlinePausedRunIds`, and run again only when the user resumes them on the
    desktop.
60. Boot service: on the Linux container with lingering enabled, `boot_service = 'installed'`, and
    after the container restarts the host Core is running before any desktop connects; turning
    autonomy off removes the unit, the vault rows and `vault.key`. macOS launch agent and Windows
    scheduled task: `manual` (L28 M15).
61. System OpenSSH transport: an alias using `CertificateFile` reports it in `unsupported` and
    fails with `host.ssh_config_unsupported` on the built-in transport; after the opt-in the same
    alias connects through a fixture OpenSSH client with a user certificate, the Workspace contract
    suite passes over the master connection, and a changed host key ends the master with the link
    in `blocked`; the user's `known_hosts` is byte-identical afterwards. With `ForwardAgent yes` and
    `RemoteCommand` in the fixture config (under `Host *`), a tool command on the host sees no
    `SSH_AUTH_SOCK` and runs (the fixed exec string was used), criterion 8 passes on the system
    transport, and an alias with `SendEnv` or `SetEnv` is refused `host.ssh_config_unsupported`
    naming the directive; a key passphrase is answered through the askpass helper from the vault.
62. Mirror creation stays desktop-decided: a host page carrying a session of a run whose automation
    is not installed on that host, or whose ids collide with local rows, is rejected and detaches
    nothing local (§5.27).

Not verifiable on Linux CI (manual checklist, L28 M15): macOS hosts (process groups, `lsof`,
Seatbelt wrapping of agentless `execute`), the Windows desktop's agent pipe and Pageant, real
hardware-key and 1Password agents through `IdentityAgent`, Windows Server 2019 and Windows 11
hosts beyond the CI image, WMI versus breakaway detach, macOS launch agent and Windows scheduled
task boot services, real vendor CLI sign-in in a host terminal.

63. Deferred home writes: with the link down, `remember` on a host run returns
    `{ status: 'deferred' }` and a `deferred_home_calls` row with the caller's taint, instruction
    source, mode and chain depth; at reconnect step 6 the write is applied once on the desktop (a
    second flush applies nothing), the memory-write approval it needs is created then, and
    `memory_search` while offline answers from the installed memory snapshot. `linux-ci` (M10)
64. Host vault: `hostlink.autonomy.set { rotateKey: true }` re-encrypts every entry (old key file
    gone, entries decrypt with the new one, AAD `koda-host-vault-v1|<ns>|<ref>|<kind>|<key_id>`); a key file
    changed to mode 0644 makes `hostlink.hello` report `vault.key_file_insecure` and the next run of
    an installed automation is held `credentials`; no `hostlink.vault.put` reaches the host before
    the user re-enables autonomy (spy), the link stays up through every reconnect, a run dispatched
    from the desktop to that host still starts, and after the re-enable the owed puts are sent and
    installed runs leave `credentials`. `linux-ci` (M10)
65. On reconnect of an autonomous host, `hostlink.autonomy.set` with the current policy snapshot is
    sent before `runs.start` and before any install; an automation due at reconnect fires under the
    new rules. `linux-ci` (M10)
66. The probe reports `sandbox: { mechanism: 'bwrap', relay: true }` on the container with
    `bwrap` and `{ mechanism: 'bwrap', relay: false }` when sshd forbids stream-local forwarding.
    `linux-ci`
67. A `codex login` on the SSH fake host that listens on `localhost:1455` gets a desktop local
    forward on port 1455 within 2 s, closed when the sign-in terminal exits; with that desktop port
    taken the terminal shows `runtime.sign_in_port_busy`. `linux-ci`
68. `integrations.authorizeHost` against a fake AS: the refresh token reaches the host only in
    `hostlink.vault.put` with `oauth` (kind `integration`, R5002), the desktop records the grant with its
    `revoke_secret_ref` (L16 §5.11) and no other copy; dropping the link between the token exchange
    and the put's ack leaves the put owed and it is delivered at the next link; the host refreshes it
    with the desktop offline; `hosts.abandon` revokes it at the fake AS. `linux-ci` (M10)

**Round 6 (R72–R82, review 04)**

69. Deferred replay order (R77, edge4#1): an autonomous run that called `remember` while the desktop
    was off and has ended before reconnect has its memory written once after reconnect (its
    `host_runs` row is created `ended` by the run-header feed at step 4 before the flush of step 6); a
    sub-agent run started offline that called `task_comment` gets its comment applied the same way.
    `linux-ci` (M10)
70. Flush survives long absences (edge4#6): 120 deferred calls replay in three pages of 50/50/20
    without a link drop; losing the reply of the second page and reconnecting 48 h later (fake clock)
    applies each call exactly once; a replayed `host_home_calls` row is pruned only after a flush
    answer's `storedThrough` covers its `seq`, and the host deletes its `stored` rows only after a
    request's `ackedSeq` covers them; each flush request and answer carries these integers and no
    list of ids. `linux-ci` (M10)
71. Deferred failure is never dropped (R77): a replayed `task_update` for a deleted task becomes one
    `host.deferred_needs_user` inbox item with the payload; "Discard" records `discarded`; "Apply
    now" on another fixture re-runs the decision attended; a `needs_user` row still applies its
    payload after two further flush pages that covered its `seq`, and a replayed write that raised a
    desktop approval keeps its `host_home_calls` row until the approval is answered (edge5#4). At
    500 pending calls the next deferrable write returns `deferred_full` and the run is held `home`.
72. Blobs (edge4#2): a send with an attachment on a mirror stays `live` when the host echoes
    `message.created` with that `attachmentBlobIds`; a host event naming a blob id whose fetched bytes
    do not hash to it refuses that blob and detaches nothing; the local `blobs` row is unchanged.
73. Install reconciliation (R78, edge4#3): drop the link between the host applying an install and
    its reply, choose "Run on this computer instead", reconnect → the reconcile removes the install
    on the host, the host has no installed automation, and it fired at most the occurrences shown as
    "Also ran on <host>"; an install whose `install_sent_at` is NULL is deleted without anything
    owed; a desired `installed` for a tombstoned `install_id` is answered `tombstoned` and the
    desktop mints a new id.
74. Pause travels (work4#4): pausing an installed automation while the host is unreachable shows
    "Pause will reach mac-mini at the next link"; after reconnect the host fires zero runs after the
    step-3 reconcile; a host auto-pause after 5 failures is adopted by the desktop, and only a desktop
    re-enable (new generation) clears it; `automations.runNow` of an installed automation runs on
    the host while linked and fails `host.offline` otherwise.
75. Intake hand-back (R82, edge4#8, work4#15): an event the host consumed before an uninstall is not
    fired again by the desktop after the intake comes back in the reconcile; a second trigger on the
    same resource that stayed on the desktop keeps receiving webhooks during the install (no hook was
    re-pointed); after "Take over now" with the host unreachable the host's `handled` entries are
    stored in `automation_handled_keys` at reconnect (nothing is written into the desktop's
    `event_keys`) and a host run for an event the desktop also ran is stored as a duplicate. With a
    second trigger B and a task link on the same resource and the desktop's poll lagging behind the
    hand-back, B fires once per event and the task link imports every comment (automations #1).
    A webhook delivery the host accepted and the sender retries to the desktop URL after the
    uninstall is answered 200 duplicate and starts no run (`delivery` form, automations #3).
76. Quiesced (edge4#9): a desktop on contract major N+1 links to an autonomous host on N → the host
    fires no new occurrence and answers its webhook `503`; when its runs end the desktop updates it,
    and the owed removal and policy reach it in step 2–3 before it fires again. A desktop rolled back
    to an older schema on the same major quiesces the host the same way until it is updated
    (edge5#5); a client that sends a different major but never proves `K` quiesces nothing.
77. Archive and abandon (edge4#10): archiving an unreachable host keeps its connection secrets and
    link token (`cleanup: 'pending'`) and completes the cleanup at the next connect; `hosts.abandon`
    revokes each OAuth grant made for the host at a fake AS, lists the copied keys with rotation
    links, then deletes the secrets.
78. Link challenge (edge4#13): a fake listener on `core.sock`'s path or a stale `core.port` that does
    not know `K` receives a nonce and nothing else (no `system.v1.*` or `hostlink.*` frame, no token
    or `K` on the wire, wire capture); a recorded challenge replayed later fails.
79. Supervisor (R73, core4#5, core5#6): killing the SSH connection while a fixture CLI and an MCP
    server run on an agentless host ends both process groups within 15 s, before any reconnect
    (container `ps`), once with `koda-hook supervise` (tier 1) and once on a container whose home is
    mounted `noexec` (tier 2, `posix.supervisor: 'sh'`, shown on the host card); with tmux, the
    terminal session survives and re-attaches. PTY spawns (hosts-a #5): a terminal without tmux and
    a sign-in terminal are gone within 15 s of a silent link loss (packets dropped, no `SIGHUP`) on
    both tiers, the login shell (`fish`, `csh`) never interprets the bootstrap, nothing of the
    script is echoed to the terminal, and a resize (`code.resizeTerminal`) reaches the child as
    `SIGWINCH` with the new size.
80. Bridge abuse (core4#6): 50 malformed requests per second from another container user to the TCP
    fallback port are refused `401`, write at most one `runtime.bridge_rejected` row per minute, and
    the session's next legitimate tool call succeeds.
81. Windows tiers (R75, core4#17): with the helper blocked by a fixture policy the probe selects
    `powershell`, the host card lists the `WindowsCaps` differences, and the L08 `Workspace` contract
    suite passes against tier 2 with those capabilities. While a tier-2 detached command that
    received a canary secret runs, the canary is in no scheduled-task definition (task XML), no
    process command line and no file under `%USERPROFILE%\.koda\` (the AC 9 check), and the
    one-shot pipe accepts one connection only. `[windows-ci]`
82. Vault repair (core4#15): a host database restored from an older copy whose entries fail
    authentication under both key files reports `host_key_mismatch`; at the next link the desktop
    re-pushes its refs without user action, OAuth grants made for the host show `needs_reauthorize`,
    and installed runs leave `credentials`. `linux-ci` (M10)
83. Committed spend (work4#19): a host run whose mirrored provider-reported cost exceeds its run cap
    contributes 0, never a negative amount, to committed spend.
84. Vault fill on a host (R79, edge4#5): `browser_fill_secret` on a host browser raises the fill
    approval on the desktop showing the origin the desktop checked; a `frameOrigin` that does not
    match the entry is refused without an approval; for a TOTP entry the host receives a 6-digit code
    and the seed canary is never on the host (wire and filesystem); the snapshot of the filled page
    reads `[filled:password]` on the host and the mirror has neither its text nor the value; with the
    link down the tool fails `computer.secret_not_on_host`.

**Round 7 (review 05)**

85. Removed install keeps its runs (edge5#1): with the host unreachable, an installed hourly
    automation fires three times on the host; the user uninstalls it; at reconnect the step-3
    reconcile reports it `removed`, and the three runs, their mirrors and their ledger rows appear
    once each after step 5; the `host_installs` row is deleted only after that, and a re-sync
    inserts nothing. `linux-ci` (M10)
86. One run-header feed (edge5#2): while linked, a host run that spawns a sub-agent keeps its mirror
    `live` and the sub-agent's `host_runs` row exists before its first event is applied; an
    installed automation that fires between reconnect steps 4 and 6 and calls `remember` has the
    write deferred, its header read before the next flush page, and the write applied once; a live
    `home.memory.search` from a run whose header the desktop has not read yet succeeds (the desktop
    reads the feed once before deciding). `linux-ci` (M10)
87. In-flight home calls (edge5#3): a `home.mcp.call` for an `ask` tool parks on a desktop approval;
    the link drops; the user approves on the desktop; after reconnect the host repeats the call with
    the same `callId` and receives the stored result; the fixture tool executed once and no second
    approval was raised. A live `task_comment` whose reply is lost is replayed from the backlog with
    its `callId` and comments once. A fill approved while the link was down is answered `denied`
    (`computer.secret_not_on_host`) on the repeat, and no fill value is sent twice. Fill values
    delivered whose acknowledgement is lost: the desktop answers `denied`, the field is not filled
    and the host zeroes the values 30 s after receipt (fake clock on the host, a desktop clock 10 min
    off changes nothing). `linux-ci` (M10)
88. Unauthenticated listeners (edge5#9): a local client that opens the host Core's socket or port,
    sends a challenge first message with another contract major and stops, neither quiesces the
    host nor makes the real desktop get `host.link_busy`, and is closed after 5 s. `linux-ci` (M10)
89. Bridge fallback (edge5#10): on the TCP fallback, a fake bridge that answers the challenge
    without `bridgeKey` receives no request body from `koda-hook`; a response whose MAC does not
    verify is treated as a deny. `linux-ci`
90. Reconnect step 5 completes (edge5#13): with a host run producing events continuously, step 5
    ends once the mirrors reached the first watch item's `lastSeq` and the ledger its `usageHead`,
    and step 6 starts; a run that ended 40 days before a late reconnect keeps its `host_runs` row
    until 30 days after that sync and while a deferred call names it. `linux-ci` (M10)
91. Intake keys (work5#1): an install's returned `AutomationIntakeV1` holds `key`-form entries
    (shared, vendor-version keys) for a Linear trigger and `value`-form `{ itemId, field, toValue,
at }` entries with `firedThrough` for a source whose change version is null (Sentry), and no key
    built from the host's `change_seq` (L18 §5.13.3 owns the merge and its acceptance). `linux-ci` (M10)
92. Calling run's agent (work5#13): on a host, a worker of agent B under a root of agent A calls
    `task_update` to reassign a task assigned to B, then one assigned to A; the desktop decides both
    as B (L17 §3.4 hand-off rule) — the first applies, the second is refused — and `task_comment`
    records B as the author. The same worker is refused `home.mcp.call` to a desktop MCP server only
    A holds and `home.vault.requestFill` for an entry only A may fill (`rpc.forbidden`,
    `host.home_denied`), and its `remember` writes B's memory scope; a sub-agent of the worker is
    checked against B's grants too (`grants_run_id`). `linux-ci` (M10)

**Round 8 (review 06)**

93. Detached mirror (hosts-a #1, hosts-b #2): a page with a foreign id arrives while a host run is
    live → in the same transaction the local run is `cancelled` (`host.mirror_invalid`), the
    `host_runs` row is `tombstoned` and the owed `runs.control(stop)` stops the host run (container
    `ps`), then `ended`; no credential refresh is sent after the detach (spy, fake clock past
    `credentials_expire_at − 5 min`); a pending proxied approval of it becomes `resolved`
    (`mirror_detached`); its later ledger rows are still mirrored; the host's concurrency slot is
    free, committed spend drops to the mirrored rows, `hosts.forget` no longer answers `host.busy`,
    and `hosts.reattachMirror` starts the re-seeded session with no second host run in that
    directory. For `data_dir_changed` the rows go to `ended` with nothing owed. `linux-ci` (M10)
94. Reconnect race (hosts-a #2): drop the SSH connection without closing it on the host side
    (packet drop), reconnect after 2 s → `linked` within 10 s and no `host.link_busy` (the host's
    5 s ping found the old link dead); a real second desktop on the namespace still gets
    `host.link_busy`; a `busy` link whose rival died returns to `linked` at the next backoff
    attempt; with the host Core killed while SSH stays up, the Core link goes `absent` → `probing`
    → `starting` by the backoff timer. `linux-ci` (M10)
95. Channel budget (hosts-a #4): with 12 long-lived processes on a host (CLIs, terminals, watchers),
    a second SSH connection exists, a tool `exec` completes, and an abort kills its process group
    within 5 s; a request that finds no channel for 30 s fails retryable `host.busy` (sshd with
    `MaxSessions 2`, one connection allowed). `linux-ci`
96. Imported archive (hosts-a #8): importing an archive whose host row has a confirmed key,
    `agent_forwarding = 1`, `transport = 'system-ssh'` and `autonomy = 'on'` leaves the host "not
    trusted" with `link_block = 'needs_user'`, a fresh namespace and all of those reset; a send to a
    conversation on it stops at `needs_user` and no TCP connection is attempted before
    `hosts.connect` (socket spy); after `hosts.connect`, with the server presenting the archive's
    stored key, the link stops at `awaiting_trust` (the dialog says "previously trusted on another
    machine") and the server receives no authentication attempt until `hosts.trustKey`.
97. Host-key edge cases (hosts-a #10): `hosts.test { id }` against a server presenting a key that
    differs from the stored one returns `known: 'mismatch'` and the server receives no
    authentication attempt; `hosts.trustKey` with a fingerprint other than the one last presented
    fails `host.key_mismatch_unconfirmed`; a known_hosts `@revoked` line for the presented key
    blocks it and an `@cert-authority` line does not count as a match; a ProxyCommand with `%n`
    lists it in `unsupported`; a jump host whose key changed blocks its target.
98. Link-protocol details (hosts-a #15, #16): a challenge whose `meta` is altered in transit (test
    proxy on the Windows loopback path) fails `proofS`/`proofD`, so the host does not quiesce; a
    `runs.start` repeated after a desktop Core restart re-sends the identical bundle bytes and the
    host returns the recorded `bundleSha256`; a fixture host answering another hash makes the run
    `failed` (`host.bundle_mismatch`) and sends a stop; a bundle whose fallback hop the host cannot
    reach starts without it and emits `model.fallback_blocked`, and an unreachable primary with no
    reachable hop is `rejected` with `host.provider_unreachable`. `linux-ci` (M10)
99. State-table holes (hosts-a #13): archiving an unreachable host with an installed automation
    succeeds (installs → `host_archived`), and the archived host's only reconnect is the owed
    cleanup; a cancelled shell job found alive at reconnect from `unknown` is killed, not
    re-attached; after `hosts.forget` and `resetNamespace` `core_state` is `none`; a failed update
    leaves `core_state = 'installed'` with the previous version running and `last_error` set; a
    message whose `runs.start` was rejected shows `failed` with the host's code, not "sending"; with
    the kill switch engaged an outbox row is not dispatched and its run stays paused (R90); a stop
    of a row still in `outbox` ends it with nothing owed and no tombstone sent.
100.  Host files (hosts-a #14): a `core/<version>/` directory without `.complete`, or with a marker
      that differs from the manifest, is unpacked again before the host Core starts; a second
      namespace reuses a complete one without re-downloading. `linux-ci` (M10)
101.  New data directory (hosts-b #1): with `runs_cursor = 500` and the kill switch engaged, forget
      the host and re-install the host Core → `hostlink.killSwitch` is the first call after `hello`,
      every `host_sync` cursor restarts from 0/NULL, an autonomous run fired by the re-installed Core
      (`runSeq` 1) appears with its ledger row counted, a sub-agent of it keeps its new mirror `live`,
      and the vault rows are pushed again; the same holds after restoring the host's data directory
      from an older copy (same `dataDirId`, `hello.changeSeqHead` below `remote_change_seq`), which
      triggers the reset by the change-feed rule. `linux-ci` (M10)
102.  Forget, archive and abandon (hosts-b #3): archive an unreachable host whose installed
      automation fired three runs → at the next connect the three runs and their ledger rows are
      present and the namespace directory is gone, in that order; `hosts.abandon` on a host with an
      install → the automation fires on the desktop at its next occurrence and can be deleted (no
      `RESTRICT` error), and the dialog states that runs since `last_sync_at` will not appear.
      `linux-ci` (M10)
103.  Autonomy off while unreachable (hosts-b #8): `HostOwedView` lists the owed uninstalls, vault
      deletes and grants; at the next link the reconcile returns every intake first, then
      `autonomy.set { enabled: false }`, then the vault deletes (call-order spy); a fixture host
      holding an install refuses `enabled: false` with `host.installs_remain`. `linux-ci` (M10)
104.  Committed spend per root (hosts-b #9): a root with two host workers reserves its run cap once
      (`max(0, cap − tree spend)`), and an autonomous run reserves nothing beyond the envelope.
105.  Reconnect step 5 with a detached mirror (hosts-b #7): a mirror detached before or during step 5
      does not hold it: step 6 starts and the backlog replays.
106.  Home-call details (hosts-b #14, #15): a replayed write of a `tombstoned` root is answered
      `rpc.forbidden`, audited with its `callId`, and raises no needs-you item; a `home.*` write
      that times out with the link up is deferred under the same `callId` and applied once; an
      eleventh concurrent home call of one run waits on the host until one returns;
      `hosts.resolveDeferred` from a device without the `approve` scope is refused, and "Apply now"
      from one with it re-asks where L09 requires the desktop; a `delegate` that timed out in flight
      is settled outcome unknown (L08 home-effect set), never `failed`. `linux-ci` (M10)
107.  Kill switch and budget under a degraded link (hosts-b #15): with the link `frozen`, engaging the
      kill switch stops every host run through `system.v1.stopRuns`; a run held `budget` receives
      the owed `hostlink.runs.budget` again at reconnect step 8 and resumes when the cap allows.
108.  `resetNamespace` (hosts-b #15): the copy gets a new namespace and its old mirrors are
      `detached` (`namespace_reset`) with their runs `ended`; the first desktop's namespace, runs and
      installs on the host are untouched; the copy's `host_installs` rows are deleted and its
      automations fire on the copy. `linux-ci` (M10)
109.  Grouped guarantees of §5.1–§5.15 (hosts-a #17), fake clock: `keep_connected = 0` closes the
      link 10 min after its last use; a 33rd forward fails `host.forward_limit`; credentials are
      refreshed 5 min before `credentials_expire_at`, a credential expiring while the link is down
      fails the tool `host.credential_expired` and the run continues, and values are zeroed 10 min
      after the run ends (host memory probe); a 4 MiB + 1 byte bundle fails `host.bundle_too_large`;
      a `runs.start` rejected for cap 0 makes the run `failed` with the host's code; three failed
      host Core starts within 10 min give Core link `core_down`; a `local` provider at the
      desktop's `127.0.0.1` is reached through `run/provider-<way>.sock` (mode 0600, not
      reachable as a TCP port on the host), and with stream-local forwarding refused the TCP
      fallback is used and the host card says so. Seatbelt egress on a macOS host (per-forward
      proxy credential refused without it, profile not in argv) is on the manual list (L28 M15).
110.  Screencast and take-over (integrations #10): `hostlink.computer.screencast` frames and
      `hostlink.computer.input` events leave no blob, log line or mirrored event on either side.
      `linux-ci` (M10)
111.  Detached worker for a caller that did not wait (tasks-usage #11): a deferred `delegate` with
      `wait: false` replayed while its caller still runs starts a worker with
      `host_delegations.detached = 1`, and the caller ending a minute later does not stop it; a
      replayed `delegate` waiting for "Run it now?" is listed by `DeferredWriteSource`.
112.  Owed host grants (integrations #8, #23): disconnect an account whose `manual` host grant for
      an unreachable host cannot be revoked at the vendor; `hosts.owed` still lists the grant with
      `status: 'revoke_owed'` and the stored `accountLabel` after the account row is gone, and
      `integrations.confirmHostGrantRevoked` removes it from the next `HostOwedView`. Fake vendor
      (L28 §5.3).

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied in the closing pass: L05 §11 item 4 (§2.6 paths, §5.15 `runtime` member, §5.31,
`hosts.runtimes`/`hosts.runtimeSignIn` removed, `host.runtime_unavailable` retired); L03 §11
(§5.33.3); L18 §11, L11, L12, L17 and L19 §11 (deferred home writes in §3.2, §5.19, §5.32, §5.33.2;
install contents in §5.33.4; §5.12 rows); L21 §11 (mirrors before the ledger pull, §5.28 steps 4–5,
and `host_runs.model_ids`, §2.4, §5.17); L08 §11 item 3; L09 §11 item 6; L14 and L22 §11. The
requests this document made of L01, L02, L03, L04, L06, L08, L09, L11, L13, L17, L18, L21 and L22
are satisfied there and were removed. Round 8 (review 06) requests to L02, L09 and L28 are
satisfied there (listed at the end of this section, closing pass); the contract items below are
open for the coordinator.

### Contracts (coordinator, at the owning milestone)

- Frozen with contract 0.11 and written in `src/contracts/link`, which only the two Cores import:
  the `hostlink.*` and `home.*` calls of §3.2 with their kind, time limit and direction, the
  challenge of §5.14, `RunBundleV1`, `RunTemplateV1`, `AutomationSpecV1`, `PolicySnapshotV1`,
  `InstallDesiredV1`, `InstallObservedV1` and `AutomationIntakeV1`. The desktop side has the 29
  procedures of §3.1, `code.cloneOnHost`, `secrets.setAllowOnHosts` (L03 §3), the views of §9, the
  25 events of §3.3 and the codes of §3.4. `coreBundles` and `hostHelpers` of the build manifest are
  in `src/contracts/host-builds.ts`.
- The columns that this list asked for came with the five migrations of M10.
- The text `host.portable_core_risk` (§5.29) is `hosts:core.portable.risk` in the interface.
  `hosts.autonomy.risk`, `hosts.autonomy.orphan_risk` and `hosts.autonomy.device_path_risk` (§5.33)
  come with the screens that show them.

### Other documents

Round 6 requests answered by their owners: L08 §5.10 "Host runs" and criterion 31; L18 §2.6 and
§5.13 (events, `AutomationIntakeV1`, `occurrence_key`, receiver-keyed subscriptions, step
references); L06 §10 #62; L09 §5.15 and §5.20 (host callers decided as tainted); L05 §5.14.2 and
§5.14.5 (paths, bridge, supervisor, `cliHelper`); L19 §5.4 (detached worker); L25 §5.2 and §5.13
(`host.deferred_needs_user` decision, `host.deferred_resolved`, the owed-cleanup notice on
`host.archived { cleanup: 'pending' }`, `DeferredWriteSource`).

Round 7 requests answered by their owners: L05 §5.14.2 (the TCP fallback under §5.14's challenge
with `koda-bridge-v1` and the per-message MAC of §5.31 item 4; the `/bin/sh` supervisor tier), L08
§5.7 (`capabilities.posix.supervisor`; streaming spawns on both POSIX tiers), L15 §5.15 and L28 §5.4
(both tiers), L18 §4.4, §2.6 and §5.13.3 (derived install states, take-over "may fire from now on"
with `last_scheduled_at = now`, `AutomationIntakeV1`), L21 §5.12 (run-header feed read before any
ledger page), L25 §5.2 (the 24 h install item names what is waiting), L28 S17b.

Round 8 (review 06) requests, satisfied by their owners in the closing pass (L02 §5.10
`import.sanitize` hosts step and criterion 31; L09 §5.9 "Koda" row, §5.10 agentless row, §5.11
per-forward credential; L28 §5.3 "Fake CLIs on hosts" and S18):

- **L02 §5.10 `import.sanitize`** (hosts-a #8, storage-secrets #24): add the step "For every `hosts`
  row of kind `ssh`: `host_key_confirmed_at = NULL` (the fingerprint is kept to show 'previously
  trusted'), `proxy_command_sha256 = NULL`, `transport = 'ssh2'`, `agent_forwarding = 0`,
  `autonomy = 'off'` with `autonomy_ack_version` and `autonomy_acked_at` NULL, `boot_service =
'none'`, `managed_runtimes = '{}'`, `core_state = 'none'`, `core_version = NULL`, a fresh
  `namespace`, `link_block = 'needs_user'`; delete the host's `host_forwards`, `host_sync`,
  `host_runs`, `host_vault_index`, `host_delegations` and `host_home_calls` rows; set every mirror
  session `detached` (`namespace_reset`) (L24b §5.3 item 7). A restore on the same machine keeps
  them." L02 criterion 31 gains: "after import the host shows 'not trusted', a `need` stops at
  `needs_user`, and no connection is attempted before `hosts.connect`."
- **L09 §5.9 denylist, row "Koda"** (hosts-a #7): add "on an SSH host, `~/.koda/`
  (`%USERPROFILE%\.koda\`) and everything in it". **L09 §5.10, agentless row:** add "three
  exceptions are bound into a sandboxed command on a host: `~/.koda/bin/<sha256>/` and
  `~/.koda/runtime/` read-only, and that command's own door in `~/.koda/n/<ns>/d/` (§5.7);
  the sandbox always has its own network namespace, `--share-net` only for the one call of an
  `egress` approval's 'Allow once' on a host without the relay (L24b §5.7)". **L09 §5.11:** the
  per-context listener credential also covers the per-forward credential of a macOS host's egress
  forward (L24b §5.7).
- **L28 §5.3 and S18** (settings-tests-renderer #9): cite "the TCP fallback of L24b §5.31 item 4"
  (not §5.14).
