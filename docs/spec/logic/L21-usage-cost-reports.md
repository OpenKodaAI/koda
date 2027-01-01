# L21 — Usage, cost and reports

Milestone: M2 (ledger, cost, purposes), M3 (every engine call recorded, today's numbers, spend port
for L09), M8 (reports, projection, plan cost, alert rules, reconciliation suite), M10 phase 2
(ledger mirroring from host Cores, R29).

## 1. Purpose and scope

L21 specifies:

- the **`usage_events` ledger**: one append-only row per usage report — one model call on the native
  runtime, one model per turn on CLI runtimes — from every runtime and every purpose, flagged
  `estimated` when usage had to be estimated;
- **cost**: computed from the versioned price rules of L04 §2.5, preferring provider-reported cost,
  and always split into **billed** (money charged to an API key) and **API-equivalent** (what
  subscription work would cost at API prices; nobody charged it). The two are never added into one
  figure;
- the **spend port** L09 reads to enforce budgets, the month **projection**, and the reporting
  queries over L09's budgets;
- the SQL-backed definition of **every field of `UsageReport`** (`domain/reports.ts`) and of the
  Reports screens (`docs/spec/12-reports.md`), `TodayUsage` (status bar, L22) and the ledger fields of
  `AgentStats`;
- **plan cost** in reports from the plans the user entered (L04 §2.8);
- **usage alert rules** ("Notify me at N%") over L04's usage windows;
- **ledger mirroring** from remote host Cores (R29);
- **reconciliation invariants** proven by tests.

Out of scope: price rules, usage windows and plan data (L04); budgets — the `budgets` table,
scopes, defaults, basis, warn ratio, evaluation state, the pre-call estimate formula and what happens
when a limit is reached (L09 §2.3, §5.13; L05 §5.9 for the CLI hard kill); the status bar (L22); the
non-ledger agent stats `messages` and `tasksDone` (L10 §5.6.3); inbox kinds and notification
delivery (L25); the host link and mirror sessions (L24b, L06).

Screens served: `/reports` (Overview, Models, Agents, Sessions, Limits, Export), the status bar
Today item (through L22), the agent overview stats, the Reports budget card (whose limit is written
through L09).

## 2. Data model

### 2.1 `usage_events` (the ledger; append-only facts)

L07 assigns a distinct key to each summary attempt and each reduction call (R279).
Each call has purpose `compaction` and keeps session attribution. The applied summary links
the final successful event when one is available. Earlier calls stay in the ledger.

