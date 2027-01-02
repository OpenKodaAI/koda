# L05 — Agent runtimes (native and CLI)

Milestone: M3 (interface, native runtime), M6 (external runtimes behind feature flags).

## 1. Purpose and scope

A **runtime** executes an agent's turns. L05 specifies:

- the single `AgentRuntime` interface and the normalised `RuntimeEvent` stream every runtime emits;
- the **native** runtime: Koda's own loop over Vercel AI SDK 7;
- the **external** runtimes: the user's official **`claude`** CLI, **`codex
app-server`**, the **Copilot SDK**, and over **ACP** the programs of other vendors (Antigravity, Grok Build,
  Mistral Vibe, Kimi Code, Qwen Code, MiniMax Code, OpenCode) and any agent the user adds;
- CLI detection, the per-session **auth probe** (installed ≠ signed in), models and efforts reported
  by each CLI, multi-account through isolated config directories, permission-mode mapping;
- the `koda` **bridge**, the only MCP server a CLI runtime receives (R7);
- the per-runtime **enforcement matrix** (§5.9): the single statement of which guardrails Koda
  mediates for each runtime, which it cannot guarantee, how budgets become a hard kill, and what the
  UI labels. L09 reads it and does not restate it;
- **CLI runtimes on remote hosts** (§5.14, R59): how each runtime is driven by a host's own Core and
  over an agentless SSH channel, its mediation there, and sign-in through a host terminal;
- the **`full-access` acknowledgement** (§5.15, R63) that makes `full-access` available for every
  runtime, naming what Koda does not enforce;
- the vendor terms-of-use constraints, the feature flags and the user disclosure.

Out of scope: runs, queue, holds, session event log and recovery (L06); context assembly, Koda's own
compaction and the catch-up injection for CLI agents in channels (L07); tool implementations (L08);
guardrail policy, approvals and budget limits (L09); provider connections, credentials, profiles,
effort mapping for native calls, retry and fallback (L04); the ledger (L21); MCP server management
and the tools the bridge relays (L15).

**External runtimes run on every execution target (R59, replaces R34).** On this machine the Core
spawns the CLI. On a remote-core host the host's own Core spawns the host's CLI with the host's own
login, mediated exactly as here. On an agentless host the desktop Core drives the host's CLI over an
SSH exec channel and the CLI reaches the `koda` bridge through a socket forwarded back over the same
SSH connection. §5.14 is the full design; a runtime that cannot be mediated on a given host offers
the modes §5.7 gives a runtime with mediation `none`, exactly as on the desktop.

Screens served: agent editor Model and Permissions sections (runtime and guardrail labels), chat
composer (model, effort, permission mode), Providers → Add ("Agent CLI" and "ACP agent"
entries, CLI install/sign-in state), Settings → Labs (runtime flags and disclosure), onboarding's
"Use my subscription" option (L26).

## 2. Data model

### 2.1 `runtime_installs` (projection of detection; rebuildable)

Primary key `(host_id, kind)`.

| Column          | Type    | Null | Default  | Notes                                                                                                      |
| --------------- | ------- | ---- | -------- | ---------------------------------------------------------------------------------------------------------- |
| `host_id`       | TEXT    | no   | —        | Host, no foreign key (R4477: forgetting a host deletes its rows); `hst_local` for this machine (L24b §2.1) |
| `kind`          | TEXT    | no   |          | a kind of `AGENT_CLIS` (§5.3) \| `acp:<agent id>`                                                          |
| `path`          | TEXT    | yes  | null     | absolute realpath of the binary on that host; null = not found                                             |
| `path_source`   | TEXT    | no   | `'auto'` | `auto` \| `user`                                                                                           |
| `version`       | TEXT    | yes  | null     | parsed semver                                                                                              |
| `supported`     | INTEGER | no   | 0        | 1 if `version ≥ min_version` (§5.3)                                                                        |
| `features_json` | TEXT    | no   | `'{}'`   | detected flags (`effortFlag`, `authStatusCmd`, `permissionPromptTool`, `httpHooks`, `steer`)               |
| `platform`      | TEXT    | no   | —        | `darwin` \| `linux` \| `win32` and arch of that host (from L24b §5.8 for hosts)                            |
| `detected_at`   | INTEGER | no   |          | ms                                                                                                         |

On a remote-core host the host Core keeps its own `runtime_installs` (one row per kind, `host_id =
hst_local` in its own database) and uses only those; the desktop's rows for that host come from the
SSH detection of §5.14.4 and are what the desktop shows and decides on.

The table is a projection: `import.sanitize` and a foreign restore delete every row (L02 §5.10;
storage6#6), detection rebuilds it, and a user path is set again with `runtimes.setPath`. A row
found with `path_source = 'user'` is never run before detection has re-checked it (§5.3).

### 2.2 `acp_agents` (user-defined or registry ACP agents)

| Column          | Type    | Null | Default | Notes                                                                              |
| --------------- | ------- | ---- | ------- | ---------------------------------------------------------------------------------- |
| `id`            | TEXT PK | no   |         | `acp_…` (L00 §4.1)                                                                 |
| `connection_id` | TEXT    | no   |         | FK `provider_connections.id` ON DELETE CASCADE (brand `acp`)                       |
| `registry_id`   | TEXT    | yes  | null    | id in the ACP registry, null for hand-added                                        |
| `name`          | TEXT    | no   |         |                                                                                    |
| `command`       | TEXT    | no   |         | executable, resolved to an absolute path at save                                   |
| `args_json`     | TEXT    | no   | `'[]'`  | argv, never passed through a shell                                                 |
| `env_json`      | TEXT    | no   | `'[]'`  | `{ key, secretRef? , value? }[]`; secret values are `secret://` refs (L03)         |
| `trusted_at`    | INTEGER | yes  | null    | null = never launched; first launch needs the user's confirmation of command + env |
| `created_at`    | INTEGER | no   |         |                                                                                    |

### 2.3 `runtime_sessions`

The only table holding per-session runtime state. A channel session holds several agents, each on its
own runtime, so the key is `(session_id, agent_id)` (core#22). L06 no longer has a
`runtime_threads` table; it reads this one.

| Column                      | Type    | Null | Default   | Notes                                                                                                                                                               |
| --------------------------- | ------- | ---- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_id`                | TEXT    | no   |           | PK part; `ses_…` (L06), FK ON DELETE CASCADE                                                                                                                        |
| `agent_id`                  | TEXT    | no   |           | PK part; FK `agents.id`                                                                                                                                             |
| `runtime`                   | TEXT    | no   |           | `native` \| `claude-cli` \| `codex` \| `copilot` \| `acp`                                                                                                           |
| `credential_id`             | TEXT    | yes  | null      | FK `provider_credentials` (L04)                                                                                                                                     |
| `external_id`               | TEXT    | yes  | null      | claude session uuid, codex thread id, Copilot session id, ACP `sessionId`                                                                                           |
| `state`                     | TEXT    | no   | `'idle'`  | `idle` \| `live` (a process or handle is attached) \| `lost` (resume failed)                                                                                        |
| `cwd`                       | TEXT    | no   |           | realpath; worktree, agent output dir, or `<outputDir>/external/<cnv_id>/` for an external-instruction run (§5.16)                                                   |
| `model_slug`                | TEXT    | yes  | null      | last model the runtime confirmed                                                                                                                                    |
| `permission_mode`           | TEXT    | no   |           | Koda mode at start (L09)                                                                                                                                            |
| `native_mode`               | TEXT    | yes  | null      | the runtime's own mode/policy value actually used                                                                                                                   |
| `mediation`                 | TEXT    | no   | `'none'`  | `native` \| `http-hook` \| `helper` \| `handler` \| `acp` \| `none` (§5.6)                                                                                          |
| `guarantee_level`           | TEXT    | no   |           | `full` \| `partial` \| `minimal` (§5.9)                                                                                                                             |
| `host_id`                   | TEXT    | yes  | null      | No foreign key (R4477); null = this machine (the session's execution target, L00 §4.8)                                                                              |
| `drive`                     | TEXT    | no   | `'local'` | `local` \| `ssh-channel` (agentless host, §5.14.2); a host Core's own rows are `local`                                                                              |
| `unenforced_json`           | TEXT    | no   | `'[]'`    | the §5.9 row keys, with their letters from §5.9's letters table, that need acknowledgement for `full-access` on this session's runtime, drive and OS (§5.15 item 1) |
| `full_access_ack_id`        | TEXT    | yes  | null      | FK `runtime_full_access_acks.id` that covered `full-access` here (§5.15); null = none                                                                               |
| `resumable`                 | INTEGER | no   | 0         | runtime advertised resume/load for this session                                                                                                                     |
| `last_seen_seq`             | INTEGER | no   | 0         | highest `session_events.seq` this agent's runtime has been given (L07 §5.11 catch-up)                                                                               |
| `created_at` / `updated_at` | INTEGER | no   |           |                                                                                                                                                                     |

Removing a credential in the local database also sets the session to `lost`,
clears the pinned credential, external thread and full-access reference and
disables resume. The update shares the deletion transaction. A replacement
cannot reattach an external thread (R2347).

### 2.4 `runtime_disclosures`

`(runtime TEXT, disclosure_version INTEGER, accepted_at INTEGER, PRIMARY KEY (runtime,
disclosure_version))` — a flag can be turned on only after the current version is accepted.

The signed grants for launch decisions live in `runtime_authorizations`
(R2366). Each row binds a decision id to a lowercase SHA-256 digest of
the reviewed fields and a MAC over both. Recompute the digest and
verify the current grant before relying on a saved choice. A stale
digest, replayed row or missing signature cannot authorize a launch.
The flag change, disclosure acceptance and change-feed write share one
transaction. On workspace replacement discard these grants and the
disclosure projections (L03 §5.14).

The effective flag also requires a signed `runtime_authorizations` grant keyed by the specific
setting and bound to the disclosure version. Disabling the flag removes that grant. Grok and
generic ACP share the protocol, but accepting either leaves the other disabled. The same grant
table binds a user-selected executable to the machine and installation, an ACP id to the reviewed
command, arguments and environment references, and a credential to its L04 login identity.
Only the hash enters the signed row. [ADR 0142](../../adr/0142-runtime-installation-authority.md)
describes the trust boundary.

### 2.5 `runtime_full_access_acks` (R63, §5.15)

| Column        | Type    | Null | Default | Notes                                                                                                               |
| ------------- | ------- | ---- | ------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`          | TEXT    | no   | —       | PK, ULID with prefix `fac_` (L00 §4.1)                                                                              |
| `runtime`     | TEXT    | no   | —       | `claude-cli` \| `codex` \| `copilot` \| `acp` (Grok Build is `acp`)                                                 |
| `target_key`  | TEXT    | no   | —       | execution target: `local` or the host's `hst_` id (R72, core4#10)                                                   |
| `rows_json`   | TEXT    | no   | —       | sorted JSON array of the §5.9 row keys acknowledged as not enforced, each with its letter from §5.9's letters table |
| `ack_version` | INTEGER | no   | —       | `runtimes.json` `fullAccessAckVersion` for that runtime at acceptance                                               |
| `accepted_at` | INTEGER | no   | —       | ms                                                                                                                  |
| `accepted_by` | TEXT    | no   | —       | always `local-desktop` (§3.3)                                                                                       |
| `revoked_at`  | INTEGER | yes  | null    | set by `runtimes.revokeFullAccess`; a revoked row covers nothing                                                    |
| `mac`         | TEXT    | no   | —       | row MAC (L03 §5.14, kind `grant`); a row that fails or is found `unsigned` is deleted                               |

Rows are written and revoked through L03's covered-write protocol: `vault.prepareCovered` before
the `db.write`, then `vault.rowMac(…, tx, ticket)` inside it (L03 §3.1, §5.14); a revocation that
cannot be signed (vault locked, anchor call unanswered) takes the overlay `col = '*'`,
`value = 'revoked'` (L03 §5.14 item 1) and never fails `vault.locked`.

Index `(runtime, target_key, revoked_at)`. **Coverage order** (core4#9), defined once here and cited
by §5.14.3 and L09 §5.18: letters are ordered by lack of guarantee, `M = O < A < N`. An
acknowledgement **covers** a session when it is not revoked, its `runtime` and `target_key` equal the
session's runtime and execution target, its `ack_version` equals the current one, and for every
`(key, letter)` of the session's `unenforced_json` its `rows_json` holds the same key with a letter
**≥** the session's letter. So an acknowledged `N` covers a session's `A`; an acknowledged `A` never
covers a session's `N`. The acknowledgement is per runtime **and per execution target** (R72): an
acknowledgement for `local` says nothing about the same runtime on a host, and a host whose column
(§5.14.5) has more or stronger letters than its own acknowledgement asks again, for the difference
only.

### 2.6 Columns and tables used from other documents

- L04: `provider_credentials.kind = 'cli'`, `runtime`, `config_dir`, `status`, and `host_id` (the
  machine whose CLI login the credential names, null = this machine; §11); the auth probe result
  is written there (`status`, `last_tested_at`, `last_error`).
- L06: every spawned CLI is a `processes` row with `owner = 'runtime'` (process group, start time,
  session) so orphans are reaped at boot (L06 §6.1).
- L02 §5.1: the directory layout. CLI config homes are `<dataDir>/runtimes/<runtime>/<crd_id>/` (core3#15);
  per-run files (bridge token, instruction file, hook settings) live in the run temp dir L02 §5.1
  defines (outside the data dir, mode 0700). On a remote-core host the host Core uses its own data
  dir and run temp dir (same layout). On an agentless host the two places are
  `~/.koda/n/<namespace>/cli/<crd_id>/` and `~/.koda/n/<namespace>/run/rts/<prc_id>/` (L24b §2.6;
  `<prc_id>` is the CLI process's `processes` row), both 0700, so `hosts.forget` removes them.

## 3. Contract

### 3.1 Internal port (Core, `src/core/runtimes/ports.ts`)

The native step interface stays synchronous for capabilities and owns one model
call per step. `ExternalRuntime` owns the asynchronous handles below. Bind each start
to an installation, target, effective mode, agent and session. A turn has a run id,
turn id, message and cancellation signal. Each handle reports the current external id.
The engine consumes one normalized event vocabulary for both paths (R2350).

```ts
type RuntimeKind = 'native' | 'claude-cli' | 'codex' | 'copilot' | 'acp';

interface AgentRuntime {
  readonly kind: RuntimeKind;
  capabilities(ctx: { credentialId: ID | null }): Promise<RuntimeCapabilities>;
  start(input: StartInput): Promise<RuntimeHandle>; // new or resumed session
  send(h: RuntimeHandle, turn: TurnInput): Promise<void>; // begins a turn; events follow
  steer(h: RuntimeHandle, message: TurnInput): Promise<'injected' | 'queued'>;
  interrupt(h: RuntimeHandle, reason: InterruptReason): Promise<void>;
  resume(h: RuntimeHandle): Promise<void>; // reattach after restart
  compact(h: RuntimeHandle): Promise<'started' | 'unsupported'>;
  dispose(h: RuntimeHandle): Promise<void>; // ends process/session, idempotent
  events(h: RuntimeHandle): AsyncIterable<RuntimeEvent>;
  oneShot(input: OneShotInput): Promise<{ text: string; usage: UsageReport }>; // §5.13; throws runtime.one_shot_unsupported when capabilities().oneShot is false
}
interface OneShotInput {
  credentialId: ID;
  model: { slug: string; effort: EffortLevel | null };
  system: string;
  prompt: string; // ≤ 200,000 chars; role calls of L04 §5.8 only
  maxOutputTokens: number;
  signal: AbortSignal;
}
interface StartInput {
  sessionId: ID;
  agentId: ID;
  credentialId: ID | null;
  cwd: string; // a path on the execution target
  hostId: ID | null; // the session's execution target (L00 §4.8)
  drive: 'local' | 'ssh-channel'; // §5.14; `ssh-channel` only for agentless hosts
  workspace: Workspace; // L08 §5.7 port of that target; every spawn goes through it
  model: { slug: string; effort: EffortLevel | null };
  permissionMode: PermissionMode; // L09 effective mode, already capped
  instructions: string; // assembled by L07 (CLI runtimes get it as appended system prompt)
  bridge: BridgeSpec | null; // the `koda` bridge (§5.6); null for native
  resumeExternalId?: string;
}
interface BridgeSpec {
  url: string; // loopback of the machine the CLI runs on (on an agentless host: the forwarded port, §5.14.2)
  tokenFile: string | null; // 0600 file in the run temp dir; null when `bridgeTokenVia = env`; never in argv
}
interface RuntimeCapabilities {
  steer: 'native' | 'queue';
  resume: boolean;
  compact: boolean;
  oneShot: boolean; // one-shot completion for L04 role calls (§5.13)
  models: ModelProfile[];
  permissionModes: PermissionMode[]; // always includes `full-access` (§5.7, R63)
  fullAccess: { ackRequired: boolean; unenforced: EnforcementRow[] }; // §5.15
  enforcement: EnforcementRow[]; // §5.9; exposed to clients only through L09 `guardrails.enforcement`
}
type InterruptReason =
  'user' | 'budget' | 'loop-limit' | 'shutdown' | 'kill-switch' | 'approval-expired' | 'hold';
```

How L06 uses `interrupt` on an external runtime (L06 §4.1 "External runtimes"; core3#3): a CLI
blocked on a permission or input callback keeps its turn open, so the run keeps its slot while
`waiting_*` and an answer resumes it. Parking such a run ends the turn first: `user` for Stop and
Pause (rows 17a, 24), `approval-expired` when a pending approval expires (row 12a), `kill-switch`,
`budget`, `shutdown`, and `hold` for any other mid-run hold of L06 §4.2 (row 31a). After an
interrupt the CLI's open request no longer exists; the next dispatch starts a new turn on the same
CLI session, with a fixed notice in `TurnInput.preamble` when the user continued without an
answer.

`TurnInput` = user text + attachments (L14) + optional `effort` / `model` change for this turn +
optional `preamble` (the catch-up block of L07 §5.11, the interrupted-call notice of L06 §6.2, or
the "denied: approval expired" notice of L06 §4.1 row 14, prepended to the user text).

The local process holds its L12 skill copies across turns. Before a turn, check
the pinned runtime, physical working directory and signed L09 scope for that run.
A closed session, revoked worktree or replaced directory invalidates the lease.
When the same path resolves to a different physical directory, leave the old
turn's journal pending. Do not claim files or remove skill copies through
the replacement (R3832).
Release it once when the handle retires, including after a failed start (R3181).

Local CLI turns use the L14 adaptation for their current message (R3183).
The turn exposes only generated, relative paths as untrusted input. Retire the
temporary copies at the end of that turn, including failed starts. The next
turn of a reused process obtains its own paths.

There is no `mcpServers` input: a CLI runtime never receives the user's MCP servers (R7, core#11).

### 3.2 Normalised `RuntimeEvent`

Every runtime emits only these; L06 maps them 1:1 to session events.

| Event                               | Payload                                                                                  | Native source           | External source (examples)                                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| `turn.started`                      | `{ turnId, model, effort }`                                                              | loop                    | claude `system/init`; codex `turn/started`; ACP prompt sent                                                     |
| `text.delta`                        | `{ blockId, text }`                                                                      | AI SDK `text-delta`     | claude `stream_event` text deltas; codex `item/agentMessage/delta`; ACP `agent_message_chunk`                   |
| `reasoning.delta`                   | `{ blockId, text }`                                                                      | `reasoning-delta`       | claude thinking delta; codex reasoning delta; ACP `agent_thought_chunk`                                         |
| `tool.requested`                    | `{ callId, tool, input, riskClasses, view? }`                                            | model tool call         | claude hook; codex approval request; Copilot permission handler; ACP `session/request_permission` / `tool_call` |
| `tool.started`                      | `{ callId }`                                                                             | L08                     | claude `tool_use`; codex `item/started`; ACP `tool_call` status `in_progress`                                   |
| `tool.output`                       | `{ callId, chunk }`                                                                      | L08                     | codex command output delta; ACP `tool_call_update` content                                                      |
| `tool.finished`                     | `{ callId, status: 'ok' \| 'error' \| 'denied', resultRef, message? }`                   | L08                     | claude `tool_result`; codex `item/completed`; ACP `tool_call_update` completed/failed                           |
| `plan.updated`                      | `{ items }`                                                                              | `update_plan` tool      | codex `turn/plan/updated`; ACP `plan`; claude `TodoWrite`                                                       |
| `file.changed`                      | `{ path, diffRef }`                                                                      | L08                     | codex `fileChange` item; claude Edit/Write result; ACP diff content                                             |
| `input.requested`                   | `{ requestId, schema }`                                                                  | `ask_user`              | ACP elicitation; codex user-input request                                                                       |
| `usage.reported`                    | `{ modelSlug, usage, costMicro?, estimated, reportKind, threadRef?, calls?, reportSeq }` | AI SDK `usage` per step | claude `result.usage` + `modelUsage` + `total_cost_usd`; codex `thread/tokenUsage/updated`; Copilot usage event |
| `rate_limit.reported`               | `{ windows: { key, used, resetsAt }[] }`                                                 | —                       | claude `rate_limit_event`; codex `account/rateLimits/updated`                                                   |
| `context.reported`                  | `{ usedTokens, limitTokens }`                                                            | L07                     | codex token usage `modelContextWindow`; ACP `usage_update` if present                                           |
| `compaction.started` / `.completed` | `{ beforeTokens?, afterTokens? }`                                                        | L07                     | claude `compact_boundary`; codex `contextCompaction` item                                                       |
| `model.changed`                     | `{ slug, effort }`                                                                       | —                       | claude init; codex `thread/started`; ACP `current_model_update` / config option update                          |
| `turn.completed`                    | `{ turnId, stopReason: 'end' \| 'max-steps' \| 'interrupted' \| 'refusal' \| 'error' }`  | loop                    | claude `result`; codex `turn/completed`; ACP prompt response `stopReason`                                       |
| `runtime.error`                     | `KodaError`                                                                              | —                       | process exit, protocol error, auth error                                                                        |

- `tool.requested` from an external runtime carries `riskClasses` from the tool-kind map of §5.9.2.
  Its `tool_calls` row has `executor = 'runtime'` (L08 §2.2; L06 keeps no separate column,
  core3#15). `view` is the kind and the target of the row (L08 §9.1), which the adapter knows and
  the name of the tool does not say. Every runtime names a tool of an MCP server
  `mcp__<server>__<tool>`, whatever its own protocol calls it: `mcpToolCall` of Codex never reaches
  a person (R5855).
- `tool.finished.message` is what the tool said when it failed. It is untrusted: redacted, cut to
  4000 characters and shown as plain text. The row gets `runtime.tool_failed`. A call that was open
  when the turn ended gets `runtime.tool_cut`. Only the recovery after a crash or a quit writes
  `run.interrupted`, whose text says that Koda closed (R5854).
- `usage.reported`: `reportKind` is `'per-call'` (native: one model call), `'per-turn'` (CLI
  runtimes reporting a turn's own usage) or `'cumulative'` (thread totals, codex when per-turn
  values are absent), in which case `threadRef` names the CLI thread; `calls` is the number of model
  calls when the runtime reports it; a multi-model turn gives one report per model; `reportSeq`
  numbers the reports of one turn from 0. L21 builds its
  idempotency key and `calls` column from these (work#8) and owns the delta rule for runtimes that
  report cumulative totals.
- `rate_limit.reported` describes observed usage. A failed Codex turn reports a quota refusal
  for `usageLimitExceeded` in its terminal error or, if that code is absent, a matching
  non-retrying error notification. A Claude error result for the current request can confirm
  a `rejected` rate event or a main assistant `rate_limit` error. A warning, a retry that
  succeeds or an interrupted turn cannot trigger a quota handoff. Emit one `runtime.error`
  with `provider.usage_limit` before the error completion. Keep a reported refusal deadline
  as `message.params.resetAt` in Unix milliseconds. Omit absent or invalid deadlines and raw
  diagnostics. Only a named, measured window produces usage data (R3500).

Unknown vendor messages are logged (redacted, sampled) and dropped; they never reach the transcript.

### 3.3 RPC

| Name                             | Kind    | Input                                                                                                                                                                                                                                                                                                             | Output                                                                                                                                             | Principal                  | Errors                                                                                                                  |
| -------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `runtimes.list`                  | query   | `{ hostId? }` (absent = this machine)                                                                                                                                                                                                                                                                             | `{ kind, hostId, installed, version, supported, flagEnabled, disclosureAccepted, credentials: { id, label, status, hostId }[] }[]`                 | remote-allowed             | —                                                                                                                       |
| `runtimes.detect`                | command | `{ kind?, hostId? }`                                                                                                                                                                                                                                                                                              | same as list                                                                                                                                       | local-only                 | `host.offline`                                                                                                          |
| `runtimes.setPath`               | command | `{ kind, path, hostId? }`                                                                                                                                                                                                                                                                                         | entry                                                                                                                                              | local-only                 | `runtime.not_executable`, `runtime.version_unsupported`, `host.offline`                                                 |
| `runtimes.setFlag`               | command | `{ kind, enabled, disclosureVersion? }`                                                                                                                                                                                                                                                                           | entry                                                                                                                                              | local-only                 | `runtime.disclosure_required`, `runtime.blocked_by_policy`                                                              |
| `runtimes.addLogin`              | command | `{ runtime, hostId?, isolated: boolean, label? }`                                                                                                                                                                                                                                                                 | `{ credentialId }` — a new `cli` credential (L04) for that machine; `isolated = false` is the machine's system login (≤ 1 per runtime and machine) | local-only                 | `runtime.not_installed`, `runtime.system_login_exists`, `host.offline`                                                  |
| `runtimes.signIn`                | command | `{ credentialId }`                                                                                                                                                                                                                                                                                                | `{ terminalId }` (PTY running the CLI's own login on the credential's machine, §5.5, §5.14.6)                                                      | local-only                 | `runtime.not_installed`, `host.offline`                                                                                 |
| `runtimes.openInstaller`         | command | `{ kind, hostId? }`                                                                                                                                                                                                                                                                                               | `{ terminalId }` — a terminal on that machine with the vendor's documented install command typed but not run (§5.3)                                | local-only                 | `runtime.no_installer`, `host.offline`                                                                                  |
| `runtimes.probe`                 | command | `{ credentialId }`                                                                                                                                                                                                                                                                                                | `{ signedIn: boolean, account?: string, plan?: string, models: number }`                                                                           | remote-allowed             | `runtime.*`, `host.offline`                                                                                             |
| `runtimes.capabilities`          | query   | `{ agentId, hostId?, sessionId? }` or `{ credentialId }`                                                                                                                                                                                                                                                          | `RuntimeCapabilities` without `enforcement`                                                                                                        | remote-allowed             | —                                                                                                                       |
| `runtimes.acknowledgeFullAccess` | command | `{ target: { sessionId, agentId? } \| { agentId, hostId? }, rows: { key, letter }[], ackVersion }` — the Core recomputes that target's `unenforced_json` (runtime, drive, OS, host column, mediation) and requires the union of still valid coverage and the new rows to cover it under the coverage order (§2.5) | `{ ackId }`                                                                                                                                        | local-only                 | `runtime.ack_stale` (the combined rows do not cover the recomputed set, or `ackVersion` is not current), `vault.locked` |
| `runtimes.revokeFullAccess`      | command | `{ runtime, hostId? }` (absent = this machine)                                                                                                                                                                                                                                                                    | `{ ok }`; sessions in `full-access` on that runtime and target are capped at once by the rule of §4.4                                              | remote-allowed (narrowing) | —                                                                                                                       |
| `runtimes.addAcpAgent`           | command | `{ connectionId?, registryId? , name, command, args, env }`                                                                                                                                                                                                                                                       | `AcpAgent`                                                                                                                                         | local-only                 | `runtime.not_executable`, `provider.limit_reached`                                                                      |
| `runtimes.trustAcpAgent`         | command | `{ id, reviewHash }`                                                                                                                                                                                                                                                                                              | `AcpAgent`                                                                                                                                         | local-only                 | —                                                                                                                       |

- R2388. Entries can include the registry disclosure version, installer and sign-in
  availability, and one-shot support. Isolated logins can report whether a tested system
  login matches on this installation and host. Never include account names or config paths
  in this comparison. Only a local desktop listing of the local host includes the ACP
  review view. Interactive login is unknown until probed.
- With a session, capabilities use that session's effective model, login and host after
  validating the agent and any explicit host. Reject an unavailable session binding.
- The enforcement rows reach clients only through L09's `guardrails.enforcement { agentId }`, which
  returns the §5.9 rows of the agent's runtime unchanged (one RPC, one vocabulary; core#1).
- A subscription is usable when `runtimes.list` reports the runtime `installed`, `supported`, `flagEnabled`,
  `disclosureAccepted` and a credential with `status = 'ok'`. `providers.subscriptionOptions` uses that same state.
  The first start and the page of a provider also offer what is not ready yet, with the step that is missing (§9).
- Detection uses the §2.1 installation kind. `addLogin.runtime` selects that concrete
  installation, such as `grok`, `kimi` or `acp:<agent id>`. They map to the ACP protocol
  while retaining distinct flags and accounts. `setFlag` also accepts `acp` for the
  generic ACP feature. A local `setPath` redeems a native file grant (L03 §5.8).
- `list` and `detect` return at most 500 installations. Reserve an entry for each program of
  `AGENT_CLIS`. Reject an ACP definition beyond the rest (490) with `provider.limit_reached`, even
  when reusing a connection. Leave connections and definitions unchanged (R3940).
- `addAcpAgent.env` is an array of `{ key, secretFormId }`. Store all values in
  the vault, including values that might otherwise be treated as public. Return
  only the names, reviewed process arguments and a digest. Confirm the exact
  digest at `trustAcpAgent`. Any change invalidates that trust.
- A session selector resolves the agent on the session. Require the agent ID for
  an ambiguous session and reject a mismatched host. Report `minimal` for the
  minimal matrix column. Include the current acknowledgement version and the
  uncovered rows for external runtimes. Preserve the full visible limitations
  after acceptance. External-run consent is independent.
  Report `agent.not_found` for a missing agent selected alone. With a session selector,
  reject an absent or mismatched participant with `runtime.blocked_by_policy`. Neither
  case may create an acknowledgement (R3290).

- `runtimes.acknowledgeFullAccess` is the only way to create an acknowledgement. It is local-only
  because it widens power (L09 §3.2); the dialog names the runtime and the target ("on this
  computer" or "on <host>") and shows each row as the plain sentence of §5.9's UI labels. It
  credits L09 §5.10's unsandboxed acknowledgement only for the target whose `koda_sandbox: N` row it
  listed (L09 `unsandboxed_targets.ack_source = fac_…`; core4#10), never for another target.

Domain events: `runtime.detected { hostId, kind }`, `runtime.auth_changed { credentialId, signedIn }`,
`runtime.full_access_acknowledged { ackId, runtime, targetKey, rows }` (audit),
`runtime.full_access_revoked { runtime, targetKey }` (audit),
`runtime.process_started { sessionId, agentId, runtime, cwd }` (consumed by L12 to materialise
skills in the working root), `runtime.process_exited { sessionId, agentId, cwd, code, signal }`
(consumed by L06 and L12), `runtime.killed { sessionId, agentId, reason }`,
`runtime.usage_reported`, `runtime.rate_limit_reported` (consumed by L04, L21).

## 4. State machines

### 4.1 Runtime handle (one per `(session, agent)` while active)

| State \ Event | `start` ok | `start` fails | `send`                        | turn completed | `interrupt` | ack within 5 s | no ack 5 s             | process exits | `dispose`  |
| ------------- | ---------- | ------------- | ----------------------------- | -------------- | ----------- | -------------- | ---------------------- | ------------- | ---------- |
| `starting`    | `idle`     | `failed`      | queued                        | —              | `stopping`  | —              | —                      | `failed`      | `disposed` |
| `idle`        | —          | —             | `busy`                        | —              | `idle`      | —              | —                      | `exited`      | `disposed` |
| `busy`        | —          | —             | queued (L06)                  | `idle`         | `stopping`  | —              | —                      | `failed`      | `stopping` |
| `stopping`    | —          | —             | refused                       | `idle`         | —           | `idle`         | `killing`              | `exited`      | `disposed` |
| `killing`     | —          | —             | refused                       | —              | —           | —              | SIGKILL after 5 s more | `exited`      | `disposed` |
| `exited`      | —          | —             | restart → `starting` (resume) | —              | —           | —              | —                      | —             | `disposed` |
| `failed`      | —          | —             | —                             | —              | —           | —              | —                      | —             | `disposed` |

Triggers: `start`/`send`/`dispose` from L06 (user or `system`); `interrupt` from L06 with an
`InterruptReason` (§3.1): the user's stop or pause (`user`), L09 (budget, loop limit, kill switch,
approval expiry), an L06 hold arising mid-run (`hold`) or shutdown. While the handle is `busy` on a
pending permission or input callback, the L06 run is `waiting_*` and keeps its slot; `interrupt`
ends the turn and the callback with it (L06 §4.1 rows 12a, 17a, 31a). `killing` sends SIGTERM to the
process group (Windows: Job Object terminate), then SIGKILL. Idle CLI processes are disposed after
10 min (setting `runtimes.idleProcessMinutes`, range 1–60) and resumed on the next `send` when `resumable`. `runtime_sessions.state` is
`live` while the handle is `starting`, `idle`, `busy`, `stopping` or `killing`; `idle` after
`exited` or `disposed`; `lost` after a resume attempt fails.

### 4.2 CLI auth state (per `cli` credential, mirrors L04 §4.1)

| State \ Event | probe ok | probe auth error | probe other error | runtime reports auth error | user signs in (PTY exits 0) | CLI uninstalled                   |
| ------------- | -------- | ---------------- | ----------------- | -------------------------- | --------------------------- | --------------------------------- |
| `untested`    | `ok`     | `signed-out`     | `error`           | `signed-out`               | probe                       | `error` (`runtime.not_installed`) |
| `ok`          | `ok`     | `signed-out`     | `ok`              | `signed-out`               | probe                       | `error`                           |
| `signed-out`  | `ok`     | `signed-out`     | `signed-out`      | `signed-out`               | probe                       | `error`                           |
| `error`       | `ok`     | `signed-out`     | `error`           | `signed-out`               | probe                       | `error`                           |

For a credential with `host_id`, "probe" runs on that host (§5.14.6); while the host's link is not
`online` (L24b §4.1) the state is kept and the probe waits for the link.

When detection confirms an uninstall, mark every CLI login for that installation and
machine with `error` and `runtime.not_installed` in the same transaction. Retain consent.
If the executable disappears during the version check, discard the partial result.
A pending probe from before removal cannot reconnect the account (R3942).
When a later detection finds the installation again, in the same boot or after a restart, it
probes every login that carries `runtime.not_installed`. The table above then applies: only a
successful probe makes the login `ok`. An inconclusive probe keeps the error for the next
detection (R4062).

### 4.3 Handle on an agentless host (`drive = 'ssh-channel'`)

The §4.1 table applies, with one more event, **link lost** (L24b §4.1 leaves `online`):

| State                                             | link lost                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `starting`, `idle`, `busy`, `stopping`, `killing` | `exited`; the host-side supervisor kills the CLI's process group within 15 s of the link loss (stdin EOF or missing heartbeat, L24b §5.31 item 1); the run is held `offline` (L06 §4.2) while the link is down; at the next connect any group still found is killed (start time checked) before anything else and the run becomes `interrupted` |

A turn interrupted this way is resumed by L06 recovery per §6 (`--resume`, `thread/resume`,
`session/load`); the tool call in flight is settled per L06 §6.2 with `executor = 'runtime'`.
A held run goes on by itself when the host is back. A run with a call whose outcome nobody knows
becomes `interrupted` at once and waits for a person, as after a crash of the CLI.

### 4.4 `full-access` acknowledgement (per runtime and execution target, §5.15)

| State \ Event  | `acknowledgeFullAccess` (local-desktop) | `revokeFullAccess` | `runtimes.json` raises `fullAccessAckVersion` | session needs rows not covered                       |
| -------------- | --------------------------------------- | ------------------ | --------------------------------------------- | ---------------------------------------------------- |
| `none`         | `acknowledged`                          | `none`             | `none`                                        | `none` (mode not usable)                             |
| `acknowledged` | `acknowledged` (new row, union of rows) | `none`             | `stale`                                       | `acknowledged`; that session asks for the difference |
| `stale`        | `acknowledged`                          | `none`             | `stale`                                       | `stale`                                              |

While `none` or `stale`, `full-access` is shown in the menus with "Review what Koda can't enforce"
and choosing it opens the acknowledgement; until then L09 caps the session (L09 §5.1).

**One rule for every cap on a running CLI session** (core4#8): the session gets **the highest mode
it offers that is not above the cap**. Where the session offers that mode with a hook or handler
(mediation not `none`), the new mode applies at the next step boundary through the mediation
answers. The process goes on with its turn, and each request is decided with the lower mode; its next
turn starts a process with that mode. Where it does not — mediation `none`, which offers only `plan` and `full-access`, so any
cap below `full-access` means `plan` — Koda applies it by `interrupt('hold')` (§4.1 timings, §5.12)
and restarts the CLI in `plan` with its own resume (`--resume`), before the next turn. The rule
covers revocation, a raised `fullAccessAckVersion`, and device-started and unattended runs. With
mediation `none` it also covers a run tainted at start and a session that becomes tainted mid-run
(restarted in `plan` before its next turn; the mode chip says why).

## 5. Rules and limits

### 5.1 Runtime selection

The runtime of an agent in a session is decided when that agent first runs in the session, from the
agent's connection and credential (L04 §5.2): `api-key`, `local`, `custom` → `native`; `cli` → the
credential's `runtime`. It does not change for that `(session, agent)` pair; switching to a model on
another runtime is a provider switch with a handoff summary (L06 §5.8). Fallback (L04 §5.9) to a
model on another runtime ends the current turn and continues in a new session of the same
conversation with the handoff.

**Turn ownership** (R3080). The engine verifies the selected credential and target again after
acquiring the workspace and before sending the turn. A resumed process uses the same canonical
working directory. A callback must match the launch, current PID and turn for the session and
agent, including during an approval or input wait. The file lease outlives the last scan and
ends when the process exits. An external delivery rejected at intake leaves no message, receipt
or run. See [ADR 0154](../../adr/0154-runtime-turn-ownership.md).

In a channel, each agent has its own file lease, watcher and skill readiness.
Check current membership, role and signed working scope for that agent on each
use. Releasing its lease leaves other participants' files available. Skills
sharing a physical directory still share checkout ownership (R3922,
[ADR 0159](../../adr/0159-channel-runtime-membership.md)).

**Credential on a host target** (R59). A CLI login lives on one machine, so a session whose target
is host H uses a `cli` credential with `host_id = H`, chosen in this order: (1) the agent's own
credential when it is bound to H; (2) H's credential of the same runtime whose probed `account`
equals the account of the agent's credential; (3) H's oldest credential of that runtime with
`status = 'ok'`. None → the run is held `runtime-unavailable` (L06 §4.2) with the reason
`runtime.host_login_missing { runtime, host }`, and the target picker shows "Sign in to {CLI} on
{host}" (`runtimes.addLogin` then `runtimes.signIn`). The chosen credential is recorded in
`runtime_sessions.credential_id` and does not change for that `(session, agent)`.

### 5.2 Native runtime

At the model step boundary L07 assembles and checks the request before dispatch (R279).
An accepted overflow recovery retains the step id and opens the next attempt with refreshed
estimates. A second overflow ends the run with `context.window_exceeded`. A replayable
`read_file` image accompanies its tool result on image-capable models when the original
session still has access to the stored bytes. The text result keeps its untrusted envelope.

- One **step** = one `streamText` call (AI SDK 7, `instructions`, `stream`, `onEnd`). Tools are
  declared **without `execute`**; Koda receives the tool calls when the step ends, runs them through
  L09 and L08, appends results and starts the next step. This keeps every side effect behind
  Koda's approval and idempotency key (L06 §5.12) and makes mid-stream retry safe (L04 §5.10).
- Provider options: effort per L04 §5.6; prompt-cache breakpoints per L07; provider-native
  computer-use tool when `profile.computerUse` is set and the agent has the `computer` grant (L23).
- Steering: a steer message arriving during a step is appended after the current step's tool
  results (`steer = 'native'`); during a pending approval it closes the approval as superseded,
  except while an `outcome_unknown` approval of the run is pending, when nothing is superseded and
  the message waits for the answer (L06 §4.1 rows 16, 16a).
- `compact`: delegates to L07. `resume`: rebuilds messages from the session log; no process.
- Usage: `usage.reported` per step from `usage` with `inputTokenDetails` and `outputTokenDetails`
  (`reportKind = 'per-call'`, `calls = 1`); OpenRouter `usage.cost` is passed as `costMicro` (L21 prefers it).

### 5.3 CLI detection

| Kind                                                                 | Binary                                                         | Version command     | Minimum version                                  | Extra detection                                                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `claude-cli`                                                         | `claude`                                                       | `claude --version`  | `resources/runtimes.json` (see "Versions" below) | `claude --help` → `--effort`, `--permission-prompt-tool`, `--include-partial-messages`, `auth status` |
| `codex`                                                              | `codex`                                                        | `codex --version`   | idem                                             | `codex app-server --help` exists                                                                      |
| `copilot`                                                            | `copilot` (spawned by `@microsoft/copilot-sdk`)                | `copilot --version` | idem                                             | SDK handshake                                                                                         |
| `antigravity`, `grok`, `vibe`, `kimi`, `qwen`, `minimax`, `opencode` | `agy`, `grok`, `vibe-acp`, `kimi`, `qwen`, `mcode`, `opencode` | `--version`         | idem                                             | ACP with the arguments of `runtimes.json`; the same `initialize` as below                             |
| `acp:<id>`                                                           | user command                                                   | none required       | —                                                | ACP `initialize` response (`protocolVersion`, `agentCapabilities`, `authMethods`)                     |

- **One table (ADR 0215).** `src/contracts/providers/agent-clis.ts` names each program with its provider, its
  runtime and its switch. `resources/runtimes.json` holds, by the same key, how it is installed, started and
  signed in to. The database checks the form of a kind and no list of names.
- Search the selected path exclusively if set. Otherwise use the sanitized inherited `PATH`
  and known directories. An explicit local `runtimes.detect` also reads the login shell's search
  path (Windows user registry `Path`) once per boot with a three-second limit, trying absolute
  entries before inherited paths (R2565). The background pass and the first session of a boot do
  the same when this machine has a detected CLI or a CLI login, so they cannot report an
  installation missing that an explicit detection finds (R4062). The login shell is
  the user's `SHELL` when it is an absolute path to an existing bash, zsh, fish, ksh, dash or sh.
  Any other value falls back to `/bin/bash`, or `/bin/sh` without it (R4067). Known directories include `~/.local/bin`, `~/.claude/local`,
  `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`, `~/.bun/bin`, `%APPDATA%\npm`,
  `%LOCALAPPDATA%\Programs`, and the folders of the vendors' installers and of pnpm, Yarn, Linuxbrew, WinGet
  and Scoop (`install/places.ts`, R5913). A host is searched in the same places.
- **The program gets the search path that found it (R5913).** An app that is started from the Dock has
  `/usr/bin:/bin:/usr/sbin:/sbin`. Koda found `claude` in the folder of Homebrew and could not run it: a CLI from
  npm starts with `#!/usr/bin/env node`, and `node` is in that same folder. So detection, the sign-in terminal, the
  installer and the session all get the directories that were searched as their `PATH`. Only absolute
  directories are in it.
- Each candidate: realpath, must be a regular executable file not inside the data dir and not
  inside the workspace folder (L26 `workspaceFolder`, where imported agent files land; storage6#6);
  a candidate that fails either test is never run; run the version command with the clean env
  (§5.8), 5 s timeout, stdout ≤ 64 KB.
- On Windows a candidate is an `.exe`. Failing that, it is the `.cmd` shim that npm writes for a
  global package, as `installCommand.win32` does. Koda reads the shim and starts what it names,
  either `node.exe` with the package's script or an `.exe` in the package. It never runs a batch
  file. The shim must match the npm format exactly and point inside its own `node_modules`. The
  shim, its target and Node pass the path tests above, and a change to any of them needs a new
  detection. Any other batch file is `runtime.not_executable` (R4064).
- At boot the Core binds the installation, subscription, policy and runtime ports to the run
  scheduler. A CLI launch needs the same active agent, credential, installation revision and
  workspace before and after the login check. Each turn uses the current enforcement view.
  A session-specific request verifies the active session and participant before reporting
  guarantees (R3249).
- The desktop and headless hosts supply an allowlisted environment for discovery. An embedded
  Core without that port cannot start a local CLI. The contract host supplies no ambient CLI
  access. An isolated test host may restrict search to its explicit path without reading the
  login shell, registry or vendor directories (R3248).
- When: 5 s after boot (background), when Providers or Labs opens, on `runtimes.detect`, and after
  a runtime process fails with ENOENT. Results cached in `runtime_installs`.
- A detection pass does not affect running turns while the installation is unchanged. The last
  verified result stays in force until the new one is stored. It lapses only when the executable is
  replaced or missing, or when its path or version is no longer accepted (R4060).
- **Installing and updating.** The CLI must be the vendor's own, unmodified, installed and owned by
  the user (ADR 0003 rule 1 and the Anthropic row: Koda drives "the user's installed official
  binary"). So Koda does not download, bundle or patch a CLI itself; instead
  `runtimes.openInstaller { kind, hostId? }` opens a Koda terminal on the chosen machine (local, or a
  host through L24b's PTY channel) with the vendor's documented install or update command from
  `runtimes.json` `installCommand[os]` typed at the prompt but not run, next to a link to the
  vendor's page. The user reviews it and presses Enter; the vendor's installer puts the binary where
  it always does; detection reruns when the terminal exits. A runtime without an `installCommand`
  for that OS (`runtime.no_installer`) shows only the link. The command is the vendor's own installer where there is one. The
  one of npm needs Node, which most people do not have (R5916).
- `resources/runtimes.json` (shipped with each Koda release) holds per runtime: `minVersion`,
  `maxTestedVersion`, `blocked` (bool), `disclosureVersion`, `bridgeTokenVia` (`file` \| `env`,
  §5.6), `mediation` (the mediation path verified for the pinned version, §5.6), `kodaSandbox`
  (per OS, §5.9.1), `oneShot` (§5.13), `fullAccessAckVersion` (§5.15), `installCommand` (per OS) and
  `isolatedHome` (§5.5).
- **Versions (R5910, R5911).** CLIs update themselves, often daily, so an upper limit is wrong the
  day after a release. No version above `minVersion` is refused, loses a permission mode or gets a
  label. `minVersion` is the first version that has what the adapter needs, measured on the real
  program, and not the newest one of the day. What a newer version took away is found by asking the
  program: the flags in `claude --help`, `codex app-server --help`, the protocol version of the
  Copilot SDK and of ACP. Without it the login offers only what stays safe (§5.9), or the start
  fails with a catalogued error. `maxTestedVersion` records what was last tried and only gates
  one-shot calls (§5.13). `blocked` is for a program that must not run at all.

  | Kind                               | `minVersion`                | What decides it (measured 2027-01-02)                                                                                                                          |
  | ---------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `claude-cli`                       | 2.1.295                     | The first version whose help lists `--permission-prompt-tool`, and the first one with `onFailure: block` for hooks. 2.1.251 has neither.                       |
  | `codex`                            | 0.160.0                     | `initialize`, `account/read`, `model/list` and `thread/start` answer, and the generated types of the approval requests are the same as in 0.178.0 and 0.180.0. |
  | `copilot`                          | 1.0.115                     | The SDK speaks protocol 4. 1.0.112 answers with protocol 3 and the SDK refuses it; 1.0.115 and later work.                                                     |
  | `minimax`                          | 0.9.0                       | The first version that answers `initialize`. 0.7.0 and 0.8.2 do not.                                                                                           |
  | `kimi`, `qwen`, `vibe`, `opencode` | 2.0.1, 0.26.2, 3.0.0, 2.0.0 | The oldest versions that were tried. Their modes are the ones of §5.7.                                                                                         |
  | `antigravity`                      | 1.6.2                       | The only version that was tried.                                                                                                                               |
  | `grok`                             | none                        | Any version. Without the mode of §5.7 it starts no session.                                                                                                    |

- `setPath` rejects an unsupported version with `runtime.version_unsupported` before
  replacing the selected path or its cached capabilities. Automatic detection still reports
  an installed binary below the minimum with `supported = false` (R3941).
- **On hosts** detection runs over SSH as part of L24b §5.8's probe: for each kind, `command -v` in
  the login shell's `PATH`, then the version command, with the same timeouts; results land in
  `runtime_installs` under that `host_id` (§5.14.4).

### 5.4 Auth probe (installed ≠ signed in)

| Runtime             | Probe (in order; first conclusive wins)                                                                         | Never                                                                                             |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `claude-cli`        | `claude auth status` exit and structured login state. An inconclusive probe never initiates billable inference. | read `~/.claude/.credentials.json`, the keychain item, or call Anthropic endpoints with its token |
| `codex`             | `account/read` on a short-lived `codex app-server` (no model call)                                              | read `auth.json`                                                                                  |
| `copilot`           | SDK auth status call                                                                                            | read the CLI's token store                                                                        |
| ACP programs, `acp` | ACP `initialize`; if `authMethods` is non-empty, `session/new` on a temp dir and observe `auth_required`        | invoke an auth method other than the ones in §5.11                                                |

- A program over ACP needs no `authMethods` to be signed out: MiniMax Code names none and answers
  `session/new` with `-32000`. That code decides, and never the text with it (R5912).
- A nonzero Claude CLI status means signed out even when standard output contains a
  positive login record. Discard that record and its model list on every platform (R3283).
- Runs on credential creation, on "Test connection", on the first session per boot per credential,
  when a missing installation returns (§4.2, R4062),
  and after any `runtime.error` with an auth code. Result cached 24 h. A model call made by a probe
  goes to the ledger with purpose `probe` (L21).
- Report `provider.cli_signed_out` when Claude’s last main assistant response carries
  `authentication_failed` and the terminal result confirms failure. Ignore subagent errors,
  free text and attempts that subsequently succeed (R3944).
- The other runtimes report it from these structured codes and never from message text (R4065).
  Codex: a failed turn whose terminal error is `unauthorized`, under the same rules as
  `usageLimitExceeded` (§3.2). Copilot: a main `session.error` with `errorType` `authentication`.
  ACP: error `-32000` ("Authentication required") from `session/new`, `session/load` or
  `session/prompt`. The Copilot and ACP codes are declared in the pinned SDKs. The Codex code has
  not been observed against a real app-server. An unknown code stays `runtime.protocol_error`.
- An auth failure during a real session moves the credential to `signed-out` (L04 §4.1), raises an
  inbox item "Sign in to {CLI} again", and triggers fallback (L04 §5.9); with no fallback the run is
  `held(runtime-unavailable)` (L06 §4.2).

### 5.5 Multi-account through isolated config dirs

- A `cli` credential's `config_dir` is `<dataDir>/runtimes/<runtime>/<crd_id>/` (mode 0700, L02
  §5.1), passed as `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, or the Copilot SDK config-dir option.
  `config_dir = null` is the CLI's default login, labelled "System login"; at most one per program, so a person can
  use the logins of Kimi Code and of Grok Build at the same time although both speak ACP (R5912).
- **Programs over ACP** get no config-dir variable, so an isolated
  account uses an **isolated home**: the credential's dir is passed as `HOME`, `XDG_CONFIG_HOME`,
  `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` (Windows: `USERPROFILE`, `APPDATA`,
  `LOCALAPPDATA`) on that child only. Every CLI that keeps its login under the home directory then
  keeps a separate login there. `runtimes.json` `isolatedHome` records, per runtime, `verified`
  (the M6 spike confirmed it) or `unverified`; "Add account" is offered for both, and for
  `unverified` the dialog says "Koda can't confirm this agent keeps separate sign-ins; check the
  account after signing in". After sign-in the probe's `account` is compared with the system
  login's: equal accounts on both show "This is the same account as your system login" so the user
  notices when isolation did not take.
- **Sign-in** (`runtimes.signIn`) opens a Koda terminal through L20's internal port
  `terminals.spawnForSignIn({ argv, env, cwd, hostId })` (not an RPC; L20 §3.2), running the CLI's
  own login command (`login` in `runtimes.json`: `claude auth login`, `codex login`, `copilot login`, the ACP agent's
  `authMethods` terminal command) with `env` = the runtime's config-home variable or isolated home
  (L03 §5.5 sign-in terminal) on the credential's machine (§5.14.6 for hosts); the user signs in in
  the vendor's UI; when the PTY exits 0, Koda probes. Koda never sees the token.
  The new probe supersedes any in-flight test of that credential. A late result from before
  sign-in cannot overwrite the new account state (R3943).
  On Windows, keep canonical system names such as `ProgramFiles(x86)` intact on the PTY
  transport. The sign-in command still uses the credential’s isolated home (R3948).
- For generic ACP, advertise terminal authentication. Run only the reviewed executable and
  argument prefix with a terminal method's login arguments. Reject environment changes, unknown
  arguments, personal Google login and methods requiring the client to call `authenticate`. The ban on the Google
  login holds for agents that the user adds; Antigravity is Google's own way for its plan (ADR 0003).
  A reviewed Gemini key remains confined to the account probe or agent process (R2566).
- An isolated dir starts empty: no user hooks, MCP servers or settings from the user's normal CLI
  config load, which is what makes Koda's mediation in §5.9 complete. The system login loads the
  user's own CLI config (including MCP servers the user configured there), and the UI says so ("Your
  CLI settings, hooks and MCP servers also apply").
- Removing a credential deletes its config dir after confirmation (the vendor session in it is lost).
  Removing the credential or its connection holds the runs that use it and stops every session
  process signed in to it. The directory is deleted once those processes exit, or after 5 s if one
  does not. A login that becomes `signed-out` also stops its idle processes, so the next sign-in
  never reuses a process that holds the ended login (R4063).

### 5.6 External runtime adapters

The engine owns durable session state. Each adapter confirms the process and the external ID
before dispatch, checks current authority again on reuse and drains protocol output separately
from diagnostic output. See [ADR 0143](../../adr/0143-runtime-processes.md) and the
[verified prompt file option](../../research/runtimes/verification.md) (R2600–R2601).

Exercise Codex and Copilot from the desktop client through discovery, the CLI account
probe, model selection and two queued turns (R3760). Each turn reaches the selected
child once, delivers its own reply and records the reported usage against the selected
credential. Disabling the runtime blocks the next send before enqueue. Check that
shutdown retires the live process. These checks use scripted peers and isolated homes.
Windows discovery requires an executable or an npm shim (§5.3), so the POSIX launcher cases run
on macOS and Linux. The supervised protocol tests start Node directly on all platforms.
The Copilot probe and the desktop protocol checks share the same scripted
model list. Verify the reported effort levels and default in a probe that
refuses session creation (R3298).

**The `koda` bridge** (all external runtimes). A loopback MCP server run by the Core, one per CLI
process, exposing: `approve` (the permission-prompt tool), Koda tools the agent may use (`ask_user`,
`render`, `remember`, …; L08), and the user's MCP tools relayed by L15 with L15's consent hashes,
secrets and per-call logging kept in the Core. It is the **only** MCP server a CLI runtime is given
(R7). The bridge authenticates every request with a 256-bit per-process token. The token reaches the
CLI by a 0600 file in the run temp dir or by an environment variable set only on that child process,
per `runtimes.json` `bridgeTokenVia` (verified per pinned CLI version in the M6 spike); never in
argv, never in a file inside the CLI's config dir.

**Bridge transport (R2644).** The local HTTP endpoint is `/mcp` and the Claude
hook endpoint is `/pre-tool-use`. Only direct local HTTP uses the per-process
bearer header. A helper endpoint uses a private socket or numeric loopback port.
Prepare an endpoint before spawning a process. Bind it to the positive OS PID once known.
Before the first turn, permit metadata discovery only for one unambiguous active run of
the same session, agent, host and runtime. No request can execute before the engine grants
that process its turn. Reuse the endpoint across turns of that process only. Release the
endpoint on failed spawn, rejected negotiation, exit or shutdown. Resume after exit creates
a fresh endpoint even if the OS reassigns the PID (R3132).
Each helper request uses a fresh connection. Send the §5.14.2 client nonce in
`POST /challenge`, verify the returned proof, and complete `POST /proof` on
that same connection before sending any tool data. Encode nonces and proofs
as unpadded base64url, the two absent metadata lengths as four zero bytes
each, and the single operation counter as unsigned big-endian 64-bit one.
Close after the response. A helper fails closed on a socket change or a
missing response MAC. The token file and child environment encode the process
identifier and the 32-byte key separated by a dot, with the key in base64url.
The helper receives only transport options and an optional private file path
as arguments. Its MCP mode exchanges one JSON-RPC message per line.

The Claude hook can defer a call to the permission-prompt tool. Match the same process,
turn, call identifier, input, resolved targets and policy decision. Consume this deferred
request at most once. An entry that the CLI never comes back for gives way after 256 others.
Evaluate the actual Koda MCP call in L08, including any approval,
after verifying that the exact tool is exposed. A permission check of the transport alone
never dispatches a tool (R3133), and it passes in the hook and in the prompt alike, because the
call itself meets Koda's decision (R5850). A requested idle compaction reports its completion to the
owning process even without a live turn. Ignore unsolicited or repeated acknowledgements.

Keep the local bridge and launch files in private directories under the Core's temporary
directory, outside the roots granted to file tools. Create the configuration files with
exclusive handles and check the directory and file identities before writes and removal.
Compare full-width device and file indices and the creation timestamp. A missing
file index or a changed identity never authorizes cleanup of a replacement (R3276). After a process exits, wait for
private file cleanup before resuming the session or confirming disposal (R3137).

The local bridge accepts the configured transport for the installed version. An unavailable
verified helper or an incompatible hook fails before launch. A one-shot launch carries no
bridge. Bind every operation to the engine's original session and turn objects, the live
process and the persisted run. On loss of authority, stop pending work and close only its
own requests. Keep mediated call identifiers in memory until the engine drains the turn,
so reported tool events do not create a second execution record (R3134). The bridge reads the
CLI's own identifier of a tool call from `_meta` (`callId` of Codex, `claudecode/toolUseId` of Claude
Code), so the row of the CLI and the row of Koda are one. One identifier can ask for more than one
permission, such as a command that runs again without its sandbox. Each one is a decision of its
own, and all of them end when the CLI reports the call finished (R5856).

Route ACP file requests to the scoped file tools and terminal requests to the shell and
job tools. Only a terminal created by this turn is addressable. Preserve argument
boundaries and the untrusted envelope when limiting output. Release outstanding jobs at
turn close. Recheck ownership after waiting for output or exit. A confirmed release retires
the terminal, including reads already in progress (R3140). A successful create returns the
identifier of the background job recorded for the approved step in that session (R3274).
The shell and its execution policy must agree on the target platform. A tool approval
does not override a disabled local execution target (L09 §5.10, R3277).
Route supported client questions through the session's input service. Decline
sensitive or invalid questions and bind answers to the original request (R3135).
Check the original field identifiers and headers for credential requests before mapping
them to internal form fields. The same check still applies to the displayed form (R3139).

**Mediation path** (`runtime_sessions.mediation`). How Koda sees each tool call before it runs:

| Runtime      | Mediation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-cli` | 1. `http-hook`: a `PreToolUse` hook of HTTP type posting to the bridge, if the pinned version supports HTTP hooks (`features_json.httpHooks`, confirmed by the M6 spike). 2. `helper`: otherwise, a per-platform single-file `koda-hook` executable built and signed by L29 (no Node needed: the `RunAsNode` fuse is off and a native `claude` install guarantees no Node on `PATH`). Both return `allow` / `deny` / `ask`; `ask` falls through to `--permission-prompt-tool mcp__koda__approve`. 3. `none`: neither path, or `--permission-prompt-tool` not detected. |
| `codex`      | `handler`: the app-server's approval requests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `copilot`    | `handler`: the SDK `onPermissionRequest` handler                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `acp`        | `acp`: `session/request_permission` (only for calls the agent chooses to send there)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

A Claude installation that supports permission prompts uses
the helper for file-based bridge authentication. Direct HTTP requires
the environment transport. The same registry entry drives both the
reported enforcement and launch. An absent prompt tool selects `none` (R2398). How new the program
is does not matter: what its own help lists decides (R5910).

**Helper delivery (R3430).** Open only a canonical, private, single-link
token file. Recheck its identity across the read. A file argument precludes
environment fallback. Verify a hook decision or the JSON-RPC reply for
the original request ID before writing a single line to stdout. Lines never mix: the next one
starts when the one before it is out. Allow ten seconds
for output delivery after the reply, separately from the wait for a human decision.
On failure, never send a second decision or retry a call. Return a deny
decision for hook errors, or exit 2 if stdout itself fails. Diagnostics and bearer material never
enter either stream.

**Calls side by side (R5851).** The MCP helper serves the CLI for as long as the CLI runs, and one
call never ends or holds back another. It carries every call on its own connection, so a call that
waits for the person does not delay `approve` or the next tool. A call that fails is answered with
JSON-RPC error `-32603` and the text `runtime.hook_unreachable`, and the helper goes on. When the CLI
gives a call up (`notifications/cancelled`), the helper closes the connection of that call, the Core
stops the call, and nothing is answered. In the Core a waiting run starts the next call of its CLI as
well (L06 §4.1). No other notice gets an answer. The bridge answers a method that it does not serve with
`-32601`. The helper exits 1 only for a line that is no JSON-RPC message, for one over the size
limit, or when stdout is gone.

**What the model reads (R5854).** A tool call over the bridge answers with the text that a native
agent would read, for every outcome: the result, or `Error <code>: <detail>` with MCP `isError`. So a
refusal of the person, a rule, a time limit and a missing file are four different answers. A call
that the CLI asks Koda to approve and that is refused says that the person, or a rule they set, said
no. Before, every one of them read `runtime.blocked_by_policy`, and the agent told the person about
a refusal that nobody had made.

**One gate (R5850, [ADR 0209](../../adr/0209-one-gate-for-the-bridge.md)).** Koda decides about each
call of its bridge when the call arrives, and asks the person when a rule or the mode says so. A
second question in the CLI adds nothing, and where the CLI cannot ask it refuses the call and tells
the model that the person said no. So each CLI lets the server `koda` through: Codex by
`default_tools_approval_mode: "approve"` on that server, Claude Code by the `allow` of the hook,
Copilot by the permission handler. ACP has no field that names the server of a call, so an agent
that asks for its MCP calls can ask about one of Koda's, and the person may see two questions.

**No time limit of a CLI (R5853).** A call may wait for the person longer than any limit that a CLI
has by default: 300 s in Codex, 30 min without a sign of life in Claude Code. After it the CLI tells
the model that the tool failed, and the answer of the person reaches nobody. The `koda` entry
therefore allows 86 500 s in each CLI (`tool_timeout_sec`, `timeout`), just over a day and above the
longest expiry of an approval. Koda's own limits end a call (L08 §5.6).

**What the CLI lists (R5858).** `tools/list` has every tool that the turn exposes, without
`tool_search`. A CLI reads the list once and puts long lists behind a search of its own, so what
Koda's `tool_search` loads into a session would never reach it.

**Local launch (R3431).** Resolve the executable in the host at launch
([ADR 0167](../../adr/0167-local-runtime-helper.md)). Pass its fixed prefix
followed by `pre-tool-use` or `mcp`, then the transport arguments above.
Each physical start, including a resume after exit, rechecks the installed helper before
creating the bridge or launching a child (R3263). A missing or invalid helper leaves file-based
mediation unavailable.
Use only the verified local command, never a search in the CLI working
directory. The launcher must block the call if the hook cannot start.

A runtime whose mediation resolves to `none` cannot honour `ask` or `auto-edit` (no call reaches
Koda before it runs), so it offers `plan` (the CLI's own plan mode) and `full-access` behind the
acknowledgement of §5.15, and says why for the two it disables (§5.7 rule 2).

**`claude-cli`** (drives the user's official `claude` binary; never the Agent SDK with subscription
credentials):

- Spawn: `claude -p --input-format stream-json --output-format stream-json --verbose
--include-partial-messages --model <slug|alias> [--effort <level>] --permission-mode <§5.7>
--permission-prompt-tool mcp__koda__approve --mcp-config <file> --strict-mcp-config --settings
<file> --append-system-prompt-file <file> [--resume <uuid> | --session-id <uuid>]`, cwd = session cwd.
  All three files are written to the run temp dir (0600).
- `--mcp-config` contains only the `koda` bridge. `--strict-mcp-config` keeps any other MCP config
  out when an isolated dir is used.
- `--settings` sets the `PreToolUse` hook for every tool (`matcher: "*"`) using the mediation path
  above. The file-backed helper uses the same executable and prefix as the MCP server,
  with the `pre-tool-use` subcommand in a separate argument vector. Use the
  [exec form](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form) introduced in
  [2.1.139](https://code.claude.com/docs/en/changelog#2-1-139), available at the tested
  registry pin. No shell interprets paths. A failed hook blocks the tool (R3254).
- Models and efforts: the probe of a signed-in login starts `claude -p --input-format stream-json
--output-format stream-json --verbose --safe-mode --strict-mcp-config --tools ""
--no-session-persistence` and sends one control request, `initialize`. The answer lists `models[]`
  with `value`, `supportsEffort` and `supportedEffortLevels`; `default` is another name for one of
  them and is left out. No message is sent, so nothing is inferred or billed, and `--safe-mode`
  keeps the hooks and plugins of the user out of it. These become the runtime profile
  (`profile_source = runtime`). A version that does not answer, or answers in another way, keeps its
  login: its models are then `opus`, `sonnet` and `haiku`, with the levels of the rule for Claude in
  L04 §5.6 (R5860). The model is confirmed by `system/init.model`. If `--effort` is detected, the
  level goes there by name (`cli` native effort); otherwise nothing is passed.
- Questions: `AskUserQuestion` comes through the permission prompt. Koda shows the questions as a form
  and gives the answers back in `updatedInput.answers`, as the
  [documentation](https://code.claude.com/docs/en/agent-sdk/user-input) has it (read 2027-01-02). Without an answer the
  prompt is denied with the text that nobody answered (R5856).
- Steering: a steer is written as a new user message on stdin (`steer = 'native'` if the CLI
  accepts input mid-turn per detected features, else `'queue'`). A CLI that has closed its stdin
  is stopped, and the turn ends with `runtime.process_exited` (L08 §5.7, R4048).
- Usage: `result.usage`, `result.modelUsage` and `result.total_cost_usd` (API-equivalent) → one
  `usage.reported` per model in `modelUsage` (`reportKind = 'per-turn'`, `reportSeq` 0, 1, …),
  `source = subscription`, `cost_source = runtime`.
- Compact: sends `/compact` as a user message; reports `compact_boundary`.

**`codex`** (`codex app-server`, JSON-RPC 2.0 over stdio):

- After `initialize`, send the model, working directory, instructions and §5.7 policy
  pair on both `thread/start` and `thread/resume`. A resume also sends the stored
  `threadId`. Before `turn/start { input, effort }`, verify the returned thread identity,
  `approvalPolicy` and `sandbox.type` (R3761). In `ask`, request `untrusted` and
  `workspace-write` and require `untrusted` and `workspaceWrite` in the reply.
  A mismatch blocks dispatch. Use `turn/interrupt` for cancellation.
- Codex reads an error, and a method that its client does not know, as a refusal of the person. So
  every question has an answer of its own (R5856, checked against the schemas of 0.178.0 and
  0.180.0, which `codex app-server generate-ts` writes):

  | Server request                                                                                           | Answer                                                                      |
  | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
  | `item/commandExecution/requestApproval`                                                                  | L09, as `execute`, or as `network` for the host in `networkApprovalContext` |
  | `item/fileChange/requestApproval`                                                                        | L09, as `write`                                                             |
  | `item/permissions/requestApproval`                                                                       | L09; the permissions that were asked for, for this turn, or none            |
  | `mcpServer/elicitation/request` with `_meta.codex_approval_kind = "mcp_tool_call"`                       | L09, about the tool of that server: `accept` or `decline`                   |
  | `mcpServer/elicitation/request` with a form                                                              | the session's input service; a link is declined                             |
  | `item/tool/requestUserInput`                                                                             | the session's input service; no answers when the person gives none          |
  | `item/tool/call`                                                                                         | `success: false` with a text, because Koda registers no tool of that kind   |
  | `account/chatgptAuthTokens/refresh`, `attestation/generate`, `applyPatchApproval`, `execCommandApproval` | `-32601`; Codex sends them only to a client that opts in to them            |

- Helpers that Codex starts for a turn (`spawn_agent`) run in threads of their own. Koda learns them
  from `thread/started`, `turn/started.rootTurnId` and `subAgentActivity`, answers what they ask,
  shows their calls and counts their tokens. Their words are for the model and are not shown.
  `serverRequest/resolved` closes a question that Codex gave up.
- A message that Codex sends whole, without deltas, is shown like any other, and two messages have a
  blank line between them (R5857).
- A command or file change is answered with `accept` or `decline` only. Koda never answers
  `acceptForSession`: "Always
  allow" creates only the L09 rule (L09 §5.8), which answers the next identical request without a
  prompt, so every later request still reaches `Guardrails.decide` and a tighter mode, a deleted
  rule, a taint ask or a first-use ask applies to it (core6#7).
- Models and efforts: `model/list` → `supportedReasoningEfforts`, `defaultReasoningEffort` become
  the runtime profile (`profile_source = runtime`). `ultra` is one of them and goes to `turn/start`
  as `effort` like any other. Codex also lists `persistent` for one model, a way of working that goes
  on for hours without a message. It is no amount of thought and is not offered
  ([ADR 0210](../../adr/0210-ultra-is-a-level.md)). A level that Koda does not know is left out and
  the model stays (R5863).
- Usage: `thread/tokenUsage/updated` (per-turn last and total; the adapter forwards the per-turn
  values with `reportKind = 'per-turn'`, or the totals with `reportKind = 'cumulative'` and
  `threadRef` = the codex thread id when no per-turn values are present, L21 §5.2); windows from rate-limit notifications (L04 §5.11). MCP: Koda
  adds the `koda` bridge alone. Codex merges that entry with the servers in the person's own
  `config.toml`, and no option removes them. Codex asks before it calls one of their tools, and L09
  answers as for any tool that Koda does not know.
- Sign in with ChatGPT is the CLI's own flow (`codex login` or `account/login/start`); Koda only
  opens the URL the CLI returns.

**`copilot`** (`@microsoft/copilot-sdk` over an authenticated loopback connection to the user's supervised `copilot` CLI in server mode, R2602):

- `createSession({ model, workingDirectory, mcpServers: [koda bridge], systemMessage: append })`,
  `send`, `abort`; the SDK `onPermissionRequest` handler is answered by L09 for every request kind
  (shell, write, read, url, mcp). A refusal is `reject` with the reason, so the model does not read
  that nobody was there to ask. An error of a helper of Copilot does not end the turn.
- Models from `listModels()`; effort only if the model entry reports supported reasoning efforts.
- Auth is the SDK's GitHub device flow or the CLI's existing login.

Pin the SDK at 2.0.15, omit its optional platform runtimes, and supply the selected
user CLI explicitly. The SDK is not proof of a local binary, an account or a supported
model. See [ADR 0136](../../adr/0136-terminal-and-adapter-dependencies.md) (R2352).

**`acp`** (generic; `@agentclientprotocol/sdk` 2.15.0, client side):

- `initialize` advertising client capabilities `fs.readTextFile`, `fs.writeTextFile`, `terminal`
  (all implemented by Koda through L08 with L09 checks); `session/new { cwd, mcpServers: [koda
bridge] }` or `session/load`; `session/prompt`; `session/cancel`.
- Report resume support only for a successful probe of the same credential and installation
  revision with `agentCapabilities.loadSession = true`. Recheck it on the next process before
  loading the saved external ID (R3945).
- `session/update` kinds map per §3.2; `session/request_permission` → L09 → the chosen option id
  `allow_once` or `reject_once`; Koda never picks `allow_always` (or `reject_always`), for the
  reason given for `codex` above (core6#7).
- Models, modes and effort from session config options (categories `model`, `mode`,
  `thought_level`) or the older `models`/`modes` fields; set with the matching setter.
  Read flat and grouped choices. Ignore unrelated switches and accept a null option list.
  Record the offered reasoning levels that Koda supports
  and use the selected level as the default when available (R3946).
  The probe and the session read the options the same way. An option without a `type` is a select,
  a select with a null list has no choices, and an option of another category is not checked. After
  the last setter the reported model must be the requested one, or the session does not start
  (R4066).

**Programs of vendors over ACP** (R5912, ADR 0215): the same adapter, started with `args` of `runtimes.json`.
Credential kind `cli`, runtime `acp`, the brand of the table in §5.3. `session` there says what makes the program
ask before it acts: `modes` (§5.7), `options` and `meta` of the session, and variables in `env`. The adapter sets them
before the first prompt and, where the program reports the value, compares it. A program that does not take them starts no session
(`runtime.blocked_by_policy`).

- A request for permission is an update of a call. What the call said before (kind, command, paths) belongs to
  the request. Kimi Code writes the command only there.
- The path of a change is read from `locations`, from `path` or from `file_path`. Without one the request is refused.
- An answer "always" of the program is never chosen: Koda answers once, each time.
- The slug of a model is the value of the program's option and can contain `/`, `#` or `$`. Its `name` is what people
  see (R5914).

**Desktop verification over ACP** (R3790). Exercise the installed command through the
validating desktop client with a local protocol peer. The login probe uses a temporary
working directory and no MCP server. The live session receives only the Koda bridge.
Select a model other than the peer's default, verify both successive prompts and replies,
and match each run and subscription entry to the session's credential. When the peer
reports no token counts, retain the missing-usage marker. Clearing the session must
retire its process. The generic peer uses Node directly. The Grok test uses a POSIX
launcher for `grok --version` and `grok agent stdio`. A real Grok installation, the Windows
Grok executable and vendor sign-in remain manual checks. A simulated terminal host
checks each login command and the new probe after a successful exit.

The [headless contract](../../../test/contract/m6-acp.ts) also runs the generic
peer through dev attach in a temporary home. Confirm that no peer runs before
trust and disclosure. After opt-in, match both the automatic and explicit
probe to the isolated login and verify its two model choices. The local
protocol exercise uses no vendor account (R3317). Bind an agent to the
selected model. The real Core and the mock must reject a missing session
and an incomplete row set. Record a complete acknowledgement, observe that
it applies, then revoke it and check that consent is needed again. No CLI turn
starts while the acknowledgement is active (R3320).

**ACP authority during a turn** (R3791). Only a reviewed command may probe an
isolated credential. Offer terminal login only for a supported method with allowed
arguments and no environment overrides. Never authenticate over the protocol pipes.
A permission request for a different session is cancelled. Recheck the exact reviewed
launch when answering a pending request. If its arguments have changed, reject the
call even after the user selected a one-time approval. Losing authority also terminates
the process. The file scan stays pending for recovery on the original roots (L09 §5.10).
A new turn requires fresh trust.

**Lifecycle hooks.** On every process start the adapter emits `runtime.process_started` (L12
materialises skills in `cwd`; for an external-instruction run only the skills L12 §3.3 allows,
§5.16); on exit, `runtime.process_exited` (L12 releases them). Idempotency keys (L06 §5.12) are
never forwarded to tools that an external runtime executes itself.
The working root must match the policy root exactly before launch. On Windows, convert the
verified working and write roots to native separators, then exclude the run’s temporary directory
from the roots monitored for CLI writes (R3949).

**Taint marks for CLI writes** (agents6#2; L09 §5.15 effect 5 owns the rule). When a mediated
write or edit request of a tainted run is allowed (`claude-cli` `Write`/`Edit`/`MultiEdit`/
`NotebookEdit`, `codex` file change, Copilot `write`, ACP `fs/writeTextFile` and `edit` kinds), the
adapter, after the runtime reports the call finished, reads the file's sha256 through the session's
`Workspace` and calls L09's marking port `Taint.markFile(realpath, sha256, runId, hostId?)` (L09
§3.2) with the realpath of the request's path, that hash, the run and, on a host, the host id. Files the
CLI writes with no mediated call are marked by L14's CLI-runtime scan (L14 §5.6), which calls the
same port; files written elsewhere with no mediated call are L09 §5.15's stated residual.

### 5.7 Permission-mode mapping

Koda modes come from L09. "Disabled" means the mode is greyed in the UI for that session with the
reason; it is never a mode the runtime could honour and Koda withholds.

| Koda mode     | `claude-cli`                                                                                                       | `codex` (approvalPolicy · sandbox) | `copilot`                                      | `acp` generic / Grok                                                                                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan`        | `plan`                                                                                                             | `on-request` · `read-only`         | handler denies write/shell                     | agent mode named `plan` if offered; otherwise the agent's default mode with Koda answering every `request_permission` for a non-read kind with `reject_once`, labelled "plan enforced only for calls the agent asks about" (§5.9) |
| `ask`         | `default` + hook `ask` for every non-read class                                                                    | `untrusted` · `workspace-write`    | handler asks for every request                 | agent default mode; Koda answers every `request_permission` by asking                                                                                                                                                             |
| `auto-edit`   | `acceptEdits` + hook asks for `execute`/`network`/`send`…                                                          | `on-request` · `workspace-write`   | handler allows `write` in scope, asks the rest | agent mode named `acceptEdits`/`auto` if offered; otherwise the default mode with Koda allowing `edit` kinds in scope and asking the rest                                                                                         |
| `full-access` | `acceptEdits` + hook allows everything L09 does not hard-deny; with mediation `none`: `bypassPermissions` (rule 2) | `on-request` · `workspace-write`   | handler allows all not hard-denied             | the agent's most permissive mode that is not a bypass mode, with Koda answering every `request_permission` L09 allows with `allow_once`                                                                                           |

**Programs of vendors over ACP (R5912).** The mode of each was chosen by running the real program
([measurements](../../research/runtimes/vendor-clis.md#what-the-real-programs-did)). Every Koda mode except `plan` uses the
mode that asks most, and Koda's guardrails answer. A mode that is not in this table is not offered for that program.

| Program       | `ask`, `auto-edit`, `full-access` | `plan`   | Also set                                                           |
| ------------- | --------------------------------- | -------- | ------------------------------------------------------------------ |
| `antigravity` | `default`                         | `plan`   |                                                                    |
| `grok`        | no mode: it has none              | as `acp` | `_meta` `yoloMode: false`, `autoMode: false`                       |
| `vibe`        | `ask`                             | `ask`    | in `plan` Koda refuses each change that it asks for                |
| `kimi`        | `default`                         | `plan`   |                                                                    |
| `qwen`        | `default`                         | `plan`   |                                                                    |
| `minimax`     | `default`, without `ask`          | `plan`   | option `permissionMode` `default`; it changes files without asking |
| `opencode`    | `build`                           | `plan`   | rules "ask for everything" in `OPENCODE_CONFIG_CONTENT`            |

For an agent that the user added, a mode named `auto` is used only for `full-access`: the name promises nothing, and
in four of seven programs it means that nothing is asked.

Additional rules, applied in this order:

1. **`full-access` is offered for every runtime (R63).** Where the session's `unenforced_json`
   is empty (no counted row of §5.9's letters table is weaker than `O` for its runtime, drive and
   OS), it needs nothing more than for the native runtime. Where it is not (Koda cannot mediate or
   sandbox that part), it needs the per-runtime
   acknowledgement of §5.15; until then L09 caps the session at `auto-edit` (L09 §5.1) and the menu
   item opens the acknowledgement. The M6 spike stays the source of the matrix values
   (`kodaSandbox`, `mediation`), so the acknowledgement names exactly what is unenforced for the
   pinned version on that OS.
2. **Mediation `none`** (§5.6; for example a `claude` without HTTP hooks or
   `--permission-prompt-tool`, or an agentless host that refuses remote forwarding, §5.14.2): `ask`
   and `auto-edit` are disabled ("Koda can't see this agent's actions before they run"); `plan` and
   `full-access` are offered. Because no hook can answer, `full-access` there passes the CLI's own
   bypass mode (`claude-cli`: `--permission-mode bypassPermissions`), and the acknowledgement lists
   every row of the mediation-`none` column of §5.9 that §5.15 item 1 counts (`approval`, `scope`,
   `denylist`, `egress`, `taint`: N; `koda_sandbox` and `cli_sandbox` when N; `mcp`: N on a
   forward-refused host); `loops`, `budgets` and `kill` (A) and `redaction` (N) are shown in the
   popover and need no acknowledgement (§5.9 letters table). This is the only
   case Koda passes a bypass mode. Caps on such a session follow §4.4's single rule (`plan`, applied
   by interrupt and restart with resume); R72 replaces the earlier "plan only" wording.
3. Unattended runs (L09 §5.14) are capped at `auto-edit` on `claude-cli` and `copilot`, and at
   `ask` on `codex` and `acp` runtimes (core3#9): Codex's `auto-edit` (`on-request ·
workspace-write`) runs in-sandbox commands with no callback (§5.9 "Per-tool approval" N), which
   L09 §5.14 and §5.2 step 14 forbid for these runs. **With a person there, taint caps less
   (R5844).** An acknowledged `full-access` stays what it is in a tainted session, as on the native
   runtime (L09 §5.2 step 14): the person accepted that taint is not enforced there. `auto-edit` on
   `codex` and `acp` is still started as `ask` once the session is tainted, so that each command
   reaches Koda. Only the process is started lower. The mode of the run stays `auto-edit`
   (`CliTarget.decides`), and Koda answers with it, so an edit in scope is allowed without a question.
   The same holds for an unattended run. A session that becomes tainted in the middle of a turn keeps its process and its
   callbacks for that turn, and each request is decided with what was read. A `codex` session is
   restarted on the `untrusted` policy at the next turn (`thread/resume` with the new
   `approvalPolicy`, or a new thread with a handoff when resume is not supported). L09 applies this
   cap and does not define a different one. A session with
   mediation `none` has no mode between `plan` and `full-access`, so by §4.4's rule an unattended,
   device-started or tainted-at-start run on it runs in `plan`, a session that becomes tainted
   mid-run is restarted in `plan` before its next turn, and the automation editor says so when such
   an agent is chosen.
4. **External-instruction runs** (core6#2, guardrails6#2, sessions6#3): such a run on a CLI
   runtime follows §5.16 (its `cwd` and only root are the per-thread folder) and L09 §5.6.1's
   runtime rule: where the run's letters for `approval`, `scope` or `denylist` (§5.9 letters table,
   column "external") are `A` or `N`, the external event runs only when an entry of the agent's
   `external_runtime_acks` (L10 §2, §5.5) covers that runtime and target; `guardrails.enforcement`
   already returns the rows the dialog needs.

Apart from rule 2, Koda never passes `bypassPermissions`, `--dangerously-skip-permissions`,
`danger-full-access` or `--allow-all-tools`. In every other case `full-access` is delivered by
Koda's own mediation answering allow, which keeps L09's hard denies, budgets and audit in force —
except under rule 2 and for what Codex runs inside its own sandbox (`workspace-write`) without a
question, where that sandbox is the control and the `approval` row is `N` (§5.9 letters table), which
the acknowledgement names (core6#5). Codex gets `on-request` in `full-access` and not `never`: with
`never` it asks nobody, so it refuses by itself what its sandbox stops and each tool that needs a yes,
and the mode that allows the most does the least (R5850).

### 5.8 Child process environment

Every CLI is spawned without a shell, through the session's `Workspace.spawn` (L08 §5.7), with the
allow-listed environment of the "Agent CLI runtime" row of L03 §5.5 (the only list), plus the
config-dir variable or isolated home (§5.5), the bridge token variable when `bridgeTokenVia = env`,
and the env entries of the ACP agent definition (secret refs resolved at spawn).
Name policy (R2385) is shared with the mock through a parser-free contract module.
Compare reserved names across base, platform and consumer lists without regard
to case. Core checks the names and references again before starting the process.
Keep a separate redaction registration for each child process, including resumed processes
and agents sharing a session. Recheck authority without registering another child. Release only
that process’s registration on startup failure or exit (R3947).
For Copilot the supervisor also provides `COPILOT_CONNECTION_TOKEN` only to that child for
SDK authentication over loopback. This transport credential is independent of MCP (R2602).
Each account probe requests a fresh value from the same cryptographic UUID source that Core
injects into the runtime adapters. A retry on the same account must use the newly generated
value. Never log or persist it (R4004). Process group
(POSIX `detached: true`) or Job Object (Windows) per process; recorded in L06 `processes` (with
`host_id` on a host). On an agentless host the environment travels only in the stdin script of
L24b §5.6's streaming mode, never in argv or a file.

### 5.9 Enforcement matrix

This is the single matrix for CLI runtimes (core#1). L09 §5.18 references it; L09's
`guardrails.enforcement` returns these rows; the UI labels come from them.

Legend: **M** mediated by Koda before the action happens · **O** enforced by the CLI's own
OS-level sandbox, configured by Koda · **A** detected after the fact; Koda interrupts or kills ·
**N** not guaranteed.

| Guardrail (L09)                                      | native                                              | claude-cli (isolated dir)                                                          | codex                                                                                              | copilot                                                    | acp generic / Grok                                                    |
| ---------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Per-tool approval by risk class (`approval`)         | M                                                   | M (hook on every tool); with mediation `none` see the column below                 | M for commands and file changes the policy escalates; N for in-sandbox commands under `on-request` | M (permission handler on every request)                    | M only for calls the agent sends to `request_permission`; N otherwise |
| Directory scope for file tools (`scope`)             | M (realpath, symlink, TOCTOU checks)                | M for Read/Write/Edit/Glob/Grep inputs via hook; N for Bash side effects           | O for writes (workspace-write roots); N for reads                                                  | M for `read`/`write` requests; N for shell side effects    | M only via client `fs/*`; N otherwise                                 |
| File denylist, L09 §5.9 (`denylist`)                 | M                                                   | M for file tools; N for Bash                                                       | N for reads, O for writes outside roots                                                            | M for file requests; N for shell                           | M via client `fs/*` only                                              |
| CLI's own process sandbox (`cli_sandbox`)            | —                                                   | O when Claude Code's sandbox setting is on (Koda sets it in `--settings`)          | O (Seatbelt/Landlock)                                                                              | N                                                          | N                                                                     |
| Koda sandbox around the CLI, §5.9.1 (`koda_sandbox`) | M (sandbox-runtime where available, L09 §5.10)      | N (§5.9.1)                                                                         | N (§5.9.1)                                                                                         | N (§5.9.1)                                                 | N                                                                     |
| Network egress allow-list (`egress`)                 | M                                                   | M for WebFetch/WebSearch via hook domain check; N for Bash network                 | O on/off only (sandbox network off unless the agent has `network` grant)                           | M for `url` requests; N for shell                          | N                                                                     |
| Taint: sensitive action asks (`taint`)               | M                                                   | M (hook sees later calls; Koda sees tool results in the stream)                    | A (approvals only for escalations)                                                                 | M                                                          | N                                                                     |
| Loop limits (`loops`)                                | M                                                   | A (interrupt on the counted events)                                                | A                                                                                                  | A                                                          | A                                                                     |
| Budgets (`budgets`)                                  | M (checked before each call)                        | A → hard kill                                                                      | A → hard kill                                                                                      | A → hard kill                                              | A → hard kill, only if the agent reports usage; else N                |
| Secret redaction (`redaction`)                       | M (before storage and display; model input via L03) | display and storage only; N for what the CLI sends to its model                    | same                                                                                               | same                                                       | same                                                                  |
| Clean child env, L03 §5.5 (`env`)                    | M                                                   | M                                                                                  | M                                                                                                  | M                                                          | M                                                                     |
| MCP servers (`mcp`)                                  | M (L15, in the Core)                                | only the Koda bridge (`--strict-mcp-config`); N for servers the system login loads | only the Koda bridge; N for servers the system login loads                                         | only the Koda bridge; N for servers the system login loads | only the Koda bridge; N for servers the agent loads itself            |
| Kill switch, L09 §5.16 (`kill`)                      | M                                                   | A → hard kill                                                                      | A → hard kill                                                                                      | A → hard kill                                              | A → hard kill                                                         |

**Column variant `claude-cli`, mediation `none`** (R72, core4#8). Used instead of the `claude-cli`
column whenever the session's mediation is `none` (§5.7 rule 2); `unenforced_json` is computed from
this column only.

| Row                                                | Letter                                                                                                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval`, `scope`, `denylist`, `egress`, `taint` | N                                                                                                                                                     |
| `loops`                                            | A                                                                                                                                                     |
| `budgets`, `kill`                                  | A → hard kill (§5.9.3; on an agentless host also by the supervisor, §5.14.2)                                                                          |
| `mcp`                                              | N on a host with no bridge (sshd refuses forwarding, or no `koda-hook` for the platform, §5.14.2 items 4 and 6); otherwise as the `claude-cli` column |
| `cli_sandbox`, `koda_sandbox`, `redaction`, `env`  | as the `claude-cli` column                                                                                                                            |

The key in brackets is the row's stable id: `EnforcementRow.guardrail`, the entries of
`runtime_sessions.unenforced_json` and of an acknowledgement (§5.15), and the message keys
`runtime.guarantee.<key>.<letter>`. Columns hold the values for this machine; §5.14.5 states how a
host changes a column.

With the **system login** (no isolated dir) every M in the `claude-cli` and `codex` columns that
depends on config degrades to "M unless your own CLI config overrides it", and the UI says so.

Where neither the CLI's own sandbox nor Koda's is active, a command the agent runs can open Koda's
database and alter guardrail rows; the residual and its controls are L09 §7 and L03 (core#28).

**Letters table** (core6#5). The cells above are prose and some hold two parts ("M for file
tools; N for Bash"). The one-letter value every consumer uses — `EnforcementRow.level`,
`unenforced_json`, an acknowledgement's `rows_json`, `external_runtime_acks` (L10) — comes from this
table only, and is the cell's **weakest part** under §2.5's order (`M = O < A < N`). A mode is
named where the letter differs by mode; "external" is the letter for an external-instruction run
(capped at `ask`, or `plan` with mediation `none`; reads included, §5.16).

| Row            | `claude-cli` (hook or helper)                             | `claude-cli` mediation `none` | `codex`                                                                        | `copilot`                     | `acp` / Grok                         |
| -------------- | --------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------ | ----------------------------- | ------------------------------------ |
| `approval`     | M                                                         | N                             | `plan` O; `ask` M; `auto-edit` N; `full-access` N (as `auto-edit`); external M | M                             | N                                    |
| `scope`        | N (Bash)                                                  | N                             | N (reads)                                                                      | N (shell)                     | N                                    |
| `denylist`     | N (Bash)                                                  | N                             | N (reads)                                                                      | N (shell)                     | N                                    |
| `cli_sandbox`  | O                                                         | O                             | O                                                                              | N                             | N                                    |
| `koda_sandbox` | M when `kodaSandbox` is "yes" for the OS, else N (§5.9.1) | same                          | same                                                                           | same                          | N                                    |
| `egress`       | N (Bash)                                                  | N                             | O                                                                              | N (shell)                     | N                                    |
| `taint`        | M                                                         | N                             | A                                                                              | M                             | N                                    |
| `loops`        | A                                                         | A                             | A                                                                              | A                             | A                                    |
| `budgets`      | A                                                         | A                             | A                                                                              | A                             | A; N when the agent reports no usage |
| `redaction`    | N                                                         | N                             | N                                                                              | N                             | N                                    |
| `env`          | M                                                         | M                             | M                                                                              | M                             | M                                    |
| `mcp`          | M; N on a host with no bridge                             | M; N on a host with no bridge | M; N on a host with no bridge                                                  | M; N on a host with no bridge | N (servers the agent loads itself)   |
| `kill`         | A                                                         | A                             | A                                                                              | A                             | A                                    |

The native column is `M` in every row. With the system login, the rows the user's own CLI config
may override are `N` (note `own_config`, §5.15 item 1). A host changes letters only as §5.14.5
states. **Which rows need acknowledgement:** `unenforced_json` (§5.15) holds every row whose letter
is `N`, except `redaction`, and the `A` rows only among `approval`, `scope`, `denylist`, `egress`
and `taint` (the rows `full-access` changes). `loops`, `budgets`, `kill` and `redaction` are
labelled in the popover in every mode (their sentences say what Koda does: interrupt, hard kill
after the turn, redaction of display and storage only) and need no acknowledgement. The external
letters of `approval`, `scope` and `denylist` are what L09 §5.6.1 and L10 §5.5 compare with
`external_runtime_acks`; with these letters every CLI runtime needs that acknowledgement for its
external runs, and the native runtime never does. The M6 spike may move a cell only towards `M`,
through `runtimes.json`, and the table is regenerated from it.

**Guarantee level** stored per `(session, agent)`: `full` = native; `partial` = claude-cli, codex,
copilot; `minimal` = acp generic, Grok Build, and any runtime whose mediation is `none`.

#### 5.9.1 Koda sandbox around the CLI process

Decision: Koda puts no CLI into L09's process sandbox. A CLI starts a sandbox of its own, and whether
one works inside another (nested Seatbelt profiles, nested bubblewrap) needs a signed-in CLI of each
vendor on each system. That was never measured, so `kodaSandbox` in `runtimes.json` is empty for every
runtime, and the Core has no path for another value (R5650).

The row `koda_sandbox` of the matrix is therefore N for every CLI, here and on a host, and
`full-access` needs the acknowledgement of §5.15, which lists `koda_sandbox: N` (§5.7 rule 1). The
cells below that say "M when" describe what a later measurement may change. It comes with the code
that wraps a CLI and with a test on the system in question.

For the current launchers the permission callback describes an operation
executed by the CLI outside Koda's sandbox (R3270). Mark that fact in the
trusted adapter, including unknown tool kinds. A CLI's own confinement does
not establish Koda confinement. A tool relayed back to Koda for execution
uses the normal Koda policy path. See L09 §§5.7.3, 5.10.

#### 5.9.2 Tool kinds to risk classes

How each runtime's tool kinds become L00 §4.9 classes for L09's decision. Names are confirmed against
each pinned CLI version in the M6 spike; an unmapped kind is `[execute, write, network]`.

The tools of Claude Code without a class change only its own session, so no mode asks for them. `Agent`
starts a subagent in the same session, and each call of the subagent runs the same `PreToolUse` hook
(code.claude.com/docs/en/hooks.md, read 2027-01-02), so Koda decides about what it really does.

| Runtime      | Kind → classes                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-cli` | `Read`, `Glob`, `Grep`, `LS` → `read`; `Write`, `Edit`, `MultiEdit`, `NotebookEdit` → `write`; `Bash` → `execute`; `WebFetch`, `WebSearch` → `network`; `TodoWrite`, `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`, `TaskOutput`, `TaskStop`, `ToolSearch`, `Agent`, `Task` → none (R5848); `AskUserQuestion` → none, and the person gets its questions (R5856); `mcp__koda__*` → the Koda tool's own classes (L08) |
| `codex`      | command execution → `execute`; file change → `write`; a host for a command → `network`; an MCP tool of `koda` → its own classes, of another server → unmapped                                                                                                                                                                                                                                                           |
| `copilot`    | `shell` → `execute`; `write` → `write`; `read` → `read`; `url` → `network`; `mcp` → the bridged tool's classes (L15)                                                                                                                                                                                                                                                                                                    |
| `acp`        | ACP tool kinds `read`, `search` → `read`; `edit`, `move` → `write`; `delete` → `delete`; `execute` → `execute`; `fetch` → `network`; `think` → none; others → unmapped                                                                                                                                                                                                                                                  |

#### 5.9.3 Budgets and kill switch as a hard kill

On each `usage.reported`, L21 updates spend and L09 evaluates budgets (L09 §5.13 owns the limits).
When a budget is exceeded or the kill switch engages: `interrupt(reason)` → wait 5 s for
`turn.completed` → SIGTERM the process group → 5 s → SIGKILL. After the CLI drains, L06 raises the run's budget approval (extend or stop) or holds the run
`held(budget)` for an exhausted day or month. A period hold takes precedence. The kill switch
pauses the run. R3259 checks committed spend again before each send. Because external runtimes report usage at turn or step end,
the overshoot is bounded by one turn; the UI says "Budgets stop the CLI after the turn that crosses
them". Runtimes that report no usage get a duration cap instead (setting
`runtimes.turnCapMinutes`, default 30 min per turn, range 1–240). L26 §5.1 owns this limit. The cap
counts minutes in which the CLI works, not those in which the run waits for the person (R5853).

**UI labels:** the agent Permissions section and chat header show the guarantee level badge and,
in a popover, every N and A row as plain sentences (message keys `runtime.guarantee.<key>.<letter>`),
read through `guardrails.enforcement`. Disabled modes (§5.7) show the reason. A session in
`full-access` with a non-empty `unenforced_json` carries the persistent **"Not enforced by Koda"**
marker of §5.15.

### 5.10 Feature flags and disclosure

| Flag (L26 settings)                                                                                         | Default | Requires                           |
| ----------------------------------------------------------------------------------------------------------- | ------- | ---------------------------------- |
| `runtimes.claudeCli`                                                                                        | off     | disclosure accepted, CLI supported |
| `runtimes.codex`                                                                                            | off     | same                               |
| `runtimes.copilot`                                                                                          | off     | same                               |
| `runtimes.antigravity`, `.grokBuild`, `.mistralVibe`, `.kimiCode`, `.qwenCode`, `.minimaxCode`, `.openCode` | off     | same                               |
| `runtimes.acpGeneric`                                                                                       | off     | same                               |

- Flags live in Settings → Labs. The page of a provider and the first start turn one on too, with the same
  disclosure, before the program runs for the first time (§9). Turning one on shows the disclosure (keys
  `runtime.disclosure.<kind>.*`): Koda starts your installed CLI and does not sign in for you or read
  its credentials; use counts against your plan under the vendor's terms; which guardrails are
  partial (the §5.9 column); that on a remote host the CLI uses the sign-in made on that host; how
  to turn it off. Acceptance is stored with its version; a new
  `disclosureVersion` in `runtimes.json` turns the flag off until re-accepted.
- `runtimes.json` `blocked: true` (shipped in an update when a vendor's terms change) forces the
  flag off and disables the `cli` credentials of that runtime with the inbox item
  `runtime.blocked { runtime }`; existing sessions finish their current turn and stop.
- With every flag off Koda is fully usable with API keys and local models (BYOK only).

### 5.11 Terms of use per vendor (summary of ADR 0003; revalidated at M6 and every release)

| Vendor                                 | Allowed in Koda                                                                           | Not allowed                                                                                                                                                                                                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anthropic                              | API keys (native); driving the user's unmodified `claude` binary signed in by the user    | Koda OAuth to Claude.ai, reading/storing/proxying subscription tokens, using the Agent SDK with subscription credentials                                                                                                                                                   |
| OpenAI                                 | API keys; `codex app-server` with the CLI's own ChatGPT sign-in                           | pooling one account's usage for others                                                                                                                                                                                                                                     |
| GitHub                                 | Copilot SDK with the user's GitHub sign-in                                                | —                                                                                                                                                                                                                                                                          |
| xAI                                    | API keys; Grok Build CLI over ACP with its own login, documented for other apps           | — (the page of the general terms could not be read)                                                                                                                                                                                                                        |
| Google                                 | API keys (Gemini API, Vertex); the unmodified Antigravity CLI over ACP with its own login | Gemini CLI with a Google sign-in; tokens of Antigravity outside of it, a proxy to its models, shared accounts; for ACP agents the user adds, Koda hides `oauth-personal`/Google-login auth methods and starts a Google agent only with a vault API key in `GEMINI_API_KEY` |
| Mistral, Kimi, Qwen, MiniMax, OpenCode | The CLI of each over ACP with its own login; the plan keys of Kimi and MiniMax            | The plan keys of Z.ai and Alibaba, which are only for named tools                                                                                                                                                                                                          |

Sources and dates: [vendor CLIs](../../research/runtimes/vendor-clis.md).

The limits in this table are vendor-terms limits (ADR 0003, R68), not design cuts: no Google sign-in through the
Gemini CLI, and no handling of any vendor's subscription tokens. Where the UI meets them it says why (message keys `runtime.vendor_terms.<vendor>`: "Google's terms don't allow
other apps to use a Gemini sign-in; use an API key"), with a link to ADR 0003's source.

### 5.12 Limits

| Item                                         | Default  | Range / setting                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| concurrent CLI processes per machine         | 8        | 1–32, setting `runtimes.maxProcesses` (L26); a host Core applies its own value from its bundle. At the cap a new start disposes the oldest `idle` handle (§4.1; it resumes on its next `send` when `resumable`); with no `idle` handle the run is `held(task-limit)` (L06 §4.2, L00 §5.1 "a global limit is full") and dispatched when a process exits (core6#17) |
| idle CLI process lifetime                    | 10 min   | 1–60 min, setting `runtimes.idleProcessMinutes` (L26)                                                                                                                                                                                                                                                                                                             |
| interrupt ack wait before SIGTERM            | 5 s      | fixed                                                                                                                                                                                                                                                                                                                                                             |
| SIGTERM → SIGKILL                            | 5 s      | group stop and workspace abort timer, separate from the 3 s shell grace (R2363)                                                                                                                                                                                                                                                                                   |
| per-turn duration cap without usage reports  | 30 min   | 1–240 min of work, setting `runtimes.turnCapMinutes` (L26)                                                                                                                                                                                                                                                                                                        |
| stdout line from a CLI                       | 64 MB    | fixed; longer lines fail the session with `runtime.protocol_error`                                                                                                                                                                                                                                                                                                |
| version / detection command timeout          | 5 s      | fixed (15 s over SSH, which includes channel setup)                                                                                                                                                                                                                                                                                                               |
| hook / permission answer deadline            | 10 s     | fixed; the bridge must accept and start answering in 10 s, else deny; a decision that is `ask` keeps the request open until the approval is answered or expires (L06 §4.1 row 12a), so the hook's own timeout is set above L09's longest expiry                                                                                                                   |
| time a CLI gives a call of the `koda` bridge | 86 500 s | fixed; written into the configuration of each CLI (§5.6)                                                                                                                                                                                                                                                                                                          |
| questions of one turn open at a time         | 128      | fixed; a question over it is refused                                                                                                                                                                                                                                                                                                                              |
| output of a CLI's own tool that Koda keeps   | 64 KB    | fixed; the start of the output is kept and the turn goes on                                                                                                                                                                                                                                                                                                       |
| one-shot call                                | 60 s     | fixed; timeout → L04's degraded rule for that call (§5.13)                                                                                                                                                                                                                                                                                                        |

### 5.13 One-shot role calls

L04 §5.8 role calls (`title`, `fast`: titles, handoff summaries, consolidation) are plain one-shot
completions. A CLI runtime serves them through `oneShot` (§3.1) when `runtimes.json` `oneShot` is
`true` for it, which the M6 spike sets after checking the pinned version:

| Runtime      | One-shot invocation (no tools, no MCP, no session kept)                                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-cli` | `claude -p --output-format json --max-turns 1 --model <slug> --strict-mcp-config --mcp-config <empty file> --tools "" --no-session-persistence --append-system-prompt-file <file>`, prompt on stdin (flag names confirmed by the spike) |
| `codex`      | a short-lived `codex app-server`: `thread/start { sandbox: 'read-only', approvalPolicy: 'untrusted' }` with no MCP, one `turn/start`, then the process ends; every command and file-change request is declined (core6#12)               |
| `copilot`    | an SDK session with no tools and an empty `mcpServers`, one `send`, then SDK session deletion                                                                                                                                           |
| `acp`        | `session/new` on an empty temp dir with no MCP servers and every client capability off; one `session/prompt`; every `request_permission` is answered `reject_once`                                                                      |

- Each call rejects a resume ID (R2603), runs in an empty temp dir (0700) as `cwd`, with the credential's config dir, and goes to
  the ledger with the purpose of the role call (L21); usage comes from what the CLI reports.
- A call that fails, times out (60 s) or returns tool use instead of text falls back to L04's
  degraded rule for that call only (title = first 60 characters of the user message, handoff = the
  last message truncated, only failed consolidation groups retried at the next window
  under L11 §5.7 and R3383), and the next call
  tries again.
- On handoff, the role is resolved for the model before the switch and rechecked with
  the same credential, runtime and installation revision. An interrupted or stale switch,
  a policy denial or an invalid structured summary leaves the original session in place.
  CLI transport failure and the one-shot deadline use the truncated last message (R3264).
  Check the selected role again after either outcome and in the transaction opening
  the successor session. The deadline never extends a stale authorization (R3920).
- Until the spike sets `oneShot` for a runtime, a user whose only credentials are `cli` on that
  runtime gets the degraded rule, and Settings → Labs shows "Titles and summaries use a simple rule
  until Koda verifies {CLI} for this".

**Authority for a local role call (R3381, [ADR 0165](../../adr/0165-one-shot-role-authority.md)).**
Resolve the role against the original model P, including before a model switch.
Verify the same credential and installation revision during preparation, again
at process launch and before the adapter sends the prompt. Require the tested
model in the runtime's listing, one-shot support and plan mode. Each call has
its own local workspace, empty working directory, cancellation signal and
temporary session ID. A conversation lease, full-access grant, bridge or
resume ID cannot substitute for that binding. Files needed to start the CLI
live outside the working directory.

The 60 s deadline covers preparation and the invocation together. Enforce the
kill switch and the budget for the initiating agent and run. Apply L09 §5.13
to native projections and subscription reports separately. Discard output
on revocation and reject non-text results. Release the temporary files and
child redaction scope on every exit. A failure never initiates a second
request using another credential.

### 5.14 CLI runtimes on remote hosts (R59)

#### 5.14.1 What runs where

| Aspect                     | Remote-core host (L24b §5.12)                                                              | Agentless host (L24b §5.7), `drive = 'ssh-channel'`                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who spawns the CLI         | the host Core, through its own `LocalWorkspace`                                            | the desktop Core, through `SshWorkspace.spawn(argv, { streaming: true })` (L08 §5.7, L24b §5.6)                                                                              |
| Binary and login           | the host's own CLI and a credential with `host_id` = that host (§5.1)                      | same                                                                                                                                                                         |
| `koda` bridge              | the host Core's own loopback bridge, exactly as §5.6                                       | the desktop's bridge, reached through a stream-local forward to a socket in a 0700 folder, or the TCP fallback under the challenge and per-message MAC (§5.14.2; L24b §5.31) |
| Guardrail decisions        | the host Core's L09 with the bundle's snapshot (L09 §5.20)                                 | the desktop's L09, as for a local session                                                                                                                                    |
| Approvals                  | proxied to the desktop (L24b §5.18)                                                        | the desktop's own                                                                                                                                                            |
| Usage and budgets          | the host's ledger, mirrored (L24b §5.17); hard kill by the host Core under the bundle caps | the desktop's ledger; hard kill by the desktop (§5.9.3)                                                                                                                      |
| Skills in the working root | materialised by the host Core (L12 §5.6)                                                   | none (§5.14.7, R4845)                                                                                                                                                        |
| Run temp dir               | the host Core's (its L02 §5.1)                                                             | `~/.koda/n/<namespace>/run/rts/<prc_id>/` (0700, deleted at process end; L24b §2.6)                                                                                          |
| Host platforms             | every platform L24b supports for a host Core, Windows included (R60)                       | every platform L24b supports for agentless mode, Windows included (R60; PowerShell `Workspace`, L08 §5.7)                                                                    |

The feature flags and disclosures of §5.10 are the desktop's; the run bundle carries the flag state
of the runtime it needs, and a host Core refuses a runtime whose flag is off
(`runtime.disclosure_required`). The host Core ships the same `runtimes.json` as the desktop
release it was installed from (L24b §5.13); a host on an older pin uses its own file's values, and
the desktop computes that host's matrix from them (§5.14.5).

#### 5.14.2 Agentless drive

L24b §2.6 and §5.31 own the host layout, the supervisor, the bridge transport and the helper
upload (core4#5–7, R73); this section keeps only what the adapter does.

1. **Spawn under the supervisor.** The adapter builds the same argv and environment as locally
   (§5.6, §5.8) and calls `Workspace.spawn(argv, { streaming: true, cwd, env })`. The CLI runs
   under a supervisor of L24b §5.6 — on POSIX tier 1 `koda-hook supervise`, tier 2 the `/bin/sh`
   supervisor inside the stdin script (capability `posix.supervisor`, core5#6); on Windows per L24b
   §5.30 — which kills the whole process group on stdin EOF or within 15 s without the desktop's
   heartbeat, so the CLI never outlives the link. A streaming spawn never starts without one of
   them. The CLI's stdin and stdout (stream-json, JSON-RPC or ACP) are the exec
   channel's pipes; the `processes` row carries `host_id` and the group id the supervisor reports.
   Per-run files (token file, MCP config, settings, appended prompt) are written by the stdin script
   under `umask 077` into `rts/<prc_id>/` before the CLI starts, never over SFTP.
2. **Bridge.** Preferred: a stream-local remote forward of the short socket of L24b §5.31 item 3 to this
   process's bridge instance (no desktop listener is opened); the CLI gets a stdio MCP entry
   `koda-hook mcp --socket <path>` and, for `claude-cli`, the hook command `koda-hook --socket
<path>` (mediation `helper` over the socket). Fallback, where sshd refuses stream-local but
   allows TCP forwarding: a `tcpip-forward` of `127.0.0.1:0` on which `koda-hook` and the bridge
   first run L24b §5.14's mutual challenge under `bridgeKey` (label `koda-bridge-v1`, context the
   `prc_id`), `bridgeKey` being the per-process key in the 0600 token file (one protocol for both
   TCP fallbacks; edge5#10): `koda-hook` sends a call body only after the bridge's proof verifies,
   every request and response then carries the per-message MAC of L24b §5.31 item 4 (over the
   direction, both challenge nonces, a per-connection counter, method, path and body hash),
   `koda-hook` verifies the MAC on every response and fails closed
   (a missing or bad response MAC is a deny), and the desktop checks that the call arrived on the
   forward it requested; no bearer token crosses that port. `bridgeTokenVia` only decides how the
   key reaches `koda-hook` (environment through the stdin script, or the token file).
   The controlled host path (R3700, ADR 0179) injects each incoming stream directly into the
   bridge. It accepts only the live reservation for this host, process and authenticated channel,
   with the exact socket or allocated port. Recheck ownership after asynchronous setup, before
   dispatch and before releasing a result. Link loss and revocation close pending streams too.
   A stale reservation, invalid destination or transport error blocks startup. Only explicit
   forwarding refusal permits the next transport or the downgrade in item 6. A working forward
   never raises the installation's verified mediation. When Claude lacks prompt support, the
   bridge serves MCP tools without offering `approve` or accepting hook-based approvals (§5.7).
3. **Rejected calls never stop a session** (core4#6). A bad MAC, stale nonce or malformed body is
   answered `401` and the connection closed; unauthenticated connections are capped at 60
   concurrent with a 1 s read deadline, and the oldest gives way to a new one (R4846). The same
   holds on this computer, where the cap was 4: a CLI starts a hook helper for each tool of a
   message at once, and the fifth was refused, and its tool with it (R5852). The audit event `runtime.bridge_rejected { hostId,
sessionId, count }` is written at most once a minute per session. The session is ended only for
   a connection whose challenge proof verifies under another live process's key of the namespace
   (L24b §5.31 item 5). (The earlier
   `runtime.bridge_attacked` rule, which let any co-tenant stop sessions, is removed.)
4. **Hook helper.** `koda-hook` for the host's platform is the copy L24b §5.31 item 6 keeps at
   `~/.koda/bin/<sha256>/` (verified per connect, shared by namespaces). Both bridge transports
   need it (the socket needs a stdio client, the TCP fallback needs the challenge and per-message MAC, which a
   CLI's own HTTP hook cannot compute). No build for that platform, or a tier-2 Windows host
   (`cliHelper: false`, L24b §5.30) → no bridge on that host: `claude-cli` runs with mediation
   `none` (`runtime.helper_unavailable` in the session's mediation reason), and every runtime runs
   without Koda tools and relayed MCP tools (row `mcp: N`), as in step 6; `codex` and ACP keep their
   channel-borne approvals. The CLI is still supervised: without `koda-hook` a POSIX host uses the
   `/bin/sh` supervisor (step 1, `posix.supervisor: 'sh'`, shown on the host card), so the rows
   `budgets` and `kill` keep their supervisor guarantee (§5.9, §5.14.5) and the CLI never outlives
   the link (core5#6).
5. **Codex, Copilot, ACP.** Approval requests of `codex` and ACP `request_permission` travel on the
   channel itself, so mediation is the local one. ACP client capabilities (`fs/*`, `terminal`) are
   served by L08 against the session's `SshWorkspace` with L09's host path checks. Copilot reaches
   its CLI either over the exec channel's stdio or, where the SDK needs TCP, through a local SSH
   forward (`direct-tcpip`) to a loopback port the CLI's server mode opens on the host; the M6
   spike records which in `runtimes.json` `copilotTransport`.
6. **Forwarding refused.** When sshd refuses both remote forwards (`AllowTcpForwarding no` or
   `local`, and `AllowStreamLocalForwarding no`), the CLI cannot reach the bridge: mediation is `none` for `claude-cli` (§5.7 rule 2),
   and every runtime runs without Koda tools and relayed MCP tools (row `mcp: N`); the session shows
   `runtime.bridge_forward_refused` with the sshd setting that would enable it. `codex` and ACP keep
   their channel-borne approvals, so their `ask` and `auto-edit` stay available.
7. **Sandbox.** When L24b's probe found the host's sandbox mechanism (bubblewrap on Linux, Seatbelt on
   macOS; R70 3) and `kodaSandbox` is "yes" for that runtime and OS, the streaming script wraps the
   CLI in it with the L09 §5.10 profile for the session's roots (L24b §5.7 owns the mechanism);
   otherwise the `koda_sandbox` row is `N` there.
8. **Link loss** follows §4.3: the supervisor kills the process group within 15 s.

**No-helper pipe lifetime (R3670–R3672).** A controlled host can supply an already
authorized exec channel to the private Workspace supervisor. The channel preserves
the adapter's binary data and the CLI's exit status. The heartbeat interval starts
when the channel opens. Closing CLI input lets the CLI finish normally while
heartbeats and cancellation stay available. An interrupt during a connected turn
uses §5.9.3. A simultaneous link failure also starts the host deadline in
L24b §5.6. The first hard stop wins. Identity and diagnostics stay out of CLI
output. Live SSH, host selection, run holds and reconnect belong to M10.

#### 5.14.3 Remote-core drive

- The run bundle (L24b §5.15) names the logins that its chain uses (`logins`, R5105): for each one
  `{ credentialId, kind, installation, configDir | null, disclosureVersion, permissionMode, ackVersion,
fullAccessAckId?, ackRows? }`. A model that runs in a CLI names its login (`loginId`) where a native
  one names its key. It carries no CLI token: the login is the host's own and Koda never copies a CLI
  login between machines (ADR 0003 rule 1). An own ACP agent does not go to a host: the person
  reviewed its program on the desktop only.
- The host Core runs this document unchanged: its own `runtime_installs`, bridge on its loopback,
  hook or helper (the `koda-core` bundle includes `koda-hook`, L29), its own L06 `processes`, and
  L09 decisions under the bundle (L09 §5.20). Events, usage and approvals reach the desktop through
  the mirror (L24b §5.16–§5.18).
- **What the host writes from it.** Before the run is accepted the host Core writes, in the
  transaction of the bundle, the login as a `provider_credentials` row, the disclosure that the person
  read, the authorization of the installation and, with full access, the acknowledgement with the
  desktop's own rows. Their target is `local`: for the Core of the host, the host is this computer. Each
  of these rows has the mark of a desktop's snapshot, and a bundle replaces those of the one before it.
  `configDir` of an isolated login has to be the folder that the host keeps for that credential,
  `~/.koda/n/<ns>/cli/<crd_id>`; the bundle is refused with `runtime.blocked_by_policy` otherwise. A
  program that is not there refuses the run with `runtime.not_installed`.
- **Full access on a host.** At dispatch the desktop computes the session's `unenforced_json` for the
  host from the host's last probe and `runtimes.json` pin (§5.14.5) and sends at most `auto-edit` when no
  acknowledgement covers it (L09 §5.1). The run has that mode here too. The host recomputes the set from
  what it detects at spawn. When `ackRows` do not cover it under §2.5's coverage order (same key, letter
  ≥), the mode falls to the highest one that needs no acknowledgement (§4.4), each such run records the
  session event `runtime.full_access_capped { runId, runtime, targetKey, unenforced, mode }` in the
  mirrored log (L06 §3.4; not a domain event, core5#10), and the conversation says it once for each
  session (`run.notice.runtime_full_access_capped`). `targetKey` is `local` there: it is the log of the
  host. The desktop takes the lower mode from the event, never a higher one, and its marker of §5.15
  rule 3 goes with it.
- **Which login.** A run that opens its session is checked against the logins of the host of its
  conversation, or of the automation whose first delivery it is (R5106). Nobody waits for a login of an
  unattended run, so a check against this computer would fail every one of them.
- **A login that ended.** A run of a person that meets a signed-out login on the host waits there as it
  does here (`held(runtime-unavailable)`, `provider.cli_signed_out`), and the mirrored event carries
  the reason. The person signs in over SSH (§5.14.1), so nobody tells the Core of the host. It asks its
  programs again when the desktop has found the login signed in, through `hostlink.runtimes.list`, and
  after each `hostlink.hello`, for a person who used a terminal of their own. The run goes on at the next
  pass of its scheduler. The desktop does not learn by itself that a login of a host has ended while
  nothing runs there: a run or "Test" shows it (R5108).
- **The session stays.** The desktop follows the log of a host by the name of its session. So a change
  between two programs, or a thread that cannot be resumed, never opens another session there (L06
  §5.8): the old process ends, its row of `runtime_sessions` goes, and the next program starts in the
  same session with the history of L07 §5.13. A fallback to another runtime does the same (R5109).
- **Taking it back.** Full access that the person revokes for a host, the flag that is switched off and
  a login that is removed change what the next bundle carries. A run with full access that is at work
  there ends at once: the desktop stops it as if the person had pressed Stop, and owes that stop while
  the host is away (L24b §5.24). An autonomous run never has full access, because nobody watches it
  (§5.7).

**The link in detail (R3640–R3641, ADR 0177, R5105).** The desktop reads the selected host login and
its signed binding again for each run. Only a covered full-access dispatch includes the grant id and
the exact signed rows, and it keeps an acknowledged `N` even when the latest probe reports `A`. The
connection authenticates the desktop (L24b §5.14), so the host does not check who decided. It checks
what only it can know: that the program is there, that the folder is its own, and what its matrix
column guarantees now. The effective mode and the cap event are written in one transaction when the
turn is bound to its process. A lower mode sent by the desktop stays at that mode or lower.

#### 5.14.4 Detection and probe on hosts

Detection (§5.3) runs over SSH in L24b's probe and on `runtimes.detect { hostId }`, whether the host
has a Koda of its own or not (R5098). The auth probe
of §5.4 for a credential with `host_id` runs as a command on that host through the host's
`Workspace.exec` with the credential's config-dir variable or isolated home, never reading the
login files. A model call made by a probe is recorded on the machine that made it (the desktop's
ledger for agentless hosts; the host's, mirrored, for remote-core hosts).

On an agentless host Koda takes the path of the user's login shell there, and never the desktop's.
A program under `~/.koda` or `~/koda` is refused, since an agent can write there. A command that
Koda starts for a CLI gets none of the variables set for the host, so that an API key among them
never changes who pays (R4844). A user's own ACP agent stays refused on a host: its review covers
a file of this computer.

A Windows host has no login shell. Koda looks in the `PATH` of the connection and in the one of the
user in the registry, which a program that was installed after the server started is only in, and
then in the folders where the installers of the CLIs put them. A `.cmd` of npm is never run: Koda
starts the program that it names, as on this computer (§5.3, R5081).

#### 5.14.5 Matrix on hosts

The §5.9 column of the runtime applies on a host with these changes; the result is what
`guardrails.enforcement { agentId, hostId }` returns and what §5.15 acknowledges.

| Row                 | Remote-core host                                              | Agentless host                                                                                                               |
| ------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `approval`          | as this machine                                               | as this machine; `N` for `claude-cli` when there is no bridge (forwarding refused or no helper, §5.14.2 steps 4 and 6)       |
| `scope`, `denylist` | as this machine, with the host Core's path checks             | as this machine; paths are checked with SFTP `realpath`/`lstat` (L09 §5.9 hosts)                                             |
| `koda_sandbox`      | `kodaSandbox` of the host's OS in the host's pin              | as the host's mechanism allows (§5.14.2 step 7), else `N`                                                                    |
| `egress`            | as this machine, with the host Core's egress proxy            | hook-level checks as this machine; shell network per L09 §5.10's agentless row                                               |
| `budgets`           | `A` → hard kill by the host Core, also while the link is down | `A` → hard kill by the desktop; on link loss the process is killed by its supervisor within 15 s (L24b §5.31)                |
| `kill`              | `A` → hard kill; owed while the link is down (L24b §5.26)     | `A` → hard kill; on link loss the process is killed by its supervisor within 15 s                                            |
| `env`               | `M`                                                           | `M` (stdin script only)                                                                                                      |
| `mcp`               | only the bridge                                               | only the bridge; `N` (no Koda tools at all) when there is no bridge (forwarding refused or no helper, §5.14.2 steps 4 and 6) |

#### 5.14.6 Sign-in on a host

1. `runtimes.addLogin { runtime, hostId, isolated }` creates the `cli` credential with `host_id` and,
   when isolated, creates its `config_dir` (0700) over SSH: `~/.koda/n/<namespace>/cli/<crd_id>/`, the
   same folder in both modes of a host, so that a login outlives a change of the mode (R5098).
   `isolated = false` names the host user's own login (≤ 1 per runtime and host).
2. `runtimes.signIn` opens a terminal on that host through `terminals.spawnForSignIn({ argv, env,
cwd, hostId })` (L20 §3.2; L24b's PTY channel), for remote-core hosts too, since every such host
   is also reached over SSH. The user signs in inside the vendor's flow in that terminal.
   The terminal of a host takes no variable that names a folder of a computer, so the command sets the
   folder of an isolated login itself: with `/usr/bin/env`, or with PowerShell on Windows (R5082).
3. **Browser redirects.** A login that opens a callback listener on the host's `localhost` (for
   example `codex login`) cannot be reached by the desktop's browser directly. While a sign-in
   terminal is open, the desktop polls `Workspace.listListeningPorts` for that terminal's process
   group every second and opens a local forward to each new loopback port, on the same port number
   on the desktop (L24b §5.9 forward, owner `sign-in`, closed with the terminal). The vendor's
   redirect to `http://localhost:<port>` then reaches the CLI on the host. When that local port is
   taken, the terminal shows `runtime.sign_in_port_busy { port }` and the vendor's device-code
   alternative where `runtimes.json` lists one (`codex login --device-auth`). The
   terminal shows this as a notice beside the live output. Never write that command
   to the PTY. Clear the notice for the affected port on recovery or listener loss (R3275).
4. When the PTY exits 0 the probe runs on the host (§5.14.4). Koda never reads, copies or moves the
   resulting login (ADR 0003 rule 1); removing the credential deletes its dir on the host after
   confirmation, or at the next connect if the host is offline: each connect removes the folders of
   `cli/` that no credential names (R4843). The variable that names the folder is set by
   `/usr/bin/env` in the command, because an SSH host takes none from the desktop. It is a path and
   no secret.

**Callback lifetime (R3730–R3732).** Start observing one second after
the login PTY starts. Use its own Workspace and process group. Require
one owner, a numeric loopback bind and a matching port in the same sample.
Recheck the signed credential binding and runtime disclosure on provider
and settings changes, before sampling and after a bind. Loss of
ownership, a missed sample or a failed sample closes the affected forwards.
Discard a result from a previous connection or process. Release a late
forward even if the terminal has already ended.

Require the host adapter to confirm that the same request bound
`127.0.0.1` on the requested desktop port. Retry contention on a later
sample and report it once per continuous listener. Deliver the notice
only to the affected terminal. Clear it for that port after a successful
bind or when the listener disappears. If the feed update fails, the
next poll retries that clear independently of the forward. Count notices
awaiting clearance towards the terminal limit of 32. A pending clear
must never reopen a working forward (R3326). The Codex registry entry includes the
[device code command](https://developers.openai.com/codex/auth/) for
display. Never type or execute it on the user's behalf. M6 exercises the
private interfaces with controlled peers. M10 supplies SSH.

#### 5.14.7 Files around a turn on an agentless host

- **Attachments** are checked as for a CLI of this computer, written by the desktop into the
  temporary folder of the run (0600) and named to the CLI by their paths there.
- **Taint.** What the CLI wrote in a tainted session is marked at the end of the turn and at the end
  of the process, from a look of the host at the folders that the CLI may write to (L09 §5.15). The
  host is asked only when a mark can change.
- **Not there (R4845).** The run has no checkpoints of the CLI's own edits and no list of changed
  files, so a rewind leaves them as they are and no artifact comes from them. A CLI on a host gets no
  skills of the agent: the run of a skill command is refused with `skill.not_available`. Koda's own
  tools do all of this on the host (L24b §5.7), through the bridge.

### 5.15 `full-access` acknowledgement (R63)

1. **When it is needed.** A session can run in `full-access` on a CLI runtime without further steps
   when its `unenforced_json` is empty. Otherwise it needs an acknowledgement row (§2.5) that
   covers it. `unenforced_json` is computed when the runtime handle starts and again when the
   mediation, drive or host changes: the rows that §5.9's letters table says need acknowledgement,
   with their `full-access` letters for this session's runtime (§5.14.5 on a host; the
   mediation-`none` column when mediation is `none`, core4#8), plus, for the system login, each row
   the user's own CLI config may override (letter `N`, note `own_config`).
2. **The acknowledgement dialog** opens when the user picks `full-access` (composer, agent editor,
   conversation settings, Settings default mode for an agent on that runtime) and nothing covers
   it. It names the runtime and the execution target and lists only the rows not yet acknowledged
   for that target, one plain sentence each
   (`runtime.guarantee.<key>.<letter>`), for example "Koda can't stop shell commands from reaching
   the network", "Koda can't keep shell commands inside the project folder", "Commands run with
   your full user rights and can read or change Koda's own data, including these guardrails" (for
   `koda_sandbox: N`, L09 §7). It states that unattended and device-started runs still stay at
   `auto-edit` or lower. Buttons: "Use full access" (calls `runtimes.acknowledgeFullAccess` with
   the session as target and exactly the listed rows) and "Keep {current mode}". A row's
   acknowledgement is one-time per runtime and target: later sessions on that target whose rows are
   already covered (§2.5) need nothing.
3. **Persistent marker.** Every session in effective mode `full-access` with a non-empty
   `unenforced_json` shows the chip **"Not enforced by Koda"** in the chat header, an icon on its
   sidebar row and on mirrored host sessions, and the line on every approval and work-row detail of
   that session; the chip's popover lists the rows. It is fed by `SessionView.notEnforced`
   (§9) and cannot be dismissed while the mode lasts. Devices show it the same way.
   R2391. The sidebar uses the same keys projected onto each active conversation.
   Combine effective full-access bindings in matrix order. Closed sessions have
   no current marker. Both conversation and worktree session rows read `notEnforced` from
   that projection and clear the icon when the keys disappear. Rendering a row issues no
   additional session query (R4040).
4. **Caps that do not change.** Unattended runs keep §5.7 rule 3's cap and never use `full-access`
   (L09 §5.14); device-started runs stay at `auto-edit` (L09 §5.1); the acknowledgement changes
   neither. It does cover a tainted session with a person there (§5.7 rule 3, R5844), except with
   mediation `none`, where `plan` stays the rule (§4.4).
5. **Revocation and drift.** `runtimes.revokeFullAccess { runtime, hostId? }` revokes every row of
   the runtime on that target; a new `fullAccessAckVersion` in `runtimes.json` makes existing rows
   stale (§4.4); running sessions are capped by §4.4's single rule (mediation `none`: interrupt and
   restart in `plan` with resume). A row whose `mac` fails, is replayed or is found `unsigned` is
   deleted and covers nothing (L03 §5.14, L09 §5.19).
6. **Native runtime.** The native runtime is fully mediated; on a target without an active sandbox
   L09 §5.10's own acknowledgement applies, not this one.

**Consent projection (R2640, R2642).** Keep an explicit session selector
through the enforcement lookup, and reject an agent or host that conflicts
with it. Derive the display column at the effective mode,
the full-access list at `full-access`, and external limits at `ask`. Keep the
full list visible even when `uncovered` is empty. A submission may repeat
already covered rows, but each submitted letter must match the current list.
When combining coverage retain the weaker guarantee already acknowledged.
Check the selection and coverage again inside the signed transaction.
For a system login treat the configurable approval, CLI sandbox, egress,
taint and MCP guarantees as `N` with the `own_config` note. Core-owned
environment filtering and process supervision remain unchanged.

### 5.16 External-instruction runs on CLI runtimes

One design with L09 §5.6.1 (which owns the rule), L10 §5.5 (the dialog) and L07 §5.11 (context);
core6#2, guardrails6#2, sessions6#3. A run whose `instruction_source` is `external` on a CLI
runtime:

1. **Working root.** The `runtime_sessions` row of that conversation's session has `cwd` =
   `<outputDir>/external/<cnv_id>/` (created 0700 on first use, L09 §5.6.1), and that folder is the
   only root the adapter passes: `cwd` for `claude-cli` and Copilot's `workingDirectory`,
   `thread/start { cwd }` and the `workspace-write` writable roots for `codex`, `session/new { cwd }`
   for ACP, the L09 §5.10 sandbox profile's roots where `koda_sandbox` is `M`. No extra directory,
   worktree or the rest of `outputDir` is passed.
2. **What the CLI is given.** The `koda` bridge exposes only the tools L09 §5.6.1 leaves for such a
   run; the instruction file carries no project instructions or sub-agent roster (L07 §5.1), and no
   project instruction file (`CLAUDE.md`, `AGENTS.md`) is copied into the folder; L12 materialises
   only the skills L12 §3.3 allows (the agent's own); MCP is only the bridge, as always (R7). The
   effective mode is capped by L09 §5.1 (`ask`, or `plan` with mediation `none`).
3. **Runtime rule.** The run's letters for `approval`, `scope` and `denylist` are the "external"
   letters of §5.9's letters table for its runtime, mediation and target (§5.14.5 on a host). Where
   any of them is `A` or `N`, L09 §5.6.1 accepts the external event only when an entry of the
   agent's `external_runtime_acks` covers that runtime and target (L10 §5.5, coverage by §2.5's
   order); otherwise the event is not run, is recorded as for `only-me`, and one inbox item names
   the agent, the runtime and the target (L25 §5.2 variant `external-runtime`; the record is L18's
   drop reason `audience`, §4.2 `skipped (audience)` and §5.14 rule 2; no L06 run is created). This is a separate acknowledgement from §5.15's: a
   `full-access` acknowledgement never covers an external run, and an external acknowledgement
   never enables `full-access`. The first message of a sender is checked against the agent alone,
   because its conversation is written together with the run (L06 §5.3 rule 9).
4. **Re-check.** The letters are recomputed at every external event, so a model switch to another
   runtime, a new host, a mediation change or a `runtimes.json` update that weakens a row stops
   the next external event until the owner acknowledges the new rows.

## 6. Failure and recovery

| Code                                   | Cause                                                                                            | Retryable  | User sees                                                | Recovery                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `runtime.not_installed`                | binary missing                                                                                   | no         | "Install {CLI} to use this agent" + link                 | detection reruns; fallback (L04)                                                      |
| `runtime.version_unsupported`          | below `minVersion`                                                                               | no         | "Update {CLI} to {version}"                              | —                                                                                     |
| `runtime.blocked_by_policy`            | `blocked: true`                                                                                  | no         | inbox item                                               | API key route                                                                         |
| `runtime.disclosure_required`          | flag on without acceptance                                                                       | no         | disclosure dialog                                        | —                                                                                     |
| `runtime.host_login_missing`           | no `cli` credential of that runtime on the session's host (§5.1)                                 | no         | "Sign in to {CLI} on {host}"                             | `runtimes.addLogin` + `runtimes.signIn`; run held `runtime-unavailable`               |
| `runtime.bridge_forward_refused`       | the host's sshd refused the remote forward (§5.14.2)                                             | no         | session notice with the sshd setting                     | mediation `none` rules (§5.7 rule 2); retried at the next process start               |
| `runtime.bridge_rejected` (audit only) | a host bridge call with a bad MAC, stale nonce or malformed body (§5.14.2 step 3)                | no         | nothing in the session; the host's audit list            | none: the call is refused and the session continues                                   |
| `runtime.bridge_cross_session`         | a connection whose challenge proof verifies under another live process's key (L24b §5.31 item 5) | no         | "Another Koda session on {host} tried to use this agent" | that process ended, held `runtime-unavailable` until restarted                        |
| `runtime.helper_unavailable`           | no `koda-hook` build for the host's platform, or a tier-2 Windows host                           | no         | mediation reason in the guarantee popover                | no bridge on that host (§5.14.2 step 4): `claude-cli` mediation `none`, no Koda tools |
| `runtime.ack_stale`                    | acknowledgement rows or version do not match the current set                                     | no         | the dialog reloads with the current rows                 | acknowledge again                                                                     |
| `runtime.system_login_exists`          | a second system login for the same runtime and machine                                           | no         | field error                                              | —                                                                                     |
| `runtime.no_installer`                 | no install command known for that OS                                                             | no         | vendor link only                                         | —                                                                                     |
| `runtime.one_shot_unsupported`         | `oneShot` called while `capabilities().oneShot` is false                                         | no         | —                                                        | L04 degraded rule                                                                     |
| `runtime.sign_in_port_busy`            | the login's callback port is taken on this machine                                               | no         | terminal notice with the device-code command             | device-code flow, or free the port                                                    |
| `provider.cli_signed_out`              | probe or session auth error                                                                      | no         | "Sign in to {CLI}"                                       | `runtimes.signIn`; fallback                                                           |
| `runtime.process_exited`               | crash, OOM, signal                                                                               | yes (once) | chat notice "The CLI stopped"                            | restart with resume if `resumable`, else fail the run (L06)                           |
| `runtime.protocol_error`               | malformed JSON, unknown required message, oversize line                                          | no         | "{CLI} sent something Koda doesn't understand"           | session failed; detail logged redacted                                                |
| `runtime.start_timeout`                | no init within 30 s                                                                              | yes (once) | —                                                        | retry, then fail                                                                      |
| `runtime.hook_unreachable`             | the hook cannot reach the bridge                                                                 | no         | —                                                        | the hook **denies** (fail closed); turn continues with the denial                     |
| `runtime.killed`                       | budget, loop, kill switch, shutdown                                                              | no         | reason notice                                            | run held, paused or cancelled (L06)                                                   |
| `runtime.not_executable`               | path not a regular executable                                                                    | no         | field error                                              | —                                                                                     |

Restart and recovery:

- At boot, L06 reaps orphan CLI process groups from `processes` and marks their runs
  `interrupted`; external-runtime runs that were `waiting_approval` or `waiting_input` become
  `interrupted` too, because the process blocked on the permission callback is gone (L06 §6.1,
  core#6).
- A supported runtime reattaches with `--resume`, `thread/resume` or `session/load`.
  If a resume fails or a process exits without a usable retry, immediately
  disable reattachment, clear the full-access
  acknowledgement and reduce the session to `plan` (R3762). Keep its idle binding
  until the file journal closes. An idle thread with `resumable = 0` requires a
  handoff even if the Core restarts during cleanup. Clear the external ID and mark
  the old binding `lost` even when cleanup fails, provided its ownership and
  revoked permissions still match. A successful cleanup preserves the
  original refusal. A real workspace replacement reports `guardrail.scope_race`
  and leaves the journal pending. A turn that ended because its login is gone keeps
  `provider.cli_signed_out`: nobody may use its files any more, so its end meets a scope race by
  itself (R5108). The next turn starts a new session with a
  handoff (L06 §5.8).
- When a model change requires replacing a live process that cannot resume,
  transfer its history before retiring the process, even on the same login.
  A compatible turn keeps the live process (R3921).
- The same applies to every other change that retires such a process: permission mode, effort,
  instructions, external origin, account, installation or an invalid file lease. One check decides
  both whether the process can serve the turn and whether its history must move first. If a change
  arrives after that check, the refused run returns to the queue and its next dispatch transfers
  the history (R4061).
- A tool call the CLI had started when it died is resolved per L06 §6.2 with the two options for
  `tool_calls.executor = 'runtime'`; on resume the adapter prepends L06's fixed interrupted-call notice to the
  next turn (`TurnInput.preamble`).

## 7. Security

R2399. At dispatch, resolve the agent in the active conversation and verify
membership in a channel. Re-read the selected model, account, installation
and host. A conversation override can only reduce the verified agent mode.
An alternate credential requires explicit rotation consent. When the scheduler
skips an account for a CLI attempt, keep its identity for that attempt and
verify it against the current selection before launching or continuing. The
rotation flag on an earlier pin cannot authorize a stale choice (R3285).
A stale account,
disabled model or mismatched host invalidates the attempted dispatch.
When no compatible rotation is available, retain the identity of a signed-out CLI
login only to enter the runtime hold. Reject the dispatch before a lease or process
is created and clear the hold only after the runtime is available.

- Koda never reads, copies, stores or forwards CLI tokens; isolated config dirs are created by Koda
  but their contents are written only by the CLI. File tools deny those dirs (L09 denylist).
- The bridge and the HTTP hook endpoint listen on loopback only (on an agentless host: a socket in a
  0700 directory, or the TCP fallback under the challenge and per-message MAC, §5.14.2), require the 256-bit per-process
  token or key, and accept calls only for that process's `(ses_, agt_)`. The token is a 0600 file in the
  run temp dir or an env var on that child only, in every mediation mode; it is never in argv and is
  rotated per process.
- The bridge is the only route from a CLI to the user's MCP servers; their secrets, consent hashes
  and per-call logs stay in the Core (R7, L15).
- The hook fails closed: no response from the bridge within 10 s, a malformed answer or a dropped
  connection → deny. A pending approval is not a missing answer: the bridge holds the request open
  (§5.12).
- ACP agents: first launch requires the user to confirm the exact command, args and env (secret
  values masked); a change to command or args resets `trusted_at`.
- CLI output is untrusted content: tool results from external runtimes mark the run tainted (L09).
- Instructions passed to CLIs are files in the run temp dir (0700), deleted with it (L02 §5.1).
- Where no sandbox wraps a CLI (§5.9.1), shell commands run with the user's full rights; L09 §7
  states the residual, and the §5.15 acknowledgement names it before `full-access` is used.
- **Hosts.** A CLI login never leaves the machine it was made on; Koda does not copy or read it
  there either. On an agentless host the bridge is a stream-local socket inside the run's 0700
  directory, so no other host user can connect or re-bind it; where only TCP forwarding is allowed,
  no bearer token crosses the port (L24b §5.14's mutual challenge under `bridgeKey` before any body,
  then a per-message MAC on every request and response, forward check), and rejected calls are audited at most once a minute and never stop the session
  (§5.14.2, core4#6). The CLI runs under a supervisor that kills its group within 15 s of link
  loss, so it never runs unbudgeted, past the kill switch or against a re-bound port (core4#5). The
  `koda-hook` helper is checksum-verified per connect (L24b §5.31). A compromised
  host can fake its CLI's events, but every guardrail decision for an agentless host is made on the
  desktop, and a remote-core host's events are checked as L24b §5.27 states.
- **External senders.** A run instructed by a stranger never gets the agent's whole output folder
  as its working root; on a runtime that cannot keep reads inside that folder it runs only after
  the owner's acknowledgement of exactly those rows (§5.16).
- **Bypass mode.** `bypassPermissions` is passed only under §5.7 rule 2, after an acknowledgement
  for that runtime and target listing every row of the mediation-`none` column, and never for
  unattended, device-started or tainted runs (all capped to `plan` by §4.4's rule).

## 8. Performance

- Native: first token latency is the provider's; Koda's overhead from send to request ≤ 50 ms
  excluding context assembly (L07). Measure from the local client invocation to the SDK
  stream request. Time the assembled context separately and keep the first sample
  distinct from the twenty warm samples (R3258).
- External: process start is the main cost; idle processes are kept 10 min to make the next turn
  start in ≤ 1 s. Detection and probes run off the startup path.
- Event parsing for stream-json and JSON-RPC is line-based and incremental; deltas are coalesced per
  animation frame by L06 before reaching clients.
- The hook path (HTTP hook or helper → bridge → `Guardrails.decide`) adds ≤ 20 ms p95 per tool call
  excluding the time a person takes to answer.

R3261. Measure an isolated CLI through the desktop router with one cold send and
twenty warm sends using the same process. Completion is an upper bound on start.
For hook latency, include the helper entry point, file transport, loopback,
decision and reply. Verify the active policy is called in each sample. The
in-process helper measurement excludes executable startup and user response.

## 9. UI mapping

Confirm that removing a CLI login deletes its separate configuration folder,
when present. If the Core reports pinned agents, name them in a second
confirmation. Only that decision can force removal of the individual login.

Use the active conversation projection for the sidebar warning and the
specific session for persisted work or approvals. Display the Core's row
keys in the header popover. A later session must never stamp its warning
on an inherited message.

The composer reads the lead agent and active session together. Before
accepting full access, send only the uncovered rows and the version the
user reviewed for that target. If the Core refuses stale rows, reload
and require a new decision. Never apply a reply to another target.

Labs reads the installations for one execution target. If settings change while a
read is pending, use the refreshed runtime, guardrail and session projections from
L30 §5.6 (R4044). The disclosure identifies
the CLI, partial guarantees, subscription charges and how to turn the runtime
off. Bind acceptance to the displayed version. Use a native file grant to
select a binary. Installation and sign-in open only the terminal returned by
the Core. On close, refresh detection and account state. Unknown installer or
login availability must never lead to a fabricated terminal.

For custom ACP agents show the resolved executable, individual arguments and
environment names before sending the review digest. Each environment value
uses its own provider Secure Form. Clear the inputs and cancel unclaimed forms on failure. Allow
review of a saved, untrusted definition after leaving the dialog.
The shared ACP flag cannot substitute for trust in a specific definition.
Finish an account check before allowing sign-in or removal in that row.

- Agent editor **Model** section: `ModelSelect` lists models of every connected connection; models
  from a `cli` credential show the runtime as a small label ("via Claude Code"). Effort from the
  runtime profile (L04 §5.6).
- Agent **Permissions** section and chat header: guarantee badge and popover fed by
  `guardrails.enforcement` (§5.9); disabled modes with reason (§5.7). The composer's permission
  menu uses `runtimes.capabilities`, and says why the mode of the chat does not hold with the `mode` of
  `guardrails.enforcement` (L09 §3.1).
- Execution target picker (L20, L24b): CLI-runtime agents are offered on every host; a host
  without a signed-in login of the agent's runtime shows "Sign in to {CLI} on {host}" (§5.1) and
  "Install {CLI} on {host}" when it is missing (§5.3).
- Settings → Hosts → host detail: a "Agent CLIs" list from `runtimes.list { hostId }` with
  version, logins, "Add account", "Sign in" and "Install" per runtime (§5.14.6).
- Chat header, sidebar row and approval details: the "Not enforced by Koda" marker of §5.15, fed
  by `SessionView.notEnforced: string[]` (view change, §11).
- Full-access acknowledgement dialog (§5.15) opened from every permission-mode menu.
- The page of a provider with a program shows "Use your subscription" first and the API key after it (L04 §9 item
  5). "Add ACP agent" ends the list of providers. It explains each field and fills in the commands of agents that are
  documented but not built in.
- Settings → Labs: flags and disclosures (new rows).
- **Use your subscription (R5917).** `use-computer-accounts` holds the one way in, for the page of a provider, for what
  was found here and for the first start. It reads `runtimes.list` of this computer and says one of four things:

  | State       | Shown                         | One press does                                                                      |
  | ----------- | ----------------------------- | ----------------------------------------------------------------------------------- |
  | `signed-in` | "Signed in · {login}"         | the disclosure if it is not accepted, then the check of the login                   |
  | `found`     | "Installed · {version}"       | the disclosure, a system login, the check, and the vendor's sign-in if it needs one |
  | `outdated`  | "Needs an update · {version}" | the installer in a terminal, then as `found`                                        |
  | `missing`   | "Not on this computer yet"    | the installer in a terminal, then as `found`                                        |

  After the installer closes, Koda looks for the program again and says so when it is not there. No program of a vendor
  runs for a login before the disclosure is accepted. A phone does not show this.

- `Provider.auth = 'subscription'` covers `cli` credentials (L04 §9).
- Activity simulator moves to the mock Core only (M3); runtime events drive agent moods (L10).

UI changes required: guarantee badge + popover component; Labs section in Settings; the
subscription first on the page of a provider; disabled-mode reason in permission menus; "Install"/"Sign in" states, also
per host; the acknowledgement dialog and the "Not enforced by Koda" marker; Labs line "Titles and
summaries use a simple rule until Koda verifies {CLI}" (§5.13).

## 10. Acceptance criteria

Every criterion runs on `linux-ci` unless tagged otherwise (core#42). Real CLIs are never run in CI;
adapters are tested against recorded fixtures and fake binaries. §10.1 is the manual checklist.

1. A scripted fake ACP agent driven through `AgentRuntime` produces exactly the `RuntimeEvent`
   sequence in its fixture, for text, reasoning, tool call with permission, plan and stop.
2. Fixtures of claude stream-json, codex app-server JSON-RPC and Copilot SDK events each map to the
   same normalised sequence as the ACP fixture of the same scenario.
3. The native runtime never passes `execute` to AI SDK tools; a tool call is executed only after
   L09 returns `allow` (spy on the tool registry).
4. Detection finds a fake `claude` on a temp `PATH`, records its version, and marks `supported = 0`
   below `minVersion`.
5. A fake CLI whose `auth status` exits non-zero yields `signed-out`; installed + signed-out never
   reports `connected`.
6. Spawned CLIs receive no env var outside L03 §5.5's allow-list plus the config-dir and bridge-token
   variables (fake binary dumps its env).
7. An isolated credential spawns with `CLAUDE_CONFIG_DIR`/`CODEX_HOME` set to its dir under
   `runtimes/` (the L02 §5.1 path); the system login spawns without them.
8. The hook (HTTP hook fake and helper fake) denies when the bridge is down (fail closed).
9. For each Koda mode the spawned argv/params match §5.7; no test argv contains
   `--dangerously-skip-permissions`, `danger-full-access` or `--allow-all-tools`, and
   `bypassPermissions` appears only for a `claude-cli` session with mediation `none`, in
   `full-access`, covered by an acknowledgement for that runtime and target listing every row of
   the mediation-`none` column that §5.15 item 1 counts (§5.7 rule 2, §5.9 letters table).
10. `full-access` is in `capabilities().permissionModes` for every runtime (R63). With
    `kodaSandbox` false for the OS, `fullAccess.ackRequired` is true and `unenforced` contains
    `koda_sandbox: N`; choosing `full-access` without an acknowledgement leaves the effective mode
    at `auto-edit` (L09 §5.1); after `runtimes.acknowledgeFullAccess` with exactly those rows the
    next session of that runtime starts in `full-access` with no dialog; with a test
    `runtimes.json` whose letters give `claude-cli` only `M` or `O` in every counted row (and the
    uncounted `loops`, `budgets`, `kill` A and `redaction` N), `ackRequired` is false and the
    popover still lists the four uncounted rows (core6#5).
11. Budget kill: a fake CLI that keeps streaming after `interrupt` receives SIGTERM after 5 s and
    SIGKILL 5 s later (fake clock); the run ends `held(budget)`. (`linux-ci`, `windows-ci` for the Job
    Object path.)
12. A fake ACP agent offering a Google-login auth method is never asked to use it; launching needs
    a vault key in `GEMINI_API_KEY`.
13. With a runtime flag off, its credentials cannot start sessions (`runtime.disclosure_required`
    or flag error); with `blocked: true` in `runtimes.json` the flag turns off and an inbox item is
    created.
14. Codex `model/list` fixture produces profiles whose `efforts` equal `supportedReasoningEfforts`,
    with `ultra` and without `persistent`. The `initialize` answer of Claude Code produces profiles
    with the levels it states per model; a version that does not answer keeps the three known names
    with a level control. An existing connection gains new levels at its next sync.
15. Claude `result` fixture with `modelUsage` for two models produces two `usage.reported` events
    with `source = subscription`, the runtime cost, `reportKind = 'per-turn'` and `reportSeq` 0 and 1.
16. A CLI process killed externally moves the handle to `exited`; the next `send` resumes with the
    stored `external_id` when `resumable`.
17. A first launch of a new ACP agent is refused until `runtimes.trustAcpAgent`; changing its args
    clears trust.
18. No code path under `src/core/runtimes` opens files inside any CLI config dir (static check plus
    fs spy in tests).
19. For every runtime the generated MCP configuration (claude `--mcp-config` file, codex overrides,
    Copilot `mcpServers`, ACP `session/new.mcpServers`) contains exactly one server, `koda`, even when
    the user has consented MCP servers in L15.
20. The bridge token never appears in any spawned argv (argv spy over all four adapters), and is
    present only in a 0600 file in the run temp dir or in the child's env.
21. A fake `claude` with neither HTTP hooks nor `--permission-prompt-tool` yields mediation `none`,
    `permissionModes = ['plan', 'full-access']` (with `ask` and `auto-edit` disabled with their
    reason), `unenforced` exactly the counted rows of the mediation-`none` column (`approval`,
    `scope`, `denylist`, `egress`, `taint`: N, plus `koda_sandbox: N` while `kodaSandbox` is "no";
    `loops`, `budgets`, `kill` and `redaction` are not in it), and guarantee level `minimal`;
    an unattended or device-started run of that agent spawns in `plan`; revoking the acknowledgement
    during a `full-access` turn ends the process within §5.12's timings and the next turn runs in
    `plan` with `--resume`; a session that becomes tainted mid-turn runs its next turn in `plan`
    (core4#8).
22. Agentless host drive (fake SSH server with a fake `claude` and fake `codex`): the CLI is spawned
    through `spawn({ streaming: true })` under the supervisor; a stream-local forward of
    the short socket of its process is requested and the MCP config is a stdio entry `koda-hook mcp
--socket <path>`; with a fake sshd that refuses stream-local but allows TCP forwarding, a
    `tcpip-forward` of `127.0.0.1:0` is used, `koda-hook` sends no body before the bridge's challenge
    proof verifies, a call without a valid per-message MAC (or replaying a used counter) gets 401, the session continues, and 100 such calls in a minute write one
    `runtime.bridge_rejected` audit row; a connection whose challenge proof verifies under another
    live process's key
    ends that session with `runtime.bridge_cross_session` (core4#6); a fake sshd that refuses both
    forwards yields mediation `none` for `claude-cli` and `runtime.bridge_forward_refused`, while
    the fake `codex` keeps `ask` through its channel-borne approval requests; dropping the link
    moves the handle to `exited`, the fake host's process group is gone within 15 s before any
    reconnect, and the run is held `offline` (§4.3, core4#5).
23. Two agents on different runtimes in one channel session have two `runtime_sessions` rows keyed
    `(session_id, agent_id)`; disposing one leaves the other `live`.
24. A fake claude `Bash` call is evaluated by L09 with classes `[execute]`; an unknown tool name is
    evaluated as `[execute, write, network]`.
25. `runtime.process_started` and `runtime.process_exited` are emitted once per process with the
    agent id and `cwd`. Readers accept earlier exit notices with no working directory (R2397).
26. A webhook-triggered (unattended, tainted from the start) run on a fake `codex` agent whose mode
    is `auto-edit` spawns with `approvalPolicy = untrusted`; an attended codex run in `auto-edit`
    that becomes tainted mid-run keeps its callbacks for that turn and uses `untrusted` from its
    next turn (fixture params spy), and one in an acknowledged `full-access` keeps its mode
    (R5844). (core3#9)
27. External runtime interrupts (fake ACP agent): an approval that expires while the agent waits on
    `request_permission` produces `interrupt('approval-expired')` and a `turn.completed` with
    `stopReason = 'interrupted'`; the next `send` carries the denial notice in `TurnInput.preamble`;
    pause produces `interrupt('user')`; a storage hold mid-turn produces `interrupt('hold')`.
    "Always allow" (core6#7; fake `codex` and fake ACP agent): the answer sent is `accept` /
    `allow_once`, never `acceptForSession` / `allow_always`; the next identical request still
    reaches `Guardrails.decide` and is allowed by the new L09 rule without a prompt; after the rule
    is deleted the next identical request asks.
28. Host credential choice (§5.1): a session on host H for an agent whose credential is local uses
    H's credential with the same probed account, else H's oldest `ok` one; with none, the run is
    held `runtime-unavailable` with `runtime.host_login_missing`.
29. Host sign-in (fake SSH server): `runtimes.addLogin { hostId, isolated: true }` creates the config
    dir under `~/.koda/n/<namespace>/cli/<crd_id>/` with mode 0700; `runtimes.signIn` opens a host
    terminal; a fake login that listens on `127.0.0.1:1455` on the host gets a local forward on port
    1455 while the terminal is open, closed when it exits; the probe then runs on the host; no code
    path reads files inside that dir (fs and SFTP spies).
30. Remote-core drive (fake host link): a bundle for a CLI agent carries no CLI token; a
    `full-access` dispatch with no covering acknowledgement for that host is sent at `auto-edit`
    (an acknowledgement for `local` does not count); a host that computes an unenforced set the
    bundle's `ackRows` do not cover (§2.5 order) caps the session and the mirror shows
    `runtime.full_access_capped`.
31. Acknowledgement coverage (§2.5): an acknowledgement of `{koda_sandbox: N, egress: N}` covers a
    session needing `{koda_sandbox: N}` and one needing `{egress: A}`, does not cover one needing
    `{scope: N}` (the dialog lists only `scope`), and covers nothing after
    `runtimes.revokeFullAccess`, after a `fullAccessAckVersion` bump, or when its `mac` is altered.
    Order (core4#9): an acknowledgement of `{egress: A}` does **not** cover a session needing
    `{egress: N}`; `acknowledgeFullAccess` with rows that do not cover the recomputed set of the
    given target fails `runtime.ack_stale`; an acknowledgement for `local` does not cover the same
    runtime on host H; it credits L09's unsandboxed acknowledgement for `local` only.
32. The "Not enforced by Koda" marker: `SessionView.notEnforced` is non-empty exactly while the
    effective mode is `full-access` and `unenforced_json` is non-empty, for local and mirrored
    sessions.
33. One-shot (fake `claude` and fake `codex` with `oneShot` true in a test `runtimes.json`): a title
    role call runs one no-tool invocation in an empty temp dir and records a ledger row with purpose
    `title`; a fake that times out at 60 s yields the degraded title for that call only.
34. Install terminal: `runtimes.openInstaller` opens a terminal whose input buffer holds the
    `installCommand` for the OS and has not been executed (PTY input spy); detection reruns when it
    exits.
35. ACP isolated home: an isolated ACP credential spawns with `HOME` and the `XDG_*` variables set
    to its dir and nothing else added; the system login spawns without them.
36. TCP bridge fallback (edge5#10; fake SSH server refusing stream-local forwarding): `koda-hook`
    sends no call body before the bridge's §5.14 challenge proof verifies under `bridgeKey`; a fake
    listener on the forwarded port that cannot prove the key receives no body; a response with a
    missing or wrong MAC is treated as `deny`.
37. No helper build (core5#6; fake POSIX host whose probe finds no `koda-hook` for its platform):
    `claude-cli` runs with mediation `none` under the `/bin/sh` supervisor (`posix.supervisor:
'sh'` on the host card); closing the exec channel's stdin, or 15 s without a heartbeat, kills
    the CLI's process group; a budget crossing and the kill switch hard-kill it.
38. Letters table (core6#5): for every runtime column, `guardrails.enforcement` returns exactly the
    letter of §5.9's letters table for each row (table-driven); a `codex` session in `full-access`
    reports `approval: N`; `unenforced_json` of a `claude-cli` (hook) session with `kodaSandbox`
    "no" is `{scope: N, denylist: N, koda_sandbox: N, egress: N}` and contains no `loops`,
    `budgets`, `kill` or `redaction`.
39. External-instruction runs (core6#2, sessions6#3; fake `codex` and fake ACP agent with
    `audience = anyone`): with no `external_runtime_acks` entry an external event is not run, is
    recorded as for `only-me` and raises one inbox item naming the agent, the runtime and the
    target; with a covering entry the run starts with `cwd` and the only passed root
    `<outputDir>/external/<cnv_id>/` (params spy: `thread/start.cwd`, writable roots,
    `session/new.cwd`), `approvalPolicy = untrusted` on codex, no `CLAUDE.md`/`AGENTS.md` and no
    library skill in that folder, and a bridge exposing none of the tools L09 §5.6.1 withholds; a
    native agent needs no entry; a `full-access` acknowledgement of the same runtime does not cover
    the external event.
40. Process cap (core6#17): with `runtimes.maxProcesses = 2`, two busy CLI sessions and one idle
    one, a new start disposes the idle handle; with two busy and none idle, a third run is
    `held(task-limit)` and dispatches when one process exits.
41. Guarantees with no criterion so far (core6#18): a hook request whose decision is `ask` stays
    open past the 10 s deadline until the approval is answered, while a bridge that does not start
    answering within 10 s yields a deny; a fake runtime that reports no usage is hard-killed at the
    per-turn duration cap (fake clock, `runtimes.turnCapMinutes = 1`); `blocked: true` arriving in
    `runtimes.json` lets a running session finish its turn, then stops it, and starts no new turn;
    an isolated credential whose probed account equals the system login's shows "This is the same
    account as your system login"; removing a host credential while the host is offline deletes its
    config dir at the next connect (fake SSH server, SFTP spy).
42. Taint marks for CLI writes (agents6#2): a tainted run on a fake `claude` whose mediated `Write`
    of `notes.md` is allowed records a `tainted_files` mark with that path and the file's sha256
    read after the call; the same file written by a fake CLI with no mediated call inside the
    scanned output folder is marked through L14's scan.
43. Detection safety (storage6#6): a `runtime_installs` row with `path_source = 'user'` pointing at
    a fixture script inside the workspace folder is never executed (marker file absent) and the
    detection result is `runtime.not_executable`.
44. One-shot `codex` (core6#12): the one-shot invocation sends `approvalPolicy: 'untrusted'` and
    declines every command and file-change request the fake app-server sends.
45. Programs of vendors over ACP (R5912, R5914): for each row of the table in §5.7, a peer with the recorded answers of
    the real program is found, signed in to from Koda in an isolated home, reports signed out and signed in, and
    lists its models under their own names. The session gets the mode, options and variables of `runtimes.json` before
    the first prompt. A program that refuses them, or a Koda mode that the table does not have, starts no session.
46. Search path (R5913): a CLI whose first line is `#!/usr/bin/env node`, in a folder that only the list of places knows,
    reports its version, signs in and runs when the app itself has an empty `PATH`.
47. Calls that Koda ended by itself (R5850–R5858). With the frames of the real Codex: a call of
    `koda` needs no second yes, and a question about a tool of another server reaches
    `Guardrails.decide` with the server, the tool and its arguments; every server request has an
    answer; a question of a helper thread is answered; a message without deltas is shown. A call
    that waits for the person holds back no other call, and one that fails ends no other. A failed
    call says what the tool said, and only a restart says that Koda closed. A row and an approval
    name `koda · agent create`.

### 10.1 Manual checklist (per pinned CLI version, before each release that changes `runtimes.json`)

Tagged `manual`; run by the M6 owner on macOS and Windows (core#42):

1. The detected flags (`--effort`, `--permission-prompt-tool`, `--include-partial-messages`,
   `auth status`, HTTP hooks) match the real `--help` output.
2. The mediation path recorded in `runtimes.json` blocks a `Bash` call when Koda answers `deny`.
3. The bridge token mechanism (`bridgeTokenVia`) works and nothing token-like appears in `ps`.
4. Sign-in through `runtimes.signIn` completes in the vendor's own flow; the probe turns `ok`.
5. The nested-sandbox result recorded in `kodaSandbox` holds on that OS (a sandboxed command cannot
   write outside the roots and the CLI still runs its own sandboxed commands).
6. `--resume` / `thread/resume` / `session/load` reattach after killing the process.
7. On a Linux host and a macOS host (agentless and remote-core): the CLI runs, a `deny` from Koda
   blocks a `Bash` call, sign-in through the host terminal completes, and `codex login`'s localhost
   callback reaches the host through the sign-in forward.
8. `oneShot`, `isolatedHome` and `copilotTransport` values recorded in `runtimes.json` hold.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Requests satisfied by L04 (`provider_credentials.host_id` and the per-machine login index, L04
§2.2), L18 (catalogue rows, L18 §2.6), L20 (`terminals.spawnForSignIn` with `hostId` and
`prefill`, L20 §3.2), L24b (paths, forwarding refused, sign-in forward, bundle `runtime` member,
`runtimes.list { hostId }` in place of `hosts.runtimes`, §2.6 and §5.31 there), L26 (runtime keys,
L26 §5.1) and L29 (`koda-hook` for every host platform, L29 §5.2) were removed; R34 is replaced by
R59 (§5.14). L12's request (the skill directory each CLI reads) is in the M6 spike below. Round 6's
request to L18 §2.6 (`runtime.bridge_rejected { hostId, sessionId, count }`, `targetKey` on the
`full_access` events, `runtime.bridge_attacked` removed) is applied there. Round 7 (review 05):
the POSIX `/bin/sh` supervisor tier when no helper exists (core5#6; L24b §5.6 owns it), the TCP
fallback's mutual challenge and response MAC (edge5#10; L24b §5.14/§5.31 own the transport), and
`runtime.full_access_capped` as a session event in L06 §3.4 (core5#10). Round 8 (review 06): the
letters table and the counted-row rule (core6#5, §5.9, §5.15), never forwarding a session-wide
grant (core6#7, §5.6), the process cap (core6#17, §5.12), external-instruction runs on CLI runtimes
(core6#2, guardrails6#2, sessions6#3; §5.7 rule 4, §5.16 — L09 §5.6.1 owns the rule, L10 §5.5 the
dialog and `external_runtime_acks`, L07 §5.11 the context, L12 §3.3 the skills), taint marks for
mediated CLI writes (agents6#2; L09 §5.15 effect 5 owns the port, L14 §5.6 the scan), detection
never runs a candidate in the workspace folder and imports drop `runtime_installs` (storage6#6;
L02 §5.10 owns the list). Open:

- **M6 spike** — filled `runtimes.json` `minVersion`, `mediation`, `bridgeTokenVia`,
  `oneShot`, `isolatedHome`, `copilotTransport`, `installCommand`, `fullAccessAckVersion`;
  confirmed the §5.9.2 tool names per pinned CLI, the one-shot flags of §5.13, and the skill
  directory each CLI reads in its working root, which L12 §5.6 materialises into (L12 §11). It also
  confirmed each CLI's permission-callback timeout can be set above L09's longest approval expiry
  (§5.12); where it cannot, the adapter records the limit in `runtimes.json` and L06 treats the
  callback's own timeout like row 12a. `kodaSandbox` stayed without a measurement (§5.9.1, R5650).

### Contracts (coordinator, at the owning milestone)

- M3 (pulled forward from M6 by R103, Q1; the native runtime fills them, `notEnforced = []`):
  `RuntimeKind`, `RuntimeCapabilities` (with `oneShot` and `fullAccess`),
  `EnforcementRow { guardrail, level: 'M'|'O'|'A'|'N', noteKey }` (`level` from §5.9's letters
  table only), `SessionView.notEnforced:
string[]`; domain `PermissionMode` unchanged; `InterruptReason` gains `'hold'` (§3.1, L06 §4.1
  row 31a). The error codes of §6 stay M6 (R18).
- Round 6 (review 04): `runtime_full_access_acks.target_key` and index `(runtime, target_key,
revoked_at)`; `runtimes.acknowledgeFullAccess` input `{ target: { sessionId } | { agentId,
hostId? }, rows, ackVersion }`; `runtimes.revokeFullAccess` input `{ runtime, hostId? }`; error
  `runtime.bridge_cross_session` (replaces `runtime.bridge_attacked`); audit event
  `runtime.bridge_rejected { hostId, sessionId, count }` (rate-limited, L18 §2.6 catalogue; the
  event `runtime.bridge_attacked` is removed there).