| Column                                               | Type    | Null | Default | Notes                                                                                                                                    |
| ---------------------------------------------------- | ------- | ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                 | TEXT PK | no   |         | `use_…`; for mirrored rows, the id the host assigned (§5.12)                                                                             |
| `at`                                                 | INTEGER | no   |         | ms, end of the call or turn                                                                                                              |
| `started_at`                                         | INTEGER | no   |         | ms, start of the call or turn                                                                                                            |
| `idempotency_key`                                    | TEXT    | no   |         | `<run or job id>:<step>:<attempt>:<model_slug>:<report_seq>` (§5.2); `UNIQUE` — a replayed write is ignored                              |
| `origin`                                             | TEXT    | no   | `local` | `local` \| `host` (mirrored from a host Core, §5.12)                                                                                     |
| `purpose`                                            | TEXT    | no   |         | closed enum, §5.1                                                                                                                        |
| `runtime`                                            | TEXT    | no   |         | `native` \| `claude-cli` \| `codex` \| `copilot` \| `acp` \| `embedder`                                                                  |
| `source`                                             | TEXT    | no   |         | `api` \| `subscription` \| `local`                                                                                                       |
| `provider_id`                                        | TEXT    | yes  |         | `prv_…`; null only for the on-device embedder                                                                                            |
| `credential_id`                                      | TEXT    | yes  |         | `crd_…`                                                                                                                                  |
| `provider_brand`                                     | TEXT    | no   |         | snapshot (connection may be deleted later)                                                                                               |
| `provider_label`                                     | TEXT    | no   |         | snapshot                                                                                                                                 |
| `model_id`                                           | TEXT    | no   |         | `<prv_id>:<slug>` or `device:<model>`                                                                                                    |
| `model_slug`                                         | TEXT    | no   |         |                                                                                                                                          |
| `model_label`                                        | TEXT    | no   |         | snapshot                                                                                                                                 |
| `agent_id`                                           | TEXT    | yes  |         | null for work not done by an agent (titles of agentless chats, probes, embeddings of workspace knowledge)                                |
| `conversation_id`, `session_id`, `run_id`, `step_id` | TEXT    | yes  |         | L06 ids; `run_id` is also set on non-step rows a run triggered (§5.1)                                                                    |
| `parent_run_id`                                      | TEXT    | yes  |         | L06/L19: the run that started this run (workers, delegates)                                                                              |
| `root_run_id`                                        | TEXT    | yes  |         | the root of the run tree; equals `run_id` for a root run; null when `run_id` is null                                                     |
| `task_id`                                            | TEXT    | yes  |         | L17 (the root run's task for workers)                                                                                                    |
| `automation_id`, `automation_run_id`                 | TEXT    | yes  |         | L18 (`aut_`, `arn_`; the root run's for workers)                                                                                         |
| `project_id`                                         | TEXT    | yes  |         | `rep_…` of the session's project/worktree (L20)                                                                                          |
| `host_id`                                            | TEXT    | yes  |         | execution target (L00 §4.8); null = local                                                                                                |
| `fallback_hop`                                       | INTEGER | no   | 0       | 0 = the run's primary model; n = the n-th fallback hop L04 §5.9 took (local or on a host)                                                |
| `mirror_flag`                                        | TEXT    | yes  |         | mirrored rows only: `model_not_in_bundle` (model not in the host run's chain) or `cost_mismatch` (provider cost outside the band, §5.12) |
| `calls`                                              | INTEGER | yes  |         | model API calls in this row: 1 on the native runtime; null when the runtime reports per turn (§5.2)                                      |
| `input_tokens`                                       | INTEGER | no   | 0       | input that was neither read from nor written to cache                                                                                    |
| `cache_read_tokens`                                  | INTEGER | no   | 0       |                                                                                                                                          |
| `cache_write_5m_tokens`                              | INTEGER | no   | 0       |                                                                                                                                          |
| `cache_write_1h_tokens`                              | INTEGER | no   | 0       |                                                                                                                                          |
| `output_tokens`                                      | INTEGER | no   | 0       | includes reasoning                                                                                                                       |
| `reasoning_tokens`                                   | INTEGER | no   | 0       | subset of output, for display                                                                                                            |
| `audio_in_tokens`, `audio_out_tokens`                | INTEGER | no   | 0       |                                                                                                                                          |
| `image_count`                                        | INTEGER | no   | 0       | input images billed per image                                                                                                            |
| `tool_fees_json`                                     | TEXT    | no   | `'{}'`  | `{ web_search: 3, code_execution_seconds: 40 }`                                                                                          |
| `tokens_total`                                       | INTEGER | —    |         | **generated stored**: `input + cache_read + cache_write_5m + cache_write_1h + output` (audio counted inside input/output by providers)   |
| `cost_micro`                                         | INTEGER | yes  |         | null = no price known                                                                                                                    |
| `cost_source`                                        | TEXT    | no   |         | `provider` \| `computed` \| `runtime` \| `none`                                                                                          |
| `billed_micro`                                       | INTEGER | —    |         | **generated stored**: `CASE source WHEN 'api' THEN cost_micro ELSE 0 END` (null when an `api` row is unpriced)                           |
| `equivalent_micro`                                   | INTEGER | —    |         | **generated stored**: `CASE source WHEN 'subscription' THEN cost_micro ELSE 0 END` (null when unpriced)                                  |
| `price_rule_id`                                      | TEXT    | yes  |         | `prr_…` used (R1)                                                                                                                        |
| `price_rule_version`                                 | INTEGER | yes  |         |                                                                                                                                          |
| `price_tier`                                         | INTEGER | yes  |         | index of the tier applied; null = base                                                                                                   |
| `estimated`                                          | INTEGER | no   | 0       | 1 when any token count is an estimate                                                                                                    |
| `estimate_reason`                                    | TEXT    | yes  |         | `aborted` \| `no-usage` \| `partial`                                                                                                     |
| `status`                                             | TEXT    | no   |         | `ok` \| `error` \| `aborted`                                                                                                             |
| `error_code`                                         | TEXT    | yes  |         | `KodaError.code`                                                                                                                         |
| `latency_ms`, `ttft_ms`                              | INTEGER | yes  |         |                                                                                                                                          |
| `local_bucket`                                       | TEXT    | no   |         | `YYYY-MM-DDTHH` in the workspace time zone at insert (derived; §5.6)                                                                     |
| `local_weekday`                                      | INTEGER | no   |         | 0 = Monday … 6 = Sunday (derived)                                                                                                        |

Indexes: `(at)`, `(agent_id, at)`, `(provider_id, at)`, `(model_id, at)`, `(project_id, at)`,
`(session_id)`, `(run_id)`, `(root_run_id)`, `(automation_run_id)`, `(task_id)`, `(local_bucket)`,
`UNIQUE(idempotency_key)`. Fact columns are immutable (no `UPDATE` statement on them exists in the
code; a test greps). The two derived columns are rewritten only by the time-zone rebuild (§5.6).

### 2.2 `usage_cumulative` (state for cumulative reports)

`(runtime TEXT, thread_ref TEXT, model_slug TEXT, totals_json TEXT, updated_at INTEGER, PRIMARY KEY
(runtime, thread_ref, model_slug))` — the last cumulative totals a CLI thread reported (codex), so a
delta survives a Core restart (§5.2). Updated in the same transaction as the row it produced; rows
untouched for 7 days are deleted.

### 2.3 `usage_hourly` (projection; rebuildable from `usage_events` for buckets inside raw retention, §5.7)

Maintained in the same transaction as each insert. Primary key: `(local_bucket, provider_id,
credential_id, model_id, agent_id, project_id, source, purpose)` with nulls stored as `''`.
Columns: `local_weekday`, `rows` (ledger rows), `requests` (`Σ COALESCE(calls, 1)`), `cli_turns`
(rows with `calls` null), `input_tokens`, `cache_read_tokens`, `cache_write_tokens` (5m + 1h),
`output_tokens`, `tokens_total`, `billed_micro` and `equivalent_micro` (sums of non-null values),
`unpriced` (rows with null `cost_micro`), `estimated` (rows), plus snapshot labels of the latest row.
Reports and the agent-day/month spend read this table except where §5.9 says "raw".

### 2.4 `usage_alert_rules` and `usage_alert_state`

`usage_alert_rules(provider_id TEXT PK /* FK provider_connections ON DELETE CASCADE */, enabled
INTEGER NOT NULL DEFAULT 1, threshold REAL NOT NULL DEFAULT 0.8 /* one of 0.5, 0.7, 0.8, 0.9 */,
updated_at INTEGER)`. Replaces `alerts` in `reports-store.ts`. A connection without a row uses the
defaults.

`usage_alert_state(provider_id TEXT, credential_id TEXT, window_key TEXT, period_key TEXT, fired_at
INTEGER, PRIMARY KEY (provider_id, credential_id, window_key))` — the period an alert last fired
for, so a restart neither re-fires nor forgets (§4.2). `period_key` = the window's `resets_at` as
ms, or `'open'` when unknown.

### 2.5 `usage_projection_state`

One row: `(id INTEGER PK CHECK (id = 1), zone TEXT, target_zone TEXT, cursor TEXT, frozen_before
TEXT)`. `zone` is the zone of the buckets that are not frozen. It is `null` while rows are in more
than one zone: a move that another one replaced half way, or rows from before this table existed.
`target_zone` and `cursor` are set while rows move to another zone (§5.6): `cursor` is the last
ledger row moved. `frozen_before` is
the first bucket that still has all of its raw rows (§5.7), `null` before the first deletion. An
export and a restore keep the three tables: an old alert row names an old period, so it holds back
nothing.

### 2.6 Tables owned elsewhere

Budgets: the single `budgets` table is L09's (§2.3 there; R3). Plans: `plan_periods` and the
bundled plan list are L04's (§2.8 there). L21 defines no budget or plan table.

## 3. Contract

| Name                   | Kind    | Input                                                                                                     | Output                                                                                                                                                          | Principal      | Errors                 |
| ---------------------- | ------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ---------------------- |
| `reports.usage`        | query   | `{ range: ReportRange, agentId?, modelId?, projectId? }`                                                  | `UsageReport`                                                                                                                                                   | remote-allowed | `usage.invalid_filter` |
| `reports.series`       | query   | `{ range, dimension: 'provider' \| 'model' \| 'agent' \| 'project', id, agentId?, modelId?, projectId? }` | `UsagePoint[]` for one breakdown row (§5.9.2 definitions)                                                                                                       | remote-allowed | `usage.invalid_filter` |
| `reports.sessions`     | query   | `{ range, agentId?, modelId?, projectId?, status?, query?, cursor?, limit≤100 }`                          | page of `SessionUsageRow`                                                                                                                                       | remote-allowed | `usage.invalid_filter` |
| `reports.sessionSteps` | query   | `{ sessionId }`                                                                                           | `{ steps: SessionStep[], overhead: Usage }` (§5.9.8)                                                                                                            | remote-allowed | `usage.not_found`      |
| `reports.limits`       | query   | —                                                                                                         | `{ providerId, windows: UsageWindow[], history: Record<windowKey, number[]>, rule: { enabled, threshold } }[]`                                                  | remote-allowed | —                      |
| `reports.export`       | command | `{ range, filters, format: 'csv' }`                                                                       | `{ blobId, rows, truncated }` (raw events, one row per ledger row; a command because it stores a file; `truncated` when rows of the range were already deleted) | local-only     | `usage.invalid_filter` |
| `usage.today`          | query   | —                                                                                                         | `TodayUsage` (§5.9.9)                                                                                                                                           | remote-allowed | —                      |
| `usage.agentStats`     | query   | `{ agentId }`                                                                                             | ledger fields of `AgentStats` (§5.9.10)                                                                                                                         | remote-allowed | `usage.invalid_filter` |
| `usage.costOf`         | query   | exactly one of `{ rootRunId }`, `{ automationRunId }`, `{ taskId }`, `{ sessionId }`                      | `Usage & { truncated: boolean }` (raw; `truncated` when rows older than retention were deleted)                                                                 | remote-allowed | —                      |
| `usage.setAlertRule`   | command | `{ providerId, enabled?, threshold? }`                                                                    | rule                                                                                                                                                            | remote-allowed | `usage.invalid_filter` |

`Usage` is the shared aggregate shape: `{ tokens, inputTokens, outputTokens, cachedTokens, requests,
cliTurns, billedUsd: number | null, equivalentUsd: number | null, unpricedRequests,
estimatedRequests }`. A money component is `null` when the aggregate contains rows of that source
and none of them is priced; it is `0` when the aggregate has no rows of that source (§5.3).

PNG export of charts is rendered by the client from the same data; the Core has no image export.
An id is a valid filter when its owner knows it or when a call was ever made with it, so the past of a
deleted agent, model or project stays readable. Any other id is `usage.invalid_filter`. `usage.costOf` names
work and not a filter: work without a call costs nothing yet, which is an answer (R4422).

Budget limits are read and written through L09 (`guardrails.budgets`, `guardrails.setBudget`); L21
has no budget command.

**Internal ports** (not RPC; injected in `core/api/compose.ts`):

| Port                                                              | Used by                           | Contract                                                                                                                                                                                                  |
| ----------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `record(event: UsageEventInput, tx?): { usageEventId, recorded }` | L05, L06, L07, L11, L13, L14, L04 | synchronous insert on the writer thread, in the caller's write transaction when given; the only way local rows are created; `recorded = false` for a replayed key                                         |
| `mirror(hostId, rows: MirroredUsageRow[]): { inserted, ignored }` | L24b                              | idempotent insert of host rows (§5.12)                                                                                                                                                                    |
| `spend(q)`                                                        | L09                               | `{ billedMicro, equivalentMicro, unpricedRequests, tokens, estimatedRequests }` for `{ scope: 'run', rootRunId }`, `{ scope: 'agent-day', agentId, day }` or `{ scope: 'workspace-month', month }` (§5.4) |
| `maxNextCallCost(modelId, inputTokens, maxOutputTokens)`          | L09                               | `{ micro: number \| null }` — §5.3 applied to that call at the current price rule; `null` when the model has no price, 0 for a local one                                                                  |
| `dailySpend(from, to)`                                            | L09, §5.5                         | per local day `{ day, billedMicro, equivalentMicro }`                                                                                                                                                     |

**Domain events.** Persisted (catalogue L18 §2.6): `usage_alert.triggered { providerId,
credentialId, windowKey, used, threshold }` and `usage.mirror_flagged { hostId, runId, usageEventId,
reason: model_not_in_bundle·cost_mismatch }` (§5.12). Bus-only: `usage.recorded { usageEventId, runId?,
rootRunId?, agentId?, billedMicro, equivalentMicro }`, coalesced to the `usage` change topic at most
once per second. `record` refuses attribution the event could not carry: `agentId` is an `agt_`
id and every other attribution ref is at most 64 characters (`UsageEventInput`). L21 emits no budget events (L09 owns `budget.warned` and `budget.exceeded`).
Consumed: `runtime.usage_reported` (L05), engine step completion (L06), `usage_window.updated` and
`usage_window.reset` (L04), changes of the setting `timezone` (L26).

## 4. State machines

### 4.1 Usage event lifecycle

A row is written once, in state `ok`, `error` or `aborted`. There are no transitions; corrections
are new price-rule versions for future rows only. A mirrored row that arrives again is ignored.

### 4.2 Usage alert (per connection × credential × window)

| State \ Event                         | `usage_window.updated`, `used ≥ threshold`, rule enabled         | `usage_window.reset`, or an update whose `resets_at` differs from `period_key` | `used` drops below threshold with `resets_at` unknown | rule disabled                   | rule threshold changed |
| ------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------- | ------------------------------- | ---------------------- |
| `armed` (no state row for the period) | `fired`: write `usage_alert_state`, emit `usage_alert.triggered` | `armed`                                                                        | `armed`                                               | `off`                           | `armed`                |
| `fired`                               | `fired` (no re-emit)                                             | `armed` (new period)                                                           | `armed`                                               | `off`                           | `armed`, re-evaluated  |
| `off`                                 | —                                                                | —                                                                              | —                                                     | enabled → `armed`, re-evaluated | —                      |

Triggers: `system` on L04 events; rule changes by any principal allowed by §3. A window with
`used = null` never fires. One rule covers every credential of its connection; each credential's
windows fire independently.

## 5. Rules and limits

### 5.1 Purposes — every model call is recorded

`purpose` says why the call was made; the attribution columns say for whom. The enum is closed:

| `purpose`              | Emitted by                                                                                            | Attribution                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `chat`                 | each step of an agent run in a conversation, task or channel (L06, L17, L19)                          | agent, conversation, session, run tree, step, task, project                          |
| `sub-agent`            | `channel_assign` and `delegate` worker runs (L19 §5.8; a `mention` worker answering a user is `chat`) | the worker agent and run; `parent_run_id`, `root_run_id`; root's task and automation |
| `automation`           | automation and routine runs (L18)                                                                     | as `chat`, plus `automation_id`, `automation_run_id`                                 |
| `routing`              | the workspace lead's routing run for "Let {lead} decide" (L17); who of a channel answers (L19 §5.1.1) | lead agent, run, task; conversation, session and the run that waited                 |
| `review`               | reviewer runs (L20)                                                                                   | as `chat`                                                                            |
| `explain-failure`      | CI failure explanation (L20)                                                                          | as `chat`; project                                                                   |
| `title`                | conversation and session titles (L06)                                                                 | as `chat`, without a step; agent if any (R4672)                                      |
| `handoff`              | handoff summaries on model switch (L06)                                                               | session; the triggering run                                                          |
| `compaction`           | L07 summarise-and-continue, provider-native compaction calls                                          | session; the run that triggered it (null for a manual compaction outside a run)      |
| `token-count`          | provider token-count calls (L07)                                                                      | session; the triggering run                                                          |
| `embedding`            | L11, L13 indexing and queries                                                                         | agent or null; the run when a tool call in a run caused it                           |
| `memory-consolidation` | L11                                                                                                   | agent                                                                                |
| `transcription`        | voice input (L14)                                                                                     | conversation                                                                         |
| `speech`               | read aloud (L14)                                                                                      | conversation                                                                         |
| `ocr`                  | text recognition of knowledge pages with a model (L13 §5.2.1)                                         | agent; knowledge item in `step_id` as `kno_…`                                        |
| `probe`                | CLI auth probe (L05)                                                                                  | credential only                                                                      |
| `connection-test`      | provider test that needed a generation (L04)                                                          | credential only                                                                      |

Not purposes: `precheck` (automation prechecks make no model call, R22), `summary` (automation and
run summaries are the first line of the final text, L18), `tool-model` (no model-backed tool exists
in the specs). Rows of non-run purposes carry the `run_id` and `root_run_id` of the run that caused
them, so per-run spend includes them (§5.4).

**One-shot CLI jobs (R3382).** Once an adapter invocation starts, record one
subscription row for its report with the chosen login and the triggering
purpose (`title`, `handoff` or `memory-consolidation`). Use `calls = null`
for the turn. Keep reported zeroes distinct from missing usage. Pass
`usage = null` for the latter so §5.8 applies, including on a timeout.
Retry a failed ledger write once with the same job key and timestamp.
Rejecting a job before invocation creates no generation row. Provider-net
remains the sole recorder of native one-shot calls.

Rule: the engine's model-call wrapper takes `purpose` as a required argument; a call without one does
not compile (contract type), and a CI test enumerates every call site through the wrapper's fake and
asserts one ledger row per call per purpose.

### 5.2 Rows per report and normalising usage

**One row per usage report.** What a report covers depends on the runtime:

| Runtime          | Report                                                                                     | Rows                   | `calls`                |
| ---------------- | ------------------------------------------------------------------------------------------ | ---------------------- | ---------------------- |
| native           | the AI SDK `usage` of one model call                                                       | 1 per call             | 1                      |
| `claude-cli`     | `result.modelUsage` at turn end: one entry per model used in the turn                      | 1 per model entry      | null                   |
| `codex`          | `thread/tokenUsage/updated` per turn: per-turn values when present, else cumulative totals | 1 per turn and model   | null                   |
| `copilot`, `acp` | as the runtime reports (L05)                                                               | 1 per report and model | as reported, else null |
| embedder         | one batch                                                                                  | 1 per batch            | 1                      |

**Idempotency key.** `<run or job id>:<step>:<attempt>:<model_slug>:<report_seq>`, where
`report_seq` is the 0-based index of the report for the same run/job, step, attempt and model, in
arrival order. Two models in one claude turn therefore give two rows with different keys; a
replayed delivery of the same report after a crash has the same key and is ignored.

**Cumulative reports.** When a runtime reports only cumulative totals for a thread (codex `total`
without `last`), the row is `current − previous` per field, where `previous` comes from
`usage_cumulative` for `(runtime, thread_ref, model_slug)` (0 when absent); the new totals are stored
in the same transaction. If any field of the delta is negative (the runtime restarted its counter),
the current totals are taken as the delta and the row is `estimated = 1`, `estimate_reason =
partial`.

**Requests.** `requests = Σ COALESCE(calls, 1)`. For CLI runtimes a request is a **turn, not a model
call** (a turn may contain many calls the CLI does not report); reports state "includes N CLI turns,
counted as one request each" whenever `cliTurns > 0`.

**Field mapping.**

| Source                  | `input_tokens`                                                                  | `cache_read`                        | `cache_write_*`                                                                                                                    | `output`       | `reasoning`                          |
| ----------------------- | ------------------------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------ |
| AI SDK 7                | `inputTokenDetails.noCacheTokens` (else `inputTokens − cacheRead − cacheWrite`) | `inputTokenDetails.cacheReadTokens` | `cacheWriteTokens`, split by TTL from Anthropic `cache_creation.ephemeral_5m/1h` provider metadata (`m2-verify`); unknown TTL → 5m | `outputTokens` | `outputTokenDetails.reasoningTokens` |
| claude CLI `modelUsage` | `inputTokens`                                                                   | `cacheReadInputTokens`              | `cacheCreationInputTokens` → 5m                                                                                                    | `outputTokens` | 0 (not reported)                     |
| codex `tokenUsage`      | `inputTokens − cachedInputTokens`                                               | `cachedInputTokens`                 | 0                                                                                                                                  | `outputTokens` | `reasoningOutputTokens`              |
| Copilot / ACP           | as reported; missing fields 0                                                   |                                     |                                                                                                                                    |                |                                      |

For a CLI thread, derive the stored thread reference from the credential, session, agent and
runtime thread id (R3083). An id reused by a different account or agent cannot inherit another
thread's baseline. Replaying the same ledger key leaves the baseline unchanged.

Every report is Zod-validated at the boundary; negative or non-integer values are clamped to 0 and
logged (field names only). The same holds for tool-fee call counts; `<kind>_seconds` may be
fractional and is dropped (logged the same way) above 10⁹ s. `startedAt` and `at` are refused past
8.64 × 10¹⁵ ms, the last instant a `Date` holds, so no bound value can fail inside `record`.

### 5.3 Cost computation: billed and API-equivalent

The Core and the scripted transport use the same pure calculation for steps 1–3 in
`contracts/lib/usage-cost` (ADR 0023). Only the Core selects authoritative prices and
writes ledger rows. A desktop projection must never reconstruct a billed amount.

For one row with rule R (L04 §2.5, `priceRuleAt(model, started_at)`):

1. `prompt = input + cache_read + cache_write_5m + cache_write_1h`.
2. Tier: the tier with the largest `aboveTokens < prompt`, else base. Its components override base
   field by field for the **whole** request.
3. `cost_micro = round_half_up( Σ_k tokens_k × price_k / 1_000_000 ) + images × perImage + Σ tool
fees`, computed with integer arithmetic (BigInt for the product), rounded once per row.
   Missing component prices: `cacheRead` absent → `input` price; `cacheWrite5m` absent → `input`;
   `cacheWrite1h` absent → `cacheWrite5m`; audio absent → input/output price.
   Audio tokens are a subset of input/output (§2.1 `tokens_total`): `audio_in` is priced at
   `audioIn` and the rest of `input` at `input` (likewise output). `imageIn.perMTok` adds nothing
   per image (the image tokens are inside `input`). Tool fees (`tool_fees_json`): a key `<kind>` is
   a call count × `toolFees[kind].perCallMicro`; a key `<kind>_seconds` is billed seconds ×
   `perHourMicro` / 3600, inside the single rounding; a kind the rule does not list adds nothing.
4. Preference: (a) **provider-reported** billed cost (OpenRouter `usage.cost`, any provider that
   returns cost) → `cost_source = provider`; else (b) **computed** from R → `computed`; else (c)
   **runtime-reported** estimate (claude CLI `total_cost_usd` share per model) → `runtime`; else
   `cost_micro = null`, `none`. `price_rule_id`/`price_rule_version`/`price_tier` are set only on
   `computed` rows (the rule that produced the figure).
5. `source = local` → `cost_micro = 0`, `cost_source = computed`, no rule.
6. `source = subscription` → the value is the **API-equivalent** (what it would cost by API); it is
   never billed money.

**The split.** `billed_micro` is the cost of `api` rows (API keys and keyed custom endpoints: money
the provider charges the user). `equivalent_micro` is the cost of `subscription` rows. Every money
figure L21 returns is a pair `{ billed, equivalent }` (views: `billedUsd`, `equivalentUsd`); no
query, view, export column or event carries their sum. "Unknown stays unknown": a component is
`null` when every row of its source in the aggregate is unpriced, and `unpricedRequests > 0` marks
a partial figure otherwise.

The direct Anthropic API lists [web search fees](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)
separately from token charges. As verified on 2026-12-16, USD 10 per 1,000 searches yields
10,000 micro-USD per search. Include this component in the catalogue rule for direct,
tool-capable models with known input and output prices. A missing rule stays missing.
Other providers and user-defined price rules never inherit that rate.

For native search (R280), read the provider's cumulative
`usage.server_tool_use.web_search_requests` from the stream. Use the highest valid count
once in `toolFees.web_search` on the originating model attempt. Each retry has its own usage
row. The receipt and citation counts never supply a missing measurement. A tool step for the
same action adds no separate charge.

### 5.4 Spend for budgets (port for L09)

L09 owns budgets (R3): the `budgets` table, scopes, defaults, `basis`, warn ratio, the
persisted evaluation state, the pre-call estimate formula and the hold, approval or kill (L09
§5.13). L21 only answers "how much has been spent", always as the split plus tokens:

| Scope             | Rows                                                                                  | Read from                                 |
| ----------------- | ------------------------------------------------------------------------------------- | ----------------------------------------- |
| `run`             | `root_run_id = :rootRunId` — the whole tree, including the non-step rows it triggered | raw `usage_events`, index `(root_run_id)` |
| `agent-day`       | `agent_id = :agentId` and `local_bucket` in `:day` (`'YYYY-MM-DDT00'`…`'T23'`)        | `usage_hourly`                            |
| `workspace-month` | `local_bucket` in `:month`                                                            | `usage_hourly`                            |

- Reading `usage_hourly` is exact: it is maintained in the same transaction as each insert.
- `tokens` and `unpricedRequests` let L09 bound runs on unpriced models by tokens instead of money
  (work#2).
- `maxNextCallCost` applies §5.3 to `input = inputTokens`, `output = maxOutputTokens`, no cache, at
  the current rule; which tokens L09 passes is L09's formula.
- External runtimes report after each turn; L09 calls `spend` on `usage.recorded` (L05 §5.9 hard
  kill).
- As built (`core/usage/spend.ts`): no in-flight estimate is added to `spend`. A call that has not
  reported has no row. L09 prices the next call itself (`maxNextCallCost`) and keeps the estimates
  of the calls that are on their way until `record` has written their rows (§5.13 there, R5755); a
  call cut short is an `estimated` row (§5.8) counted as soon as it is written. For `run`, `tokens` is exact from the
  raw rows; `usage_hourly` keeps no per-row cost, so for `agent-day` and `workspace-month` a group
  with any unpriced row counts all of its input and output tokens (an upper bound: a token limit
  can trip earlier, never later). `unpricedRequests` counts ledger rows.
- Mirrored host rows are returned by `spend` when they arrive (§5.12). How L09 combines them with
  the cap committed for a live host run, so that a run's spend is never counted twice, and which
  caps the bundle carries, are L09's (§5.13, §5.20; edge3#8); L21 adds no host-specific rule.

### 5.5 Projection (`budget.projected`)

For each money component c ∈ {billed, equivalent} the basis of L09's workspace-month budget uses:
`projected_c = spent_c + rate_c × remainingDays`, where `spent_c` is month-to-date, `rate_c` = spend
of the last `min(7, elapsedDays)` local days ÷ `max(1, min(7, elapsedDays))` (today counts as the
elapsed fraction of the day, and the divisor is at least 1 day), and `remainingDays` = remaining
days of the month including the remainder of today. While less than one local day of the month has
elapsed, `projected_c` is `null` (shown as "not enough data", key `reports.projection_not_enough_data`),
so the first call of the month never projects a month of it. With no spend, `projected_c = 0`.
Components are never added.

### 5.6 Time and buckets

- The workspace time zone is the setting `timezone` (L26; `auto` = the OS zone). `local_bucket`
  and `local_weekday` are computed at insert with it. Agent-day and workspace-month budgets
  use the same zone resolver and injected clock as the ledger and the Today view.
- The Core compares the resolved zone with the stored one at start and when the setting or the zone
  of the machine changes (R4402). The runtime keeps the zone it read first, so the Core makes it read
  the zone again once a minute and when the computer wakes, and not on every read (R4673). On a difference, a background job moves the raw rows in batches. In
  one transaction for each batch it writes the two derived columns, takes the contribution of each
  row out of its old bucket and adds it to the new one. The projection equals the raw rows after
  every batch, so no row is lost or counted twice. The newest rows move last. Until the move ends,
  and also before it was noticed, budgets and `usage.today` do not read the stored buckets of a day or
  a month. They read the ledger rows between its first and its last instant in the current zone, so
  they never show less than was spent (R4665). A report can place a row in its old hour until the move
  ends, and is then read again. New rows use the target zone. The
  job resumes from `cursor` after a restart (R4401). Frozen rows (§5.7) keep their zone, and a row
  that would move into a frozen bucket stays where it is.
- A DST fall-back hour maps both clock hours to one bucket; spring-forward has no bucket for the
  missing hour. Both are accepted and tested. The hourly series has one point for each distinct
  bucket, so 24 hours that repeat one give 23 points (R4406). A clock that changes at a quarter to the
  hour (Pacific/Chatham) also repeats two hours or cuts one to 15 minutes. Each of them is still one
  point, dated at its first instant, and the points add up to the totals (R4674).
- Ranges (now = clock time, `B(t)` = local bucket of t):
  - `24h`: buckets `B(now − 23 h) … B(now)` (24 hourly points).
  - `7d`, `30d`, `90d`: local days `today − (N−1) … today` (N daily points; today partial).
  - Previous period: the same number of buckets immediately before.

### 5.7 Retention

Rows are deleted by whole buckets, and `frozen_before` keeps the bound (R4403). That stored bound, not
the setting, decides which buckets are frozen and when an answer is `truncated`: a user can raise the
setting after a deletion. Raw `usage_events` older than 400 days (range 90–3650, setting `usage.retentionDays`, L26) are
deleted after their `usage_hourly` rows are confirmed present; `usage_hourly` is kept forever
(~100 bytes per row). `usage_hourly` rows whose bucket is older than the raw retention cut-off are
**frozen**: the nightly drift check (invariant 6), the from-scratch rebuild and the time-zone
rebuild cover only buckets at or after the cut-off, never delete or rewrite a frozen row, and frozen
rows keep the zone they were written in (tasks-usage #12). Reports never need raw rows older than 180 days except Export and
`usage.costOf`, which state the cut-off (`truncated`).

### 5.8 Estimates

When transport fails after generated content starts (text, reasoning or tool input), the stream
was interrupted. Record `aborted` with the original error code. A provider's explicit `error`
finish remains `error`, even after content. For each attempt use its own reported counts when
available. A retry starts a new row, reusing the input count and counting only its own output.
L04 §5.10 links every row to its step through `usage.recorded`.

| Situation                                                                                               | Behaviour                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stream aborted by user, kill or error, provider returned usage                                          | use it; `status = aborted`, `estimated = 0`                                                                                                                                                                                          |
| Stream aborted, no usage                                                                                | input = L07's count of the assembled request (provider token count if it was obtained, else the calibrated estimator); output = calibrated estimate of the streamed text and reasoning; `estimated = 1`, `estimate_reason = aborted` |
| Call completed without usage                                                                            | same estimate; `estimate_reason = no-usage`                                                                                                                                                                                          |
| Call failed (`error`) before the vendor sent any part of a response (429, 401, 5xx, refused connection) | the request was rejected: zero counts, `estimated = 0`, cost 0 whatever the price (never `unpriced`); the prompt is never estimated                                                                                                  |
| Call failed (`error`) after the response began, no usage                                                | the estimate of row 2; `estimate_reason = no-usage`                                                                                                                                                                                  |
| CLI reported only totals (no cache split)                                                               | all as input/output; `estimated = 1`, `partial`                                                                                                                                                                                      |
| Cumulative counter went backwards (§5.2)                                                                | current totals taken as the delta; `estimated = 1`, `partial`                                                                                                                                                                        |

If the usage write for a failed request throws, retry the same ledger event once with its original
idempotency key. If storage is still unavailable, log the missing write without vendor details.
The caller still receives the original provider error and reset hint. The stream emits a failed
part with a null row ID. A malformed successful HTTP response can be billable, so a one-shot
without reported counts records unknown usage rather than zero. A paid knowledge media attempt
whose complete request left the Core and whose response was lost also has unknown usage (R438).
A reboot never creates an additional ledger row from a recovery marker.

The streamed step and the one-shot apply the same rule (`provider-net/failure-usage.ts`): reported
usage wins (a cut after `finish-step` keeps it); an aborted one-shot has no step to estimate from, so
it is written unknown, never a computed 0. Estimated rows have cost computed normally. Reports count
them (`estimatedRequests`). When a call
returned no usage and nothing could count it (no L07 estimator, M2), the row is still written with
`estimated = 1`, token columns 0 and `cost_micro = null` (`none`, unless the provider or runtime
reported a cost): unknown, never a computed 0. `estimate_reason` is the caller's, else `aborted` for
an `aborted` row and `no-usage` otherwise.

### 5.9 Report field definitions

All queries run on a read-only worker connection (L02) over `usage_hourly` unless "raw". `F` is the
filter predicate: `agent_id = :agentId` / `model_id = :modelId` / `project_id = :projectId` when set.
`[a, b)` are the range's bucket bounds as `local_bucket` strings. Money leaves SQL as micro-USD
integers and becomes USD (`/ 1e6`) only in the view mapper. Every `Usage` aggregate below uses these
SQL expressions:

```sql
SUM(tokens_total) AS tokens, SUM(input_tokens + cache_write_tokens) AS input,
SUM(output_tokens) AS output, SUM(cache_read_tokens) AS cached,
SUM(requests) AS requests, SUM(cli_turns) AS cli_turns,
SUM(billed_micro) AS billed, SUM(equivalent_micro) AS equivalent,
SUM(CASE WHEN source='api' THEN rows - unpriced END) AS billed_priced_rows,
SUM(CASE WHEN source='subscription' THEN rows - unpriced END) AS equivalent_priced_rows,
SUM(CASE WHEN source='api' THEN rows END) AS api_rows,
SUM(CASE WHEN source='subscription' THEN rows END) AS subscription_rows,
SUM(unpriced) AS unpriced, SUM(estimated) AS estimated
```

`billedUsd` = `billed / 1e6`, or `null` when `api_rows > 0 AND billed_priced_rows = 0`; likewise
`equivalentUsd` (the **null rule**; every aggregate below applies it, per bucket for series points).

#### 5.9.1 `totals`

- `Usage` over `local_bucket >= :a AND local_bucket < :b AND F`, plus
  `activeAgents = COUNT(DISTINCT NULLIF(agent_id,''))` and
  `cacheHitRate = cached / (input + cached)`, `0` when the denominator is 0.
- `trend.x = (cur.x − prev.x) / prev.x` for `x ∈ { tokens, billed, equivalent, requests }` with the
  same query on the previous period; `null` when `prev.x` is 0 or null (UI shows "new").

#### 5.9.2 `series: UsagePoint[]`

`GROUP BY` bucket (`local_bucket` for 24h; `substr(local_bucket,1,10)` for days), filled with zero
points for empty buckets, ascending.

| Field                  | Definition                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `date`                 | bucket start as ISO-8601 with the zone offset                                                                              |
| `inputTokens`          | `input`                                                                                                                    |
| `outputTokens`         | `output`                                                                                                                   |
| `cachedTokens`         | `cached`                                                                                                                   |
| `billedUsd`            | `billed / 1e6`, with the null rule of §5.9 applied per bucket (a bucket whose only API rows are unpriced is `null`, not 0) |
| `equivalentUsd`        | `equivalent / 1e6`, null rule per bucket                                                                                   |
| `requests`             | `requests`                                                                                                                 |
| `billedByProvider`     | `billed` grouped additionally by `provider_id` (`''` → `device`)                                                           |
| `equivalentByProvider` | `equivalent` grouped additionally by `provider_id`                                                                         |

`reports.series` returns the same points restricted to one row of a breakdown
(`provider_id`/`model_id`/`agent_id`/`project_id = :id`), replacing the UI's synthetic `rowSeries`.

#### 5.9.3 `byProvider: ProviderUsageRow[]`

Grouped by `provider_id` over the range, then joined in the mapper with current connections and
credentials (L04).

| Field            | Definition                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| `id`             | `provider_id` (`device` for the on-device embedder)                                                     |
| `brand`, `label` | current connection; else the latest snapshot `provider_brand`/`provider_label`                          |
| `Usage` fields   | as §5.9 per provider                                                                                    |
| `local`          | connection kind `local`, or `device`                                                                    |
| `share`          | `{ billed, equivalent, tokens }`: the row's value ÷ the total of the same field; 0 when that total is 0 |
| `plan`           | present when the connection has, or had in the range, a `cli` credential: see below                     |

`plan` reads L04 `plan_periods` of the connection overlapping the range:

- `name`: names of the periods' credentials, latest first, joined by " + ", at most 700 characters;
- the range counts each of its buckets whole, today included, so seven days cost seven days of the plan;
- `monthlyUsd`: sum of the current periods' `monthly_micro` that are known; `null` when none is
  known (Koda never substitutes a list price);
- `costUsd`: Σ over periods with a known price of `monthly × monthsOverlapped(range ∩ period)`,
  where `monthsOverlapped` = Σ over calendar months m of (overlap days in m ÷ days in m); `null` when
  no overlapping period has a price; the UI labels it "plan price you entered";
- `used`: max `used` over the current credentials' windows, `null` when unknown; `limitLabel` = that
  window's label.

Periods survive credential removal (L04 §2.8), so past ranges keep their plan cost. Sorted by
`billed` desc, then `equivalent` desc, then `tokens` desc.

#### 5.9.4 `byModel`, `byAgent`, `byProject: UsageBreakdownRow[]`

| Field          | byModel                                                                                       | byAgent                                           | byProject                   |
| -------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------- |
| `id`           | `model_id`                                                                                    | `agent_id`, `''` → `system`                       | `project_id`, `''` → `none` |
| `label`        | latest `model_label`                                                                          | agent name (deleted: snapshot from L10 tombstone) | repo name                   |
| `sublabel`     | `model_slug`                                                                                  | agent role                                        | `owner/name`                |
| `Usage` fields | sums, including `inputTokens`, `outputTokens`, `cachedTokens`                                 | same                                              | same                        |
| `share`        | `{ billed, equivalent, tokens }` as in §5.9.3                                                 | same                                              | same                        |
| `trend`        | `{ tokens, billed, equivalent }`: `(cur − prev)/prev`, each `null` when its base is 0 or null | same                                              | same                        |

A repo name over 200 characters, or an `owner/name` over 256, keeps its end after "…": projects in nested
groups differ there, and one long name must not fail the report (R4671).

Rows sorted by `billed` desc, then `equivalent`, then `tokens`; zero rows are omitted. Σ of each
list equals the totals (§5.10 invariants 1–4) because `system` and `none` rows are included.

#### 5.9.5 `activityHeatmap`

`SELECT local_weekday, CAST(substr(local_bucket,12,2) AS INT) AS h, SUM(requests) … GROUP BY 1,2`;
cell = value ÷ max cell (0 when all zero). Row 0 = Monday (matches `ActivityHeatmapCard`).

#### 5.9.6 `sessions` (raw)

The report embeds the 50 most recent; the Sessions tab pages through `reports.sessions`, newest first. The id
of a session holds the time it began, so the order is the order of the ids and the cursor is the last id of
the page. A session that starts between two pages moves nothing (R4423). The ledger answers in batches of 100
and the engine names each batch. A session that the engine no longer has, because its conversation was
deleted, is left out: its calls stay in every other part of the report. `query` finds a part of the title,
whatever its case. `status` and `query` are read after the ledger, so a page can take several batches, all
within the five seconds of one report.

| Field                                  | Definition                                                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| inclusion                              | sessions with ≥ 1 ledger row in the range matching `F`                                                                                                                                |
| `id`, `title`, `startedAt`             | L06 session                                                                                                                                                                           |
| `agentId`                              | session lead agent                                                                                                                                                                    |
| `modelId`                              | `model_id` with the largest `SUM(tokens_total)` in the session                                                                                                                        |
| `durationSeconds`                      | Σ over the session's runs of `(COALESCE(ended_at, now) − started_at)` — active time                                                                                                   |
| `tokens`, `billedUsd`, `equivalentUsd` | **whole-session** sums (not clipped to the range): a session is read as one unit                                                                                                      |
| `status`                               | `running` if any run is `queued`/`running`/`waiting_*`; `failed` if the latest run failed; `stopped` if the latest run is `paused`/`held`/`interrupted`/`cancelled`; else `completed` |

#### 5.9.7 `budget` (Reports budget card)

| Field             | Definition                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `monthlyLimitUsd` | L09 `budgets` row of scope `workspace-month`; `null` when off                                                                                                   |
| `basis`           | that row's basis (L09 §5.13)                                                                                                                                    |
| `spent`           | `{ billedUsd, equivalentUsd }` month-to-date from `spend({ scope: 'workspace-month' })`; **calendar month, independent of the report range and of its filters** |
| `projected`       | `{ billedUsd, equivalentUsd }` by §5.5                                                                                                                          |

The card shows the component(s) L09's basis uses, each with its own label; it writes the limit with
`guardrails.setBudget` (L09).

#### 5.9.8 `SessionStep` (Sessions drawer)

`steps`: one row per model step of L06 with its ledger rows summed, plus one `context` row per
`compaction` ledger row of the session. The tool calls of one answer belong to its row and make no
row of their own: they cost nothing, and a second row would repeat the kind (R4098). Rows go by the
order of the runs and of their steps.

| `kind`    | Rule (first match)                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `context` | a `compaction` ledger row (only those)                                                                                                       |
| `plan`    | the step called `update_plan` / produced `plan.updated`                                                                                      |
| `test`    | a shell tool call whose argv[0..1] matches the test-runner list (`vitest`, `jest`, `pytest`, `go test`, `cargo test`, `npm/pnpm/yarn test`…) |
| `edit`    | a file write/edit tool call or `file.changed`                                                                                                |
| `tool`    | any other tool call                                                                                                                          |
| `reply`   | no tool call                                                                                                                                 |

`overhead`: the `Usage` of the session's other rows without a step (`title`, `handoff`,
`token-count`, `embedding`). `durationSeconds` runs from the start of the model step to the end of
its last tool call. `failed` marks the last row of a run that failed. The arguments of a runtime's own
tools are not stored, so a test that a CLI ran shows as `tool`. `plan` and `edit` go by the name of the tool:
Koda's own and those that Claude Code, Codex and ACP agents use (R4424). A call whose step was deleted counts
as `overhead`. `reports/lib/session-steps.ts` (synthetic split) is deleted.

#### 5.9.9 `TodayUsage` (for L22 and the Today popover)

Local day `today`, from `usage_hourly`: the `Usage` fields (`inputTokens`, `outputTokens`,
`cachedTokens`, `tokens`, `requests`, `cliTurns`, `billedMicro`, `equivalentMicro` with the same
null rule, `unpricedRequests`, `estimatedRequests`) and `topModels: { modelId, label, tokens,
billedMicro, equivalentMicro, share }[≤ 3]`, ordered and shared by `tokens` (the one measure every
source has). The Core invalidates `usage` once at the workspace day boundary, including when
it first observes the change after sleep. Budgets (L09 §5.13) and status subscribers (L22 §5.7)
share that invalidation even on the first day of a new month.

#### 5.9.10 `AgentStats` ledger fields (agent overview)

From `usage_hourly` filtered by `agent_id` over the last 7 local days including today:
`tokensThisWeek`, `billedThisWeekUsd`, `equivalentThisWeekUsd` (null rule of §5.3),
`costPartial` (`unpriced > 0`), `tokensByDay[7]` (oldest first). `messages` and `tasksDone` are
defined in L10 §5.6.3; `usage.agentStats` returns only the ledger fields and L10 assembles the view.

`usage.costOf` and `usage.agentStats` are M8 procedures. M7 adds the internal `UsageReader` they will
use: `costOfTree(rootRunId)`, `costOfAutomationRun(id)` and `agentTotals(agentId, window)`. It
answers unknown, never zero, for a missing price (R4124).

### 5.10 Reconciliation invariants

The generated ledger uses the on-disk writer. Drain the pending usage notification on
the injected clock and verify a complete WAL checkpoint after each population or replay.
The projection and raw sums must still agree across these checkpoints.

Each is a test over a generated ledger (≥ 10,000 random rows across all purposes, sources, runtimes,
tiers, nulls, estimated rows, CLI per-turn rows, mirrored rows, two time zones, DST days):

1. For each component c ∈ {billed, equivalent}: `Σ series.c = totals.c = Σ byProvider.c = Σ
byModel.c = Σ byAgent.c = Σ byProject.c` exactly, compared in micro-USD before conversion.
2. The same for `tokens`, `requests` and `unpricedRequests`; `Σ (input + output + cached)` over
   series = `totals.tokens`.
3. `Σ billedByProvider[p]` over series = `byProvider[p].billed`, and the same for equivalent.
4. `Σ heatmap raw counts = totals.requests`.
5. For each `purpose`: `SUM(billed_micro)`, `SUM(equivalent_micro)` and `COUNT(*)` from raw
   `usage_events` equal the sums of `usage_hourly` for that purpose (projection is faithful).
6. `usage_hourly` rebuilt from scratch equals the incrementally maintained table for every bucket
   at or after the raw retention cut-off; frozen rows (§5.7) are outside the check.
7. `totals.billed = SUM(cost_micro) WHERE source = 'api'` and `totals.equivalent = SUM(cost_micro)
WHERE source = 'subscription'` over the range (raw).
8. Applying a filter gives the same result as computing the report from only the rows matching it
   (no proportional scaling anywhere; `applyFilters` scaling is deleted).
9. Replaying the same `record` (same `idempotency_key`) or the same `mirror` row (same `id`) leaves
   all sums unchanged.
10. A price-rule version change never changes `cost_micro` of existing rows.
11. `spend` for `agent-day` and `workspace-month` (from `usage_hourly`) equals the same sums over raw
    `usage_events`.

### 5.11 Usage alert rules ("Notify me at N%")

- Evaluated on every `usage_window.updated` (L04) for each credential of the rule's connection, by
  §4.2. Thresholds: 0.5, 0.7, 0.8 or 0.9; default 0.8, enabled.
- Reset times up to 60 seconds apart name the same period, here and in the window history (R4407): a
  runtime may compute the reset from a relative delay, and each report would start a new period.
- Fires at most once per (connection, credential, window, period); the period is the window's
  `resets_at`, or, when that is unknown, the span until `used` falls below the threshold or the
  window resets.
- Unknown windows (`used = null`) never fire; Koda never assumes a value.
- `usage_alert.triggered` is delivered by L25 (inbox kind and notification there).

### 5.12 Ledger mirroring from host Cores (R29)

A run executed by a host Core in remote-core mode records its ledger rows in the host's own database
with ids and idempotency keys assigned there, `host_id` = the host, and the attribution ids of the
desktop's mirror session (L24b run bundle). The desktop receives them through the host link (L24b)
and calls `mirror(hostId, rows)`:

1. Each row is Zod-validated (`MirroredUsageRow`: the fact columns of §2.1; token counts are
   integers 0–10⁹; ids well-formed). A row whose `idempotency_key`'s first segment is not its own
   `run_id` is invalid too. Invalid rows are rejected with `usage.mirror_invalid` and logged; the
   rest of the batch continues.
2. A row is accepted only if its `run_id` belongs to a session mirrored from that host
   (`sessions.host_id = hostId`, L06), whatever the host run's kind: dispatched, worker or
   autonomous (an installed automation's run, whose mirror L24b §5.33.9 creates at sync before the
   ledger pull — also for an install that is removed but not yet deleted: L24b §2.8 keeps the
   `host_installs` row until a run sync and ledger pull started after the removal have completed,
   so the runs and spend of a removed install are never rejected, edge5#1). The run-header feed
   (`hostlink.runs.after`, L24b §5.16) is read before any ledger page (L24b §5.28 steps 4–5), so a
   host run's mirror normally exists when its rows arrive. A row whose mirror does not exist yet keeps its page: the list of runs is read
   once more and the page is given again; still unknown, the row is rejected. A host cannot add spend
   to local runs or other hosts' runs.
   2a. **Model check.** The row's `model_id` must be in the model chain of that host run (L24b
   `host_runs` bundle `models`, built by L04 §5.9 "Host runs"). A row outside it is stored (the
   money was spent and the report must show it) with `mirror_flag = 'model_not_in_bundle'`, and
   `usage.mirror_flagged` raises an inbox notice naming the host and model, because a host calling a
   model the desktop did not send is either a bug or a compromised host.
3. `origin = 'host'`, `host_id` forced to `hostId`, and the stored `idempotency_key` is
   `host:<hst_id>:<key>`, so a host key can never equal the key of a local row and make a later
   local `record` look like a replay (tasks-usage #13). `MirroredUsageRow` carries the host's
   `cost_source`, its `cost_micro` (the provider-reported cost when `cost_source = 'provider'`),
   `image_count`, `tool_fees_json` and the `price_rule_id`/`price_rule_version` the host used
   (work4#19). The desktop then computes its own value `C` by §5.3 steps 1–3 with the rule the row
   names (the bundle carried it, L04 §5.9), falling back to its own rule at `started_at` when that
   rule id is unknown here, including images and tool fees:
   - `provider` row: the provider's cost is kept (`cost_source = 'provider'`, §5.3 preference (a))
     when it is within ±25 % or ±$0.01 of `C`, whichever is wider; otherwise it is still kept (it is
     what the provider billed) with `mirror_flag = 'cost_mismatch'` and `usage.mirror_flagged`
     (reason `cost_mismatch`), and the report counts the row as flagged;
   - `computed` row: `cost_micro = C` (`computed`);
   - `runtime` row: kept as `runtime` when no rule exists here, else `C` (`computed`);
   - `none`: `C` when a rule exists, else `null`.
     So a call that ran on a host shows the same billed amount as the same call run locally.
     `local_bucket`/`local_weekday` are computed by the desktop.
     Everything that says who, when and who pays is the desktop's own (R4953): session, conversation,
     agent, task, automation and project come from its copy of the run, source, connection and labels
     from its model, and `at`/`started_at` lie between the dispatch of the run and now. A rule that
     the row names counts only when it is a price of that model. One name is the host's: the firing
     (`automation_run_id`) of a run that it began by itself, because the cost comes before the row of
     that firing and a fact is never changed later (R5162). It is not taken when this desktop
     already has a firing of that name that is another one.
4. `INSERT … ON CONFLICT DO NOTHING` on both unique columns (`id` and `idempotency_key`) makes
   delivery at-least-once safe: a row pulled twice is stored once, and a key collision under a
   different id is ignored rather than raised.

While the desktop is off or the link is down, host rows wait on the host and appear in reports when
they arrive; `spend` returns them from then on (§5.4). Rows of autonomous runs also count against
the host's budget envelope (L24b §5.33.7), which L09 holds as committed spend until they arrive;
L21 only returns them; L24b §5.17 clamps committed spend (cap sent − mirrored spend) at zero, so
a mirrored figure above the cap never makes committed spend negative. Fallback hops on hosts are visible per row (`fallback_hop`, `source`), so a
hop that crossed to a billed model shows as billed spend like a local one (L04 §5.9). Everything else about the link and the host
run (dispatch, states, delivery order) is L24b's (R50); rule 2 above is this module's application
of L24b §5.16's rule that every id in mirrored data belongs to that host's mirror.

## 6. Failure and recovery

| Failure                                                     | Behaviour                                                                                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Insert fails for lack of space                              | `record` throws `db.write_failed` (L02); L06 holds the run with reason `storage` (L00 §5.1); a call is never left unrecorded silently |
| Duplicate idempotency key or mirrored id                    | ignored (replay after crash, re-pulled host rows)                                                                                     |
| Unknown price                                               | `cost_micro = null`; reports show "Some calls have no price" with the count; the affected component is partial or unknown (§5.3)      |
| Cumulative report goes backwards                            | §5.2: estimated `partial` row                                                                                                         |
| Invalid or foreign mirrored row                             | rejected with `usage.mirror_invalid`; logged with the host id; other rows of the batch are stored                                     |
| Report query > 5 s                                          | cancelled; `usage.report_timeout` (retryable); UI shows the error state with Retry                                                    |
| Projection drift detected (invariant 6 run nightly at idle) | rebuild `usage_hourly` for buckets at or after the raw retention cut-off (frozen rows untouched, §5.7); log once                      |
| Time-zone rebuild interrupted                               | resumes from the last committed batch at boot                                                                                         |
| Older alert state (database restored from a backup)         | a window above its threshold fires once more for the current period                                                                   |

Errors (catalogue entries, R17): `usage.invalid_filter`, `usage.not_found`, `usage.report_timeout`,
`usage.mirror_invalid`.

## 7. Security

- The ledger holds no prompt or output text, only counts, ids and labels; Export contains the same.
- The file of an export is a blob of the kind `export`, which only the desktop window reads. The next export
  drops it after an hour, and so does every start of the Core (R4425).
- `reports.export` is `local-only` (bulk data leaves the machine as a file chosen in an OS dialog). A
  text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets an apostrophe in
  front, because a spreadsheet would run it as a formula (R4408). The columns have fixed English names.
- Budget limits are changed only through L09's `local-only` `guardrails.setBudget`: a paired device
  cannot raise a spending limit.
- Mirrored rows are untrusted input from a host (edge#25): validated, restricted to that host's
  mirror sessions, flagged `origin = 'host'`, and re-priced locally (§5.12).
- Labels are snapshots of user-entered names, rendered as text.

## 8. Performance

- `record` ≤ 0.3 ms (one insert + one upsert, prepared); `mirror` ≤ 0.5 ms per row in batches of
  ≤ 500.
- `reports.usage('90d')` over 1,000,000 raw events (≈ 60,000 hourly rows) ≤ 300 ms p95 on the
  worker; `usage.today` ≤ 10 ms. Measured with `KODA_USAGE_BENCH=local` in
  `src/core/usage/reports/workload.test.ts`: 60,480 hourly rows in the range and as many before it, median
  240 ms and p95 281 ms on 4 shared Linux cores.
- `spend`: `run` ≤ 2 ms (index `(root_run_id)`, a run tree has at most a few thousand rows);
  `agent-day` ≤ 2 ms and `workspace-month` ≤ 5 ms from `usage_hourly` (at most 744 buckets).
- The `usage` change topic is coalesced to 1 per second; the Reports page refetches only when visible.

## 9. UI mapping

- `features/reports` reads `reports.usage`, `reports.series`, `reports.sessions` (by cursor),
  `reports.sessionSteps` and `reports.limits`, each with a query key and the `usage` topic. The page
  computes no share, trend, projection or step itself.
- `reports-store.ts` keeps UI state only: range, filters, metric, kind of money and the open dialog.
  The budget is written with `guardrails.setBudget` (L09) and an alert rule with
  `usage.setAlertRule`. Both show their pending, failed and refused state.
- A metric names one kind of money: Tokens, Billed, At API prices, Requests. The money metrics are
  offered only when the report has that kind. The spend chart has a control for the kind when the
  period has both, so no chart, total or share mixes them (R4500). The metric picks which `share`
  and `trend` field a table shows.
- Money display (work#10): the Overview headline and every table show **billed** money. The
  API-equivalent appears only in Reports and in popovers, as "≈ $x at API prices" with an
  "estimate" label, never added to billed. A subscription-only workspace shows "$0.00 billed" with
  "≈ $x at API prices" beside it. In a table the two kinds have a column each. A sum with rows
  without a price has "≥" before it, and an amount that nobody knows is "Unknown", never $0.00
  (R4501).
- Limits tab: `history()` random sparkline → `reports.limits().history` (last 7 windows from
  `usage_window_history`); unknown windows show "Usage not reported".
- Overview plan tile: "Plan price you entered: $x/month" from `plan.monthlyUsd`; "Plan price not
  set" when `null`; `used = null` renders no meter but "Unknown"; footnotes "N calls without a
  price" when `unpricedRequests > 0`, "includes N estimated" when `estimatedRequests > 0`, and
  "includes N CLI turns, counted as one request each" when `cliTurns > 0`.
- Budget card: `monthlyLimitUsd = null` shows "Set budget" only; the spent label names the
  component ("billed this month" / "≈ at API prices this month"). The limit covers the workspace,
  so a filter does not change the card (R4502). A `null` projection shows "Not enough data".
- Sessions: status filter gains `stopped`; the drawer shows `overhead` as its own line.
- Agent overview stats from `usage.agentStats`. `agents.get` carries no spend, so the agent
  overview reads this query, and the team panel the totals of `reports.usage` for 7 days (R4506). Both kinds of money and the partial mark follow the rules
  above.
- CSV export: `reports.export`, then the blob is saved like any other download. The message says
  how many rows it has, or that older rows are already deleted when `truncated` is true.
- PNG export: rendered by the client from the chart's data.
- `usage.report_timeout` shows the error with "Retry" in the place of the content.

UI changes required: the items above, plus `TrendText` handling `null`.

### 9.1 Contract and view type changes (R18; applied by the coordinator at M8)

1. `UsageReport.totals`: replace `costUsd` with `billedUsd: number | null` and `equivalentUsd:
number | null`; add `cliTurns`, `unpricedRequests`, `estimatedRequests`, `inputTokens`,
   `outputTokens`, `cachedTokens`; `trend` becomes `{ tokens, billed, equivalent, requests }` of
   `number | null`.
2. `UsagePoint`: `costUsd` → `billedUsd`, `equivalentUsd`; `costByProvider` → `billedByProvider`,
   `equivalentByProvider`.
3. `UsageBreakdownRow`: the `Usage` fields (adds `inputTokens`, `outputTokens`, `cachedTokens`);
   `share` and `trend` become objects as in §5.9.4.
4. `ProviderUsageRow`: `apiCostUsd`/`costUsd` → `Usage` fields; `share` object; `plan`:
   `monthlyUsd: number | null`, `costUsd: number | null`, `used: number | null`.
5. `UsageReport.budget`: `{ monthlyLimitUsd: number | null; basis; spent: { billedUsd,
equivalentUsd }; projected: { billedUsd, equivalentUsd } }`.
6. `SessionUsageRow`: `costUsd` → `billedUsd`, `equivalentUsd`; `status` adds `'stopped'`.
7. `TodayUsage` and `AgentStats` as §5.9.9 and §5.9.10 (`costThisWeekUsd` → `billedThisWeekUsd`,
   `equivalentThisWeekUsd`).
8. `reports.usage` takes `{ range, agentId?, modelId?, projectId? }`; new queries
   `reports.series`, `reports.sessions`, `reports.sessionSteps`, `reports.limits`, `reports.export`,
   `usage.today`, `usage.agentStats`, `usage.costOf`; command `usage.setAlertRule`. No budget
   commands here.

## 10. Acceptance criteria

1. Every purpose in §5.1 produces exactly one ledger row per call through the fake model wrapper
   (enumerated test per purpose); `precheck`, `summary` and `tool-model` are rejected by the enum.
2. A call without `purpose` fails to type-check (tsd test).
3. Cost of a fixture call on a tiered rule (prompt 250k > 200k) uses tier prices for all components.
4. Cache writes split 5m/1h are priced with their own components; absent 1h price falls back to 5m.
5. OpenRouter fixture with `usage.cost` stores that value with `cost_source = provider`.
6. A subscription row has `cost_micro` = computed API-equivalent, `equivalent_micro = cost_micro`
   and `billed_micro = 0`; an API row has the reverse.
7. A local row has `cost_micro = 0`; a model without a price has `cost_micro = null` and appears in
   `unpricedRequests`; an aggregate whose only API rows are unpriced has `billedUsd = null`.
8. An aborted stream without usage writes `estimated = 1`, `estimate_reason = aborted`, and token
   counts from the estimator fake. Check `usage.today` across an accepted local request, a 401,
   a successful retry of the held run after an explicit credential test (L04 AC 27), and a
   stream cut with retries disabled. Only the interrupted call increases `estimatedRequests`.
   On both contract transports, a disconnect before the first response costs zero even with
   no price rule. After generation starts, the interrupted API stream contributes the price
   of its estimated counts. An unpriced API call alongside it remains visible as unpriced without
   replacing the known subtotal. An absent subscription source contributes zero.
9. The claude `result` fixture with `modelUsage` for two models in one turn produces two rows with
   distinct idempotency keys, `calls = null`, and `requests = 2`, `cliTurns = 2` in the report;
   replaying the same `result` adds nothing.
10. A codex fixture with three cumulative reports (100, 250, 400 input tokens) produces rows of
    100, 150, 150; after a simulated Core restart the next report is still a delta; a report of 50
    after 400 produces a row of 50 marked `partial`.
11. `spend({ scope: 'run', rootRunId })` includes the root run's steps, its workers' rows and the
    `compaction` and `title` rows carrying its run id; `agent-day` and `workspace-month` read
    `usage_hourly` and equal the raw sums (invariant 11).
12. `maxNextCallCost` for a fixture rule equals §5.3 on (input, max output) and is `null` for an
    unpriced model and 0 for a local one.
13. Projection on a fixture month equals the §5.5 formula to the micro-USD, per component.
14. All eleven invariants of §5.10 pass on the generated ledger.
15. Changing the time zone rebuilds buckets and the 7d report for the same events shifts days
    accordingly; totals are unchanged.
16. `trend` fields are `null` when the previous period is empty.
17. `reports.export` CSV row count equals the raw rows in range and filters; it has `billed` and
    `equivalent` columns and no column that adds them.
18. `reports.sessions` paging returns each session once across pages; `status` follows §5.9.6.
19. `reports.sessionSteps` for a fixture session with plan, edit, test, tool, reply steps, one
    compaction and one title row: kinds follow §5.9.8, only the compaction row is `context`, and the
    sum of steps plus `overhead` equals the session's totals.
20. No `UPDATE usage_events SET` touching fact columns exists (static check).
21. A schema test finds no money field in `UsageReport`, `UsagePoint`, `TodayUsage`, `AgentStats`
    (as L10 assembles it), `AutomationRun` (L18 §3.1) or `SessionUsageRow` other than
    billed/equivalent pairs (work3#2); a subscription-only fixture reports
    `totals.billedUsd = 0` and `equivalentUsd > 0`.
22. Plan cost: a period with a user-entered $100/month covering 15 of 30 days of a range gives
    `plan.costUsd = 50`; a period without a price gives `null`, never a list price; removing the
    credential leaves past ranges' plan cost unchanged.
23. Alert rule at 0.5: reports 0.4, 0.55, 0.6 in one period emit exactly one
    `usage_alert.triggered`; after `usage_window.reset` a report of 0.7 emits again; a restart
    between 0.55 and 0.6 does not re-emit; a window with `used = null` never emits; two credentials
    of one connection fire independently.
24. Mirroring: the same host row delivered twice is stored once with `origin = 'host'`; a row
    whose run is not in a session mirrored from that host is rejected with `usage.mirror_invalid`;
    a `computed` host cost differing from the local price rule is replaced by the local
    computation (a `provider` cost follows §5.12 rule 3 and AC 30); reports and `spend` include
    accepted rows.
25. `usage.costOf` by `automationRunId`, `rootRunId` and `taskId` equals the raw sums of matching
    rows; after retention deletes them it returns `truncated: true`.
26. In every breakdown row, `inputTokens + outputTokens + cachedTokens = tokens`.
27. Autonomous host runs (R62): ledger rows of an installed automation's run, pulled after its
    mirror is created in the same sync, are accepted with `automation_run_id` set; a row pulled
    before its mirror exists is accepted after the mirrors step; a row for a run never mirrored is
    rejected. Uninstalling the automation while the host is unreachable, after three host-fired
    runs, still makes the three runs' ledger rows appear once after reconnect (the removed install's
    row is kept until that sync, edge5#1).
28. A mirrored row whose model is not in its host run's bundle is stored with
    `mirror_flag = 'model_not_in_bundle'`, counted in reports and `spend`, and emits one
    `usage.mirror_flagged`.
29. A host run that fell back once records its fallback rows with `fallback_hop = 1`.
30. Mirrored cost (work4#19): an OpenRouter-style mirrored row with `cost_source = 'provider'`,
    `usage.cost` within the band of the desktop computation, two images and one web-search fee is
    stored with the provider's cost and `cost_source = 'provider'`, equal to the same call run
    locally; the same row with a provider cost 3× the computation is stored with that cost,
    `mirror_flag = 'cost_mismatch'`, and one `usage.mirror_flagged`; a `computed` row is
    recomputed with the rule id it names, image and tool fees included.
31. Frozen buckets (tasks-usage #12): with `usage.retentionDays = 90` and a fake clock 120 days on,
    the raw rows of day 1 are deleted, their `usage_hourly` rows stay; the nightly drift check
    reports no drift and deletes nothing; a time-zone change rewrites only buckets inside the
    retention window, and a report over day 1 returns the same totals before and after.
32. Mirrored keys (tasks-usage #13): a host row whose `idempotency_key` begins with a local run's
    id is rejected `usage.mirror_invalid`; an accepted host row is stored with key
    `host:<hst_id>:<key>`, and a later local `record` with the host's original key is stored, not
    ignored; a host row whose key equals a stored row's key under a different `id` is ignored
    without an error.
33. Honest figures (tasks-usage #14): a 24h series whose only API rows in one bucket are unpriced
    has `billedUsd = null` at that point; five minutes into the month, one $1 call gives
    `projected = null`; at 00:00 on the 2nd with $2 spent on the 1st, the divisor is 1 day;
    `usage.mirror_flagged` is listed among L21's persisted events (§3).

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Every request made of this document is applied: R1, R3, R5, R22, R29 (ledger part), the requests
of L02, L05, L06, L07, L09 (including `budgets` and the §5.13 bases), L10, L11, L14, L17, L18, L19,
L20, L25 and L26.

Round 8 (review 06): tasks-usage #12 (§2.3, §5.6, §5.7, §5.10 invariant 6, §6, AC 31), #13 (§5.12
rules 1, 3, 4, AC 32), #14 (§3, §5.1, §5.5, §5.9, §5.9.2, AC 33; L19 §5.8 records `mention` workers
as `chat`). L24b §5.17 now stores a mirrored row's key prefixed `host:<hst_id>:` and ignores a
conflict on either unique column (request satisfied there).

Round 6 requests answered by L24b: §5.17 there clamps committed spend at zero (§5.12) and its
mirrored ledger rows carry the fields `MirroredUsageRow` gains below.

### Contracts (coordinator, at the owning milestone)

- The view and contract type changes of §9.1 (R18) and the error codes of §6 (R17).
- `usage_events.fallback_hop`, `mirror_flag` (values `model_not_in_bundle`, `cost_mismatch`); ledger
  purpose `ocr` (L13 §5.2.1); `MirroredUsageRow` gains `fallbackHop`, `costSource`, `costMicro`,
  `imageCount`, `toolFees`, `priceRuleId`, `priceRuleVersion`; `usage.mirror_flagged` gains
  `reason`.
- Round 8 (review 06): message key `reports.projection_not_enough_data` (en, pt-BR); the stored
  `idempotency_key` of a mirrored row is `host:<hst_id>:<key>` (§5.12; no type change, the host
  sends its own key).
