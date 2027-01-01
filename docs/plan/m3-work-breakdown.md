# M3 "Motor" — work breakdown

Milestone M3 (engine) of the logic phase (`logic-phase.pt-BR.md` §5): the native runtime;
sessions, runs and the queue; streaming with block snapshots; file, shell, web and UI tools on the
`Workspace` port; guardrails and approvals; stop, steer, pause, resume and fork; crash recovery;
real mood and activity; the status stream and today's real numbers. The automated exit gate covers
an end-to-end chat with a scripted model, a tool that requests approval before execution, crash
recovery without repeating a side effect and a simulator confined to the mock transport. A chat
with a real provider is still a release blocker in [manual item M17](../testing/manual-checklist.md).
See §5.2 for the results and §5.3 for the M11 handoff.

Specs in scope:

- **L06**, all of it except what names a later module (§5.4 below).
- **L05**: the native runtime only. The `AgentRuntime` interface, `RuntimeEvent`, capabilities and
  the enforcement matrix are frozen now (Q1).
- **L07**: the M3 half of §1.3 below.
- **L08**: registry, pipeline, risk classes, the M3 tool set, truncation, the untrusted envelope,
  taint marks, and `LocalWorkspace` with its contract suite.
- **L09**: the policy engine, approvals, budgets, loop limits, taint, kill switch, audit, path
  checks, the sandbox and the egress proxy. Integrity (§5.19) comes with L03 §5.14. Parts that need
  a later module are listed in §5.3.
- **L03**:
  - row MAC §5.14, covered-row registry, anchor, sealing and `guardrail_narrowings`;
  - agent-origin Secure Forms (`request_secret`);
  - `net.guardedFetch` §5.11 (consumer `web-fetch`, plus `block-resolve` for `render_block`);
  - the child-env allow-list in use by `shell`;
  - the media allow-list as `render_block` needs it.
- **L10** §5.6.1–5.6.2 and §5.6.4 (mood, activity, `agents.live`, the `activity` consumer), and
  `agent.no_model` on send.
- **L21** M3 row: every engine call recorded, `usage.today`, the `Spend` port for L09.
- **L22** M3 row: status stream, running agents, needs you, today's numbers, kill switch.
- **L25**: inbox producers for runs and approvals, and the needs-you projection (Q5).
- **L14**: only what an attachment needs before M4, which is nothing beyond an honest refusal (Q8).
- **L30** §5.9: rows 13 and 28, `session.status`, `agents.activityScript`, `chat.messages` and
  `chat.slashCommands`; ACs 18–19.
- **L28**:
  - the fake-model script loader and run fixtures;
  - crash injection;
  - headless scenarios S1, S2, S2a, S3, S14;
  - the Electron scenarios "chat with approval" and "reload the window during a run".
- **L27**: streaming budgets (§5 "Streaming", "Persistence of streams"; B6, B7, B14; AC 10).
- **L01 §11 and L02 §11**: items owed at M3 (§5.5).
- **RECONCILIATION**: R92 (sensitive procedures write no idempotency row), R97 (one-shot reach),
  R98 (deferred columns, row MAC at M3, the sealing step), R102 (consents become covered rows at
  M3).

Sizing:

- 9 implementers in wave 1 and 7 in wave 2, every package in disjoint directories.
- The coordinator owns `src/contracts/**`, migrations, `package.json` and the lockfile, configs,
  `core/api/router.ts`, `core/api/compose/**`, `AGENTS.md` and `RECONCILIATION.md`
  (`m2-team-brief.md` "frozen files").
- Contract version goes to `0.4.0`.

Vendor facts that cannot be proved offline are tagged `m3-verify` (L28 §1); §5.4 lists them.

---

## 1. What exists today (read from the code)

### 1.1 Core

- **`core/engine`** holds only `conversations/` (M1), with these files:
  - `create list update status rows search-source context service`;
  - `defaults.ts` and `ports.ts`;
  - `testing.ts`.

  It has no sessions, runs, messages or log. `engine/conversations/status.ts` derives conversation
  status without runs. `conversation.busy` is catalogued and never thrown.

- **`core/agents/defaults.ts:27`** has `noRuns: RunControl = { activeRuns: () => 0, cancelRuns:
() => undefined }`, and `core/api/compose/agents.ts` wires `runs: noRuns // M3`.
  - Archive and pause therefore never see active runs.
  - `agent_activity` exists (migration `…0400_agents_init`) but has no producer.
- **`core/settings`**: `ports.ts:106` reads active runs as always 0, via `compose/settings.ts`
  `NO_ACTIVE_RUNS`. The settings precondition `runs_active` can therefore never fire.
- **`core/secrets`** is complete for M1. The parts that wait for M3:
  - `vault.ts` exports `prepareCovered` and `rowMac`, which throw `core.internal` with "row MAC
    arrives in M3".
  - `child-env.ts` is built and tested but has no spawner using it (the only `spawn(` reference in
    the Core).
  - `secure-forms.ts` supports `origin = 'agent'` and checks the run in code, because there is no
    `run_id` FK yet (R98).
  - `folder-paths.ts:79` notes that "the L09 denylist joins at M3".
  - `secret.request_tainted` is catalogued but not thrown.
- **`core/provider-net`** (M2):
  - `languageModel(target)` returns an AI SDK 7 model whose every request goes through the funnel.
    `ports.ts:171` documents it as "M3's native runtime".
  - `oneShot` records one ledger row.
  - `limiter.ts` and `retry.ts` are the per-connection limiter and retry primitives. The run-level
    use and L06 `max_concurrent_runs` are marked M3.
  - `ip.ts` holds the special-purpose address checks; `net.guardedFetch` reuses them.
  - `egress.ts` is the provider-call allow-list. It is not the L09 egress proxy.
- **`core/usage`** (M2):
  - `recorder.ts` implements `UsageLedger.record` and `maxNextCallCost`.
  - `recorder.ts:29` says the L07 counter estimator is absent, so aborted streams cannot be
    estimated yet.
  - There is no `usage.today` procedure and no `Spend` port.
- **`core/inbox`** (M1) has the table and procedures but no producer:
  - `commands.ts:59` leaves the snooze cap at approval expiry for later;
  - there is no `needs_you` table. The `…0700_inbox_init` header says M7.
- **`core/api`**:
  - `access.ts:30` throws `rpc.forbidden` (`approval`) for every `remote-with-approval` call;
  - `ports.ts:76` and `compose.ts:150` mark L06 boot recovery step 8;
  - `compose/core-object.ts:101` has no checkpoint or reap step;
  - `rpc/system.ts:113`: `system.v1.listRuns` and `stopRuns` "join at M3";
  - `system.activity` reports 0 runs.
- **`core/storage/restore.ts:14`**: a same-machine restore needs the row MAC. The L02 sanitize
  step does not yet iterate a `COVERED_ROWS` registry.

### 1.2 Contracts, data and tests

- **Migrations** (13 ids, last `20261218000200_usage_init`):
  - no `sessions`, `runs`, `steps`, `session_events` or `messages`;
  - no `tool_*` or guardrail tables;
  - no `settings.mac`;
  - no `guardrail_narrowings`;
  - no `conversations.active_session_id` or `external_thread_key`;
  - no `secure_forms.run_id`.

  `trusted_folders.mac` and `agents.perm_mac` exist and hold `'unsigned'`. Migrations are SQL-only
  (`types.ts`: "Data migrations (`up(tx)`) are not supported"), which matters for the sealing step
  (Q3).

- **Contracts** (`CONTRACT_VERSION = '0.3.0'`):
  - `rpc/` has no sessions, runs, messages, tools, guardrails, approvals, context or status files;
  - `views/chat.ts` (380 lines) has the UI types, among them `MessageBlock` (26 types), `ToolCall`
    and `FormField` without `kind: 'secret'`;
  - `ids.ts` already reserves `ses run stp msg apr chk cmp frm dec sfm prc shj bud rul`;
  - `topics.ts` has `PLAIN_COLLECTIONS` entries for `tools`, `guardrails` and `status`, and a
    scoped `jobs:<ses_id>`. There is no `run:` or `session:` entity prefix; L06 publishes session
    data through `conversation:<id>` and the `sessions.events` stream;
  - `errors.ts` already holds `conversation.busy`, `agent.no_model`, `secret.request_tainted` and
    `net.blocked_scheme`;
  - `host-bridge.ts:423–447` tags as M3:
    - `shortcut.fired`, `tray.action`, `tray.setState`;
    - `vault.anchorRead`, `vault.anchorWrite`, `vault.anchorDelete`;
    - `os.appMetrics`, `os.globalShortcut.register`, `os.globalShortcut.unregister`.
- **Settings already registered** (`contracts/settings/engine.ts`): `runs.globalLimit`,
  `runs.autoResume`, `tools.deferThresholdTokens`, `tools.trashRetentionDays`, every
  `guardrails.*` key of L09 §2.5, and `narrower` metadata in `settings/def.ts`. M3 registers no new
  setting key unless a package finds one missing.
- **Test infrastructure**:
  - `test/fake-model/` has `FakeLanguageModel` and a script schema with text, reasoning, tool
    calls, errors, usage and `abortAfterChunks`. `when.system` is a `RegExp`, which cannot cross
    RPC (Q13).
  - `test/fake-provider-http/` and the egress guard `test/setup/egress-guard.ts` exist.
  - Crash injection exists only in `core/secrets` (`deps.fault?.('rekey.afterBatch')`).
  - There are no `test.fakeModel.load`, `test.fakeModel.calls` or `test.crash` procedures.
  - `test/contract/` has the M1/M2 suites and `behaviour.list.json`.
  - `e2e/electron/core.electron.ts` is the only Electron test.

### 1.3 Renderer

- `app/activity/` (`ActivitySimulator.tsx`, `activity-engine.ts`, `use-activity-simulator.ts`) still
  drives moods in every build.
- `features/chat/store/chat-store.ts` runs canned replies (`features/chat/lib/canned-replies.ts`).
- `shared/agents/live-store.ts` has `setAgentLive` and `settleAgent`.
- `features/statusbar/hooks/use-status-data.ts` and `use-live-status.ts` read mock status.
- `services/data/streams.ts:26` says "`status.watch` joins at M3".
- `services/legacy/fixture-ids.ts:9` keeps chat on fixtures "until M3".
- `services/mock-core/handlers/` has no session, run, approval or status handlers.

### 1.4 The L07 split (stated here because the milestone table only says "M4: compaction; ContextUsage real")

| M3 (this breakdown)                                                                                                                   | M4                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| §5.1 assembly order with sections 1–7 and 10–12 (memory, skills and knowledge sections 8, 9 and 13 render empty)                      | sections 8, 9, 13 filled (L11, L12, L13)                                                                             |
| §5.2 Koda system prompt in `prompts/`, `KODA_PROMPT_VERSION`, ≤ 2,500 / 4,000 tokens                                                  | —                                                                                                                    |
| frozen turn context (`turn.context` event and blob)                                                                                   | —                                                                                                                    |
| token estimates (o200k `gpt-tokenizer`), category accounting, calibration (EMA 0.8/0.2, clamp 0.5–2.0)                                | —                                                                                                                    |
| `bufferTokens` and threshold computed and stored in `context_snapshots`                                                               | acting on the threshold                                                                                              |
| `context.message_too_large` (send > 50 % of window), `context.prefix_too_large`, `context.window_exceeded`                            | —                                                                                                                    |
| history conversion per adapter, prompt-caching breakpoints BP1–BP4                                                                    | —                                                                                                                    |
| `chat.slashCommands` (L30 §5.9 says M3)                                                                                               | `context.usage`, `context.compactions`, `context.summary`, `context.inspect` (L30: M4)                               |
| `autoCompact = off` behaviour for every session; `auto` behaves as `off` and fails `context.window_exceeded` with a Clear action (Q4) | all four compaction layers (native, prune, summarise, truncate), `context.compact`, `/compact`, window-change switch |

---

## 2. Coordinator: contract freeze (before wave 1)

Everything in this section lands in one coordinator commit series, `contracts: M3 freeze`, before any
package starts. Bump `CONTRACT_VERSION` to `0.4.0`.

### 2.1 Entities and views

| File                                                                        | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Source                                   |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `entities/session.ts` (new)                                                 | `SessionView` (reason, created, message count, `syncState`, `notEnforced: string[]`), `SessionReason`, `RunView`, `RunState` (7 non-terminal + 3 terminal), `HoldReason` (the 14 values of L06 §4.2 including `home`, reserved), `RunLiveFacts`, `RunTrigger`, `StepView`, `StepKind`, `CheckpointKind` (`git` \| `preimage`)                                                                                                                                                                                                                                                                            | L06 §2.2–2.3, §3.1, §4.1–4.2, L05 §5.15  |
| `entities/session-events.ts` (new)                                          | discriminated union of every `session_events.type` with `v` (L06 §3.4 table), `SessionStreamItem` (`event` \| `delta` \| `live.snapshot` \| `session.switched` \| `lagged` \| `heartbeat` \| `resync`), the upcaster table type                                                                                                                                                                                                                                                                                                                                                                          | L06 §3.3–3.4, §5.2                       |
| `entities/runtime.ts` (new)                                                 | `RuntimeKind`, `RuntimeCapabilities` (with `oneShot`, `fullAccess`), `RuntimeEvent` (18 kinds of L05 §3.1), `InterruptReason` (with `'hold'`), `EnforcementRow { guardrail, level: 'M'\|'O'\|'A'\|'N', noteKey }`, `ENFORCEMENT_MATRIX` (letters table of §5.9; only the `native` column is used at M3)                                                                                                                                                                                                                                                                                                  | L05 §3.1, §5.9, §11 (pulled forward, Q1) |
| `entities/tool.ts` (new)                                                    | `ToolClass` (`read write execute network send spend delete publish computer`), `ToolGroup`, `ToolDefinitionView`, `ToolCallView`, `ToolCallState` (L08 §4.1 incl. the three unknown sets), `ShellJobView`, `AgentInputView`, `ToolOverride`                                                                                                                                                                                                                                                                                                                                                              | L08 §2, §3, §4.1                         |
| `entities/guardrails.ts` (new)                                              | `PermissionMode` (reuse), `GuardrailRule`, `RuleMatcher` (tool, argv prefix, path glob, host, recipient), `Approval`, `ApprovalKind` (the 10 kinds), `ApprovalState`, `ApprovalAnswer`, `ApprovalDetails` (flags `external`, `global`), `ReasonCode` (incl. `preauthorised_send`, `pin_request`, `external_read`, `too_many_approvals`), `Budget`, `BudgetScope`, `BudgetBasis`, `BudgetState`, `EgressHost` (`source: 'default'\|'user'`), `GuardrailsState` (with `integrity { resets, reviewPending, anchorUnconfirmed }` and per-target `sandbox`), `TaintState`, `EffectiveMode`, `DecisionExplain` | L09 §2, §3.1, §11 contracts list         |
| `entities/context.ts` (new)                                                 | `ContextUsage` (used at M3 inside the Core and in `agents.live`; the procedure is M4), `ContextCategory`, `TurnContextRef`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | L07 §3                                   |
| `entities/status.ts` (new; replaces the status part of `domain/reports.ts`) | `StatusSnapshot` as L22 §3.1 with the §9.1 changes: `running`, `todayEquivalentUsd`, `today`, `todayCostUsd` billed-only and nullable, `ports` and `memoryBytes` nullable, `ci` with `'unknown'`, `sync` with `'none'`, `notificationsUnread`, `guardrails { killSwitch, sandbox, owedOnHosts }`, `remote?`, `sampledAt`, `autonomousHosts`, `processes[].cpuPercent`                                                                                                                                                                                                                                    | L22 §3.1, §9.1, §11                      |
| `entities/usage.ts` (edit)                                                  | `TodayUsage` (L21 §5.9.9); tighten `usage.recorded` attribution (owed from M2 F: `agentId` `idSchema('agt')`, refs ≤ 64)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | L21 §3, m2-integration-owed              |
| `entities/inbox.ts` (edit)                                                  | `NeedsYouItem`, `NeedsYouReason` (12 values of L25 §2.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | L25 §2.4, §3 (Q5)                        |
| `views/chat.ts` (edit)                                                      | `FormField.kind: 'secret'`; `koda-blob://` image sources and the placeholder state (L08 §9.3); `ToolCall.label` from `labelKey`; `Message.status`, `Message.versionOf`, `Message.branch`; `MessageView` stays without `pending` (M10)                                                                                                                                                                                                                                                                                                                                                                    | L08 §11, L06 §2.5, L30 §5.9              |
| `views/agent.ts` (edit)                                                     | `Agent.activity: MessageRef \| null`, `mood` union unchanged, `workingCount`, `contextUsage` from the live stream                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | L10 §3.3, §5.6                           |
| `contracts/security/covered-rows.ts` (new, types only)                      | `CoveredKind` (`default` \| `grant`), `CoveredEntryShape` (the implementation stays in `core/secrets/covered-rows.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | L03 §5.14                                |

Rules:

- Every new id field uses `idSchema(prefix)` from `ids.ts`. No new prefix is needed.
- `steps.origin` is not created (L06 §11, removed in core3#15).

### 2.2 RPC procedures

There are **73 new procedures** (70 product, 3 test-only) and **5 changed**. Columns:

- **Access:**
  - `R` remote-allowed;
  - `L` local-only;
  - `RA` remote-with-approval, which stays refused until L24 at M10 (Q7);
  - `R*` remote-allowed with an `accessFor` that tightens per input (L01 §3.2).
- **Kind:** `q` query, `c` command, `s` stream.

The access tag of every L09 row is copied from L09 §3.1, which is authoritative. The tags below
for L09 are a reading aid, not a second source.

**L06 — `rpc/sessions.ts`, `rpc/runs.ts`, `rpc/messages.ts` (25 new)**

| Procedure                    | Kind | Input → output                                                                                                                                             | Access           | Pkg |
| ---------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | --- |
| `messages.list`              | q    | `{ conversationId, sessionId?, before?, limit≤100 }` → `{ items, nextCursor, asOf }`                                                                       | R                | S   |
| `messages.around`            | q    | `{ conversationId, messageId, before≤50, after≤50 }` → same                                                                                                | R                | S   |
| `messages.search`            | q    | `{ conversationId, q, cursor? }` → page of hits                                                                                                            | R                | S   |
| `messages.versions`          | q    | `{ messageId }` → `Message[]`                                                                                                                              | R                | S   |
| `sessions.list`              | q    | `{ conversationId }` → `SessionView[]`                                                                                                                     | R                | S   |
| `runs.get`                   | q    | `{ id }` → `RunView`                                                                                                                                       | R                | S   |
| `runs.listActive`            | q    | `{ agentId?, cursor? }` → page of `RunView`                                                                                                                | R                | S   |
| `runs.liveFacts`             | q    | `{ agentId }` → `RunLiveFacts[]`                                                                                                                           | R (and `system`) | S   |
| `sessions.send`              | c    | `{ conversationId, text≤100,000, uploadIds≤10, replyToId?, bringIn?, delivery }` → `{ messageId, runId, outcome: 'started'\|'queued'\|'steered'\|'held' }` | R*               | S   |
| `runs.stop`                  | c    | `{ runId } \| { conversationId }`                                                                                                                          | R                | S   |
| `runs.pause` / `runs.resume` | c    | `{ runId }`                                                                                                                                                | R                | S   |
| `runs.promote`               | c    | `{ runId }`                                                                                                                                                | R                | S   |
| `runs.removeQueued`          | c    | `{ runId }`                                                                                                                                                | R                | S   |
| `runs.retry`                 | c    | `{ messageId } \| { runId }`                                                                                                                               | R                | S   |
| `queue.continue`             | c    | `{ conversationId }`                                                                                                                                       | R                | S   |
| `conversations.fork`         | c    | `{ fromMessageId, title? }`                                                                                                                                | R                | S   |
| `conversations.switchModel`  | c    | `{ id, modelId, providerConnectionId, effort? }`                                                                                                           | R*               | S   |
| `conversations.export`       | c    | `{ id, format: 'markdown' }`                                                                                                                               | L                | S   |
| `sessions.clear`             | c    | `{ conversationId }`                                                                                                                                       | R                | S   |
| `sessions.rewind`            | c    | `{ conversationId, toMessageId, files, force? }`                                                                                                           | R*               | S   |
| `messages.react`             | c    | `{ messageId, emoji, on }`                                                                                                                                 | R                | S   |
| `messages.delete`            | c    | `{ messageId }`                                                                                                                                            | R                | S   |
| `sessions.rebuildProjection` | c    | `{ sessionId? }`                                                                                                                                           | L                | S   |
| `sessions.events`            | s    | `{ conversationId, after? }` → `SessionStreamItem`                                                                                                         | R                | S   |

Changed L06 procedures:

- `conversations.get` returns real `runs`.
- `conversations.update` gains `accessFor` (L06 §11).
- `conversations.delete` and `conversations.archive` refuse with `conversation.busy` while a run
  is non-terminal (unless `force`).

**L07 — `rpc/context.ts` (1 new)**

| Procedure            | Kind | Input → output                          | Access | Pkg |
| -------------------- | ---- | --------------------------------------- | ------ | --- |
| `chat.slashCommands` | q    | `{ conversationId }` → `SlashCommand[]` | R      | X   |

At M3 `/compact` is absent from the list, and `/clear` maps to `sessions.clear`.

**L08 — `rpc/tools.ts` (10 new)**

| Procedure           | Kind | Input → output                                                   | Access | Pkg |
| ------------------- | ---- | ---------------------------------------------------------------- | ------ | --- |
| `tools.list`        | q    | `{ group?, cursor? }` → page of `ToolDefinitionView`             | R      | T   |
| `tools.get`         | q    | `{ name }` → `ToolDefinitionView`                                | R      | T   |
| `tools.forSession`  | q    | `{ sessionId }` → loaded/deferred lists with token counts        | R      | T   |
| `toolCalls.get`     | q    | `{ id }` → `ToolCallView`                                        | R      | T   |
| `toolCalls.output`  | q    | `{ id, offset?, limit? }` → page of the stored result (redacted) | R      | T   |
| `shellJobs.list`    | q    | `{ sessionId? }` → `ShellJobView[]`                              | R      | T   |
| `shellJobs.output`  | s    | `{ jobId, after? }` → output frames (redacted, L03 §5.6 stream)  | R      | T   |
| `shellJobs.kill`    | c    | `{ jobId }`                                                      | R      | T   |
| `toolInputs.answer` | c    | `{ requestId (dec_/frm_), answer }`                              | R      | U   |
| `tools.setOverride` | c    | `{ name, enabled?, classesOverride? }` (narrow only for natives) | L      | T   |

`toolInputs.answer` of an `sfm_` request goes through `secrets.submitRequested`, which is unchanged.
`tools.setOverride` is a covered write and fails `vault.locked`. This is pulled forward from M7
(Q2).

**L09 — `rpc/guardrails.ts`, `rpc/approvals.ts` (26 new)**

| Procedure                                                                      | Kind | Access (L09 §3.1 wins) | Pkg |
| ------------------------------------------------------------------------------ | ---- | ---------------------- | --- |
| `guardrails.state`                                                             | q    | R                      | G   |
| `guardrails.rules`                                                             | q    | R                      | G   |
| `guardrails.egress`                                                            | q    | R                      | G   |
| `guardrails.budgets`                                                           | q    | R                      | A   |
| `guardrails.enforcement` (`hostId?` → `fullAccess`, `external`)                | q    | R                      | G   |
| `guardrails.explain`                                                           | q    | L                      | G   |
| `guardrails.audit`                                                             | q    | L                      | G   |
| `approvals.list`                                                               | q    | R                      | A   |
| `approvals.get`                                                                | q    | R                      | A   |
| `approvals.answer` (with `clickAt?`)                                           | c    | R (scope `approve`)    | A   |
| `approvals.retry`                                                              | c    | R                      | A   |
| `approvals.continueWithout`                                                    | c    | R                      | A   |
| `guardrails.createRule` / `updateRule` / `deleteRule`                          | c    | L                      | G   |
| `guardrails.confirmRule`                                                       | c    | L                      | G   |
| `guardrails.addEgressHost` / `removeEgressHost`                                | c    | L                      | G   |
| `guardrails.setBudget` / `removeBudget`                                        | c    | L                      | A   |
| `guardrails.setLimits`                                                         | c    | L                      | A   |
| `guardrails.setAllowUnsandboxed` (`{ value, acknowledge?, hostId? }`)          | c    | L (off: any)           | P   |
| `guardrails.clearFileTaint`                                                    | c    | L                      | G   |
| `guardrails.engageKillSwitch`                                                  | c    | R                      | A   |
| `guardrails.releaseKillSwitch`                                                 | c    | L                      | A   |
| `guardrails.reviewIntegrity` (`{ reviewed: true } \| { confirmAnchor: true }`) | c    | L                      | M   |

**L10, L21, L22, L01, L28 (11 new)**

| Procedure              | Kind | Input → output                                                                | Access     | Pkg |
| ---------------------- | ---- | ----------------------------------------------------------------------------- | ---------- | --- |
| `agents.live`          | s    | `{ after? }` → `{ seq, agentId, mood, activity, workingCount, contextUsage }` | R          | L   |
| `usage.today`          | q    | — → `TodayUsage`                                                              | R          | L   |
| `status.snapshot`      | q    | `{ focus? }` → `StatusSnapshot`                                               | R          | L   |
| `status.watch`         | s    | `{ clientId, focus?, visible, focused, after? }` → full \| patch              | R          | L   |
| `status.setFocus`      | c    | `{ clientId, conversationId?, worktreeId? }`                                  | R          | L   |
| `status.setVisibility` | c    | `{ clientId, visible, focused, detail? }`                                     | R          | L   |
| `system.v1.listRuns`   | q    | frozen v1 shape                                                               | `host:` v1 | V   |
| `system.v1.stopRuns`   | c    | frozen v1 shape                                                               | `host:` v1 | V   |
| `test.fakeModel.load`  | c    | `{ connectionId, script }` (test builds only)                                 | L          | N   |
| `test.fakeModel.calls` | q    | `{ connectionId }` → recorded requests (test builds only)                     | L          | N   |
| `test.crash`           | c    | `{ process: 'core' \| 'renderer' \| 'driver' }` (test builds only)            | L          | V   |

**Metadata.** Every procedure gets its `procedure-meta` entry:

- `kind`, `access`, `principals` and `topics`;
- `sensitive: false` for all of them;
- for `sessions.send`, `idempotent: true` with an `idempotencyKey`.

`approvals.answer` is idempotent per `(approvalId, answer)`. A second, different answer is
`approval.already_resolved` (L09 AC 15). It is not marked sensitive: the answer carries no secret.
Secure Form values still travel only through `secrets.submitRequested`, which is sensitive (R92).

**Deferred on purpose:**

- L07 queries and `context.compact` (M4);
- `status.syncNow`, `status.openPort`, `status.processes` (M8);
- `usage.costOf` and `usage.agentStats` (M8). L10 `stats` stays as M2 left it.
- `runtimes.*` (M6);
- `conversations.importHistory` (M4, with L10 import);
- `messages.*` attachments (M4).

### 2.3 Error codes, events, topics, settings, kernel_meta, message keys

| Kind                                            | Additions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Error codes (`errors.ts`)                       | **L06:** `run.not_found`, `run.invalid_transition`, `run.outcome_unknown`, `run.user_stopped`, `run.interrupted`, `run.step_skipped`, `run.external_session_required`, `queue.full` (retryable), `conversation.read_only`, `message.not_found`. **L07:** `context.message_too_large`, `context.prefix_too_large`, `context.window_exceeded`. **L08:** `tool.invalid_input`, `tool.not_found`, `tool.unavailable`, `tool.timeout`, `tool.terminated`, `tool.stale_file`, `tool.edit_no_match`, `tool.edit_not_unique`, `tool.binary_file`, `tool.unsupported_content`, `tool.invalid_block`, `tool.invalid_href`, `tool.job_not_found`, `tool.call_not_found`, `tool.input_not_pending`, `tool.input_already_answered`, `tool.input_invalid`, `tool.too_many_calls`, `tool.too_many_pending_inputs`, `tool.secret_ref_not_accepted`, `tool.use_request_secret`, `tool.override_narrows_native`, `tool.name_conflict`. **L09 §6.1:** the full table, including `approval.not_continuable` and `approval.injected_input` (catalogued now, thrown from M9). **L03:** `net.ssrf_blocked`, `net.timeout`, `net.too_large`, `row_mac.invalid` (if absent), `secret.wrong_agent` (if absent). **L22:** `status.too_many_subscribers`. Every code needs `error.<code>` strings in `en.json` and `pt-BR.json`. |
| Session event types                             | The 26 rows of L06 §3.4 at `v = 1`, except `computer.*`, `home.deferred_result` and `runtime.full_access_capped`. Those types are declared but never emitted at M3: the upcaster table must know them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Domain events (`events.ts`, catalogue L18 §2.6) | `run.queued`, `run.started`, `run.waiting`, `run.held`, `run.paused`, `run.resumed`, `run.interrupted`, `run.completed`, `run.failed`, `run.cancelled`, `run.ended`; `session.started`, `session.tainted`; `message.created`, `message.deleted`, `message.mentioned_user`; `tool.completed`, `tool.definition_changed`; `shell_job.started`, `shell_job.exited`; `step.outcome_unknown`; `approval.requested`, `approval.answered`, `approval.resolved`, `approval.expired`; `rule.created`, `rule.updated`, `rule.deleted`, `rule.pending_confirmation`; `budget.changed`, `budget.warned`, `budget.exceeded`; `egress.blocked` (with `context`); `guardrails.kill_engaged`, `guardrails.kill_released`, `guardrails.integrity_failed`, `guardrails.anchor_unconfirmed`, `row_mac.invalid`; `secure_form.requested` with `origin: 'agent'` (existing event, new origin); `needs_you.changed` (bus-only); `context.near_limit` (declared, M4). Payloads carry ids and message keys only: no text, no args, no secret (§4).                                                                                                                                                                                                                                                                           |
| Topics                                          | No new collection. `conversation:<id>` is invalidated by message and run changes (L06 §5.10). Use `tools`, `guardrails` (rules, egress, budgets, state, approvals list), `status` and `jobs:<ses_id>`. Add `approvals` as a plain collection if L09 §3 names one; otherwise approvals publish under `guardrails`. The coordinator checks this.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Settings                                        | None new (§1.2). `settings` rows of `guardrails.*` become covered (`mac` column, §2.4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `kernel_meta` keys                              | `guardrail.anchor` (encrypted anchor off macOS, L03 §5.14); `guardrail.legacySealDone` (Q3); `engine.bootId` (current boot id for `processes.boot_id`, L06 §2.6); `projections.messages` (version marker if `projections` is not a table: see §2.4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Message keys (renderer locales, both languages) | `agent.activity.{waiting,replying,tool,thinking,task}`; `agent.feed.{replied,run_failed,tool}`; `tool.label.*` (L08 §9.1 table); `inbox.decision.<kind>` and `inbox.approval_expired`; the approval card strings of L09 §9 (including `approvals.rule_not_saved_vault_locked`, `guardrails.unsandboxed.ack`, `guardrails.sandbox.ubuntu_userns`, `guardrails.anchor_unconfirmed.stricter_removed`, `guardrails.reply_in_place_risk` (declared)); run notices of L06 §3.4 "Notice messages"; `status.today_excludes_host`; `common.coming_soon` reuse for M4 surfaces.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### 2.4 Migrations

All are SQL-only and STRICT, and each file's header comment lists what it omits (R98 (b)). The
first id is `20261221000000`. The coordinator writes them; the owning package reviews the DDL
against its L-doc before the freeze.

| Id                                | Tables / changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Ref                            |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `20261221000000_engine_sessions`  | `sessions`; `runs`; `steps` (no `origin`); `session_events` (WITHOUT ROWID, PK `(session_id, seq)`, `payload` ≤ 64 KB check); `projections (name, version)`; `messages` (projection, indexes `(conversation_id, ord)`, `(session_id, first_seq)`, `run_id`, `reply_to_id`); `message_reactions` (PK `(message_id, emoji, actor)`); `checkpoints`; `file_preimages` (with `after_sha256`). **R98 ALTERs:** `ALTER TABLE conversations ADD COLUMN active_session_id TEXT REFERENCES sessions(id)`; `ALTER TABLE conversations ADD COLUMN external_thread_key TEXT` and `CREATE UNIQUE INDEX conversations_external_thread_key ON conversations(external_thread_key) WHERE external_thread_key IS NOT NULL`; `ALTER TABLE secure_forms ADD COLUMN run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`. | L06 §2.1–2.6, L02 §5.4, L03 §2 |
| `20261221000100_engine_processes` | `processes` (partial index on `boot_id` where `ended_at IS NULL`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | L06 §2.6                       |
| `20261221000200_context_init`     | `context_snapshots`, `message_token_estimates`, `section_token_cache`, `token_calibration`. The header records that `compactions` and `context_prunes` are M4.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | L07 §2                         |
| `20261221000300_tools_init`       | `tool_definitions` (with `mac` default `'unsigned'`, `classes_override`, `enabled`, `deferred_override`), `tool_calls`, `shell_jobs`, `session_tools`, `agent_inputs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | L08 §2.1–2.5, Q2               |
| `20261221000400_guardrails_init`  | `guardrail_rules`, `approvals` (without `retry_grant_json`), `budgets` with **seeded** `run` and `agent-day` rows, `budget_state`, `run_budget_extensions`, `guardrail_decisions`, `session_taint`, `run_urls`, `tainted_files`, `guardrail_first_use`, `guardrail_recipients`, `egress_hosts` with the **seeded** default lists of §5.11, `guardrail_state` (one row: `kill_engaged 0`, `epoch 0`, `row_versions '{}'`, `review_pending 0`, `mac 'unsigned'`), `unsandboxed_targets` (no seeded row: absent means default).                                                                                                                                                                                                                                                                       | L09 §2.1–2.4                   |
| `20261221000500_row_mac`          | `guardrail_narrowings`; `ALTER TABLE settings ADD COLUMN mac TEXT NOT NULL DEFAULT 'unsigned'`. No data change: the sealing step is code (Q3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | L03 §2, §5.14, L02 §5.4        |
| `20261221000600_needs_you`        | `needs_you` (L25 §2.4), if Q5 is accepted. Otherwise it moves to M7 unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | L25 §2.4                       |

The coordinator also adds `m3-schema.test.ts` and `m3-constraints.test.ts`, in the `m2-*` style:

- every table and column exists;
- every `CHECK` refuses a bad row;
- the `ALTER … REFERENCES` columns enforce their FK;
- `PRAGMA foreign_key_check` is clean after seeding;
- the static `COVERED_ROWS` test (L03 AC 38) runs here once M merges.

### 2.5 Compose wiring order (`core/api/compose/`)

First, the compose split owed since M1. `compose.ts` (≈ 420 lines) and `interceptor.ts` (325)
are split before ten new modules are wired. New files:

- `compose/{engine-runs,context,tools,guardrails,row-mac,sandbox,runtimes,recovery,status,live}.ts`.

Order inside `createCore`:

1. kernel (clock, ids, logger, domain bus), db, migrations (existing).
2. **secrets** with **row MAC** (M):
   - `vault.prepareCovered` and `vault.rowMac` become real;
   - `COVERED_ROWS` is assembled from every owner's registration (agents, folder trust, settings
     `guardrails.*`, model_defaults, provider_credentials per R102, tool_definitions, guardrail
     tables, unsandboxed_targets);
   - the legacy sealing step runs if `guardrail.legacySealDone` is absent (Q3);
   - load-time verification runs.
3. settings, agents, catalogue, providers, model-policy, provider-net, usage (existing).
   `agents.runs` is replaced by the S `RunControl` adapter (late-bound, step 9).
4. **processes** and **sandbox** (P): `ProcessSpawner` (child env from `secrets/child-env.ts`,
   process groups, `processes` rows), `Sandbox`, `EgressProxy`.
5. **workspace and tools** (T, U): `LocalWorkspace`, `ToolRegistry`, the native tool set,
   `net.guardedFetch`.
6. **guardrails** (G, A): `Guardrails.decide`, `Approvals`, `Budgets` (consumes `usage` `Spend`),
   `KillSwitch`, `Taint`. The decision cache is built after step 2's verification.
7. **context** (X): `ContextAssembler`, `TokenAccounting`.
8. **engine runs** (S):
   - `SessionLog`, `Projector`, `RunStore`, `Scheduler` (consumes provider-net `limiter` and
     settings `runs.globalLimit`), `Streams`;
   - `SearchSource('message')` is registered before `search.start()`.
9. **runtimes and runner** (N): `NativeRuntime` from `provider-net.languageModel`, and the
   `RunDriver` connecting S, X, T, G and A. Late-bound ports are resolved:
   - `agents.runs`;
   - `settings` active runs;
   - `system.activity`.
10. **inbox producers and needs-you** (A), **status** and **live** (L), as durable consumers on the
    domain bus (L18 §2.5).
11. **recovery** (V): the L06 §6.1 eight boot steps run before the RPC server accepts commands.
    `compose.ts:150` step 8 (re-evaluate holds) becomes the scheduler's first tick.

### 2.6 Dependencies, scripts, configs, test helpers, contract harness

**Dependencies** (coordinator adds, with exact pins):

- `gpt-tokenizer` (o200k BPE, L07 §5.3).
- `@vscode/ripgrep`, the bundled binary for `search_files` (L08 §5.7). It needs
  `asarUnpack` in `electron-builder` (`m3-verify`).
- `@anthropic-ai/sandbox-runtime` for macOS and Linux (L09 §5.10). Version, license and API are
  `m3-verify`; P's spike decides it (Q6).
- An HTML-to-Markdown converter for `web_fetch` `format: 'markdown'`, if L08 names none. Recommend
  a pure-JS one with no network access (e.g. `turndown` with a DOM-less parser). This is
  `m3-verify`, and P/U propose the choice in the freeze.
- No `node-pty`: terminals are M6, and `shell` uses `child_process` with process groups.

**Scripts:**

- `pnpm e2e:electron` builds with `KODA_TEST_HOOKS=1` (L28 §5.6).
- `pnpm test:contract` gains the M3 suites.

**Configs:**

- `electron.vite.config` gets a worker entry for tokenization of messages > 100 KB (L07 §8). It
  can come after M3 if the benchmark passes on the Core thread.
- ESLint: `src/renderer/src/app/activity` is forbidden in the desktop bundle (L06 AC 30). The
  existing "core module imports another module" rule must cover `core/runtimes`, `core/tools`,
  `core/workspace`, `core/guardrails`, `core/context`, `core/sandbox` and `core/status`.

**Test helpers** (coordinator, before wave 1):

- `test/fake-model/schema.ts`:
  - add `when.systemIncludes: string`, and keep `system: RegExp` for in-process tests only (Q13);
  - add `delayMs` per stream item;
  - add a `usage` override on aborts.
- `test/fake-model/script-loader.ts`: JSON scripts for `test.fakeModel.load`; the strict mode of
  L28 AC 5.
- `test/fixtures/runs/`: named run fixtures (text reply, reply with `write_file` needing approval,
  shell call, `send`-class fixture tool, budget-crossing script, 10,000-token reply), shared by the
  Core tests, the contract suite and the mock Core.
- `test/fixtures/tools/`: fixture tools with each class, including a `send` tool with
  `remote-effect` and a `crash` tool that calls `process.exit` (L06 AC 40), registered only in
  test builds.
- `core/kernel/faults.ts`: a `FaultPoints` port, generalising `secrets`' `fault?.(name)`, with named
  points:
  - `tool.afterStarted` and `tool.beforeFinished`;
  - `log.afterAppend`;
  - `rowMac.afterStep1` and `rowMac.afterStep2`;
  - `seal.beforeAnchor`;
  - `approval.beforeResolve`.

  Production passes a no-op. Test builds read `KODA_FAULTS=<point>:exit|throw` for real-process
  crash tests.

- `core/kernel/testing.ts` gains a `fakeSandbox` (records profiles, never confines) and a
  `fakeAnchor` (macOS bridge stand-in).

**Contract harness:**

- `test/contract/m3-*.contract.ts`, one file per package, run on both legs (mock Core and real
  Core);
- `transport.ts` passes `KODA_TEST_PROVIDER_BASE` and `KODA_TEST_HOOKS` to the spawned Core (owed
  from M2 D);
- `behaviour.list.json` is regenerated, because `sessions.send` joins the top-ten list.

---

## 3. Implementer work packages

Every package follows `m2-team-brief.md`:

- one worktree;
- tests named `it('L06 AC 13: …')`;
- one contract-suite file;
- the report format;
- no frozen files touched.

"Offers" and "consumes" name ports in the package's `ports.ts`. A consumed port that another
package implements is faked in tests (`core/<module>/testing.ts`) until compose wires the real one.

### Wave 1 (9 implementers, start together after the freeze)

#### S — sessions, runs, log, projection, queue, streaming

- **Goal.** L06 except the runtime loop, recovery and the parts that name later modules.
- **Owns:**
  - `src/core/engine/{sessions,runs,messages,log,queue,scheduler,streams,checkpoints}/`;
  - `src/core/engine/conversations/` (edits: status from runs, `busy`, `external_thread_key`
    validation, `active_session_id`);
  - `src/core/api/routes/sessions.ts`, `runs.ts`, `messages.ts`;
  - `test/contract/m3-sessions.contract.ts`.
- **Builds:**
  - **Log.** `session_events` append with per-session `seq`, payload cap, upcasters.
  - **Projector.** `messages@1`, reactions, conversation preview and unread columns (§5.10),
    `sessions.rebuildProjection` (AC 15).
  - **Run state machine.** The table of §4.1 as data (rows 1–38 with sub-rows), with
    `run.invalid_transition` for any missing pair (AC 5) and the kill-switch invariant enforced in
    the table: no transition to `queued`/`running` while engaged.
  - **Holds** of §4.2. `home` is declared and never set.
  - **Queue.** FIFO per session, 20 max (`queue.full`), `paused_after_failure`, promote, remove,
    `queue.continue`.
  - **Scheduler** (§5.4): every 5 s plus on every state change; limits `taskLimit`, global, per
    connection 4/2, per host.
  - **Streaming.** A delta coalescer (one frame per session per 16 ms, L27); `block_snapshot` every
    500 ms or 8 KB; `block_closed`; snapshots deleted at `message.completed`.
  - **`sessions.events`.** Replay algorithm of §5.2 (`asOf`, `live.snapshot`, `lagged`, `resync`)
    on L01 stream credit.
  - **Fork** (§5.6), **clear**, **retry versions** (§5.7), **rewind** (§5.13, preimage checkpoints
    only, Q10), **delete** with log scrub (AC 43), **export** (markdown).
  - **Message `SearchSource`** with snippet (L25 §3).
  - `RunControl` for agents: real `activeRuns` and `cancelRuns`.
  - `SessionEventsRead.toolFinished` (AC 49).
  - `RunLiveFacts` (§5.14).
- **Offers:** `SessionLog`, `RunStore`, `RunTransitions`, `Scheduler`, `MessageWriter` (for N),
  `SessionEventsRead`, `RunControl`, `LiveFacts`, `CheckpointStore`.
- **Consumes:**
  - `Workspace` for rewind restore (T; fake until merge);
  - `Taint.seed` for fork and rewind (G);
  - `KillSwitch.isEngaged` (A);
  - `ConnectionLimits` from provider-net `limiter`;
  - `AgentDirectory`;
  - settings.
- **ACs.**
  - L06: 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15, 16, 23, 24, 26, 27, 28, 29, 31, 37, 42, 43, 44,
    46, 47, 48, 49, 53 (rewind half), 55, 56, 57, 58, 71.
  - L25: 3, 4, 19.
  - L27: AC 10.
- **Deps:** freeze only.
- **Skills:** `add-rpc-endpoint`, `db-migration` (review only).

#### X — context assembly and token accounting

- **Goal.** The M3 half of L07 (§1.4).
- **Owns:**
  - `src/core/context/**`, including `prompts/` (Q11);
  - `src/core/api/routes/context.ts`;
  - `test/contract/m3-context.contract.ts`.
- **Builds:**
  - **Assembler** with the §5.1 section order and BP1–BP4 placement per adapter (Anthropic cache
    control, OpenAI and Google implicit caching are `m3-verify`).
  - **Koda system prompt** with `KODA_PROMPT_VERSION` and the token caps (AC 4).
  - **Frozen turn context** (`turn.context` event plus blob; byte-identical sections 1–11 within a
    run, AC 1).
  - **History conversion** from `messages` to AI SDK `ModelMessage[]`:
    - tool results go in the untrusted envelope from T;
    - unknown calls in history get the L07 §5.x notice (AC 38).
  - **Token estimates** with `gpt-tokenizer`, the per-message cache (`message_token_estimates`) and
    the section cache.
  - **Calibration** from reported usage (AC 6).
  - **`bufferTokens` and threshold** (AC 7).
  - **Hard checks:** `context.message_too_large` on send (AC 26), `context.prefix_too_large`,
    `context.window_exceeded`.
  - **`chat.slashCommands`.**
  - The `UsageEstimator` adapter that `usage/recorder.ts:29` waits for. It is offered to `usage`
    through compose, not by editing `usage`.
- **Offers:** `ContextAssembler.assemble(run, step)`, `TokenAccounting` (estimate, calibrate,
  `contextUsage(sessionId)` for L), `UsageEstimator`.
- **Consumes:**
  - `MessagesRead` (S);
  - `ToolRegistry.definitionsFor(run)` (T);
  - `Guardrails.visibleClasses(run)` (G, to drop tools whose classes are all denied, L08 AC 6);
  - `ModelProfile` from catalogue/model-policy;
  - the agent instructions version.
- **ACs.** L07: 1, 2, 3, 4, 5, 6, 7, 9, 25, 26, 31, 38.
- **Deps:** freeze.
- **Skills:** `add-rpc-endpoint`.

#### T — tool registry, pipeline, workspace, file and shell tools

- **Goal.** L08 §2–§5.9 and the `files` and `shell` groups of §5.10.
- **Owns:**
  - `src/core/tools/{registry,pipeline,truncate,envelope,result-store,files,shell,jobs,meta}/`;
  - `src/core/workspace/**` (with `contract.ts`, the `Workspace` contract suite run against
    `LocalWorkspace`);
  - `src/core/api/routes/tools.ts`;
  - `test/contract/m3-tools.contract.ts`.
- **Builds:**
  - **Registry.** `ToolSpec` with Zod input, classes, group, timeout, deferrable and `taints`;
    `tool_definitions` sync at boot (AC 1); overrides as covered writes through M's
    `prepareCovered`.
  - **Pipeline** §5.3 steps 1–8:
    - validate;
    - classes;
    - `Guardrails.decide`;
    - persist `tool.started` before the executor (AC 3, L06 AC 20);
    - execute with timeout and abort;
    - truncate;
    - envelope;
    - `tool.finished`.
  - **Step ordering.** At most 8 parallel reads, writes in emission order, 16 calls per step
    (AC 20, AC 46).
  - **Truncation.** 8,000 tokens, head 70 % / tail 30 %, blob of the whole result,
    `read_tool_output` (AC 4).
  - **Untrusted envelope** with a 16-hex id (AC 5).
  - **The three unknown sets** of §4.1 (R52) and `tool.terminated` (AC 28).
  - **`LocalWorkspace`:**
    - `node:fs` with the L09 §5.9 path checks, called from G's `paths/` (`O_NOFOLLOW`, handle
      re-resolution; macOS is `m3-verify`, R3);
    - temp-and-rename writes;
    - trash for `delete_path` (AC 9);
    - `search` through `@vscode/ripgrep`;
    - `listListeningPorts`, used by U for the loopback exception;
    - `watch` with `mode`.
  - **File tools:** `read_file list_dir search_files write_file edit_file move_path delete_path
read_tool_output` (stale-file check AC 7, edit uniqueness AC 8).
  - **Shell tools:** `shell job_output job_kill job_list` through P's `ProcessSpawner`:
    - env allow-list plus the four variables of §5.10 (AC 10);
    - process-group kill (AC 11);
    - background jobs (AC 12);
    - streaming redaction through the existing `secrets/redactor` stream (AC 44).
  - **`tool_search`** and deferred loading (`session_tools`, threshold
    `tools.deferThresholdTokens`, AC 16).
  - **The projector mapping** tool → `ToolCall.kind`, and the `work` grouping (AC 17). It is a pure
    function S calls.
- **Offers:** `ToolRegistry`, `ToolPipeline.run(call, ctx)`, `Workspace`, `ResultStore`,
  `ToolViewMapper`.
- **Consumes:**
  - `Guardrails.decide` and `Taint.markFile` (G);
  - `ProcessSpawner` (P; a plain `child_process` fake until merge);
  - `SessionLog.append` (S);
  - `Redactor`;
  - `BlobStore`;
  - `vault.prepareCovered` and `rowMac` (M).
- **ACs.**
  - L08: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16, 17, 19, 20, 21, 22, 28, 44, 46.
    Correction made in M9: AC 17 was accepted with the pure mapping and its test alone. No code
    called it in the desktop build, so no chat there showed a tool call or the thinking before M9
    wrote the `work` blocks (R4836).
  - L03: 10, 11 (with G), 53, 54.
  - L10: AC 34.
- **Deps:** freeze.
- **Skills:** `add-tool`, `add-rpc-endpoint`.

#### U — web, UI and meta tools, `net.guardedFetch`, agent-origin Secure Forms

- **Goal.** The `web` and `ui` groups of L08 §5.10, `request_secret`, and L03 §5.11.
- **Owns:**
  - `src/core/tools/{web,ui,secret}/`;
  - `src/core/provider-net/guarded/` (the guard reuses `provider-net/ip.ts` and `transport.ts`;
    no edits outside `guarded/` except an export line in `provider-net/index.ts`, reviewed by the
    coordinator);
  - `test/contract/m3-tools-ui.contract.ts`.
- **Builds:**
  - **`net.guardedFetch(consumer, url, opts)`.** Address rules, pinning through a custom `lookup`,
    redirect re-checks, the per-consumer table, the `HTTPS_PROXY` CONNECT path, and the `web-fetch`
    loopback exception through `Workspace.listListeningPorts`.
  - **`web_fetch`.** Markdown/text, `max_bytes`, taint, envelope, URL recording in `run_urls`.
  - **`web_search`.** Provider-native search only where the model profile has it (L04), with its
    per-request fee recorded by L21; otherwise the tool is not exposed (Q9).
  - **UI tools:**
    - `ask_user` and `request_decision` (`agent_inputs`, `form` and `decision` blocks, the
      first-of-two rule, AC 15);
    - `update_plan`;
    - `render_block` (href and chart validation, `block-resolve` images through the media
      allow-list, AC 14);
    - `react`.
  - **`request_secret`:**
    - an agent-origin Secure Form with a required `host` binding;
    - not exposed while tainted, and `secret.request_tainted` if called (L03 AC 24, L08 AC 25);
    - `sfm_` blocks;
    - the run gets refs only (L03 AC 8).
  - **`toolInputs.answer`.**
- **Offers:** `GuardedFetch`, the tool specs for the registry, `AgentInputs`.
- **Consumes:**
  - `ToolRegistry.register` (T);
  - `SecureForms` (secrets);
  - `Taint` (G);
  - `Workspace.listListeningPorts` (T);
  - `ModelProfile` (search capability);
  - `UsageLedger` (search fee).
- **ACs.**
  - L08: 14, 15, 25, 26.
  - L03: 8, 16 (the `link-preview` consumer only if L03 assigns it M3; otherwise M4), 17, 24.
  - L09: 22.
- **Deps:** freeze.
- **Skills:** `add-tool`.

#### G — guardrails policy engine

- **Goal.** L09 §5.1–§5.7, §5.9, §5.15, §5.17 and §5.18's table lookup for the native column.
- **Owns:**
  - `src/core/guardrails/{decide,modes,rules,argv,paths,taint,egress-lists,audit,explain,enforcement}/`;
  - `src/core/guardrails/index.ts` and `ports.ts` (G owns the module surface; A adds its exports
    through a reviewed one-line change);
  - `src/core/api/routes/guardrails.ts`, rule, egress, taint and query handlers;
  - `test/contract/m3-guardrails.contract.ts`.
- **Builds:**
  - **`Guardrails.decide(call)`.** Synchronous, p99 < 1 ms (L09 §8); effective mode = min(mode,
    caps); steps 0–27 and 10a as a table-generated test (AC 3); base table mode × class × location
    (AC 1, 2).
  - **Rules.** Matchers, `rule.too_broad` (AC 10), ask-over-allow (AC 9), `pending_confirmation`,
    MAC-valid only (AC 37 with M).
  - **Argv classification** (§5.7.2–5.7.4):
    - the read-only set;
    - `WRAPPERS`;
    - the opaque set;
    - git config writes as `persistent_instructions`;
    - the PowerShell tokenizer for `win32` targets (`argv/pwsh-aliases.ts`, AC 59).
  - **Path checks** §5.9 steps 1–6 as a library T calls, with the denylist (built-in plus
    `guardrails.denylistExtra`). `agents/folders.ts:26` and `secrets/folder-paths.ts:79` switch to
    it through compose.
  - **Taint.**
    - Session state: clean → exposed → tainted.
    - Sources §5.15.
    - `tainted_files` with sha256 match.
    - URL rule step 23 (`run_urls`).
    - `/clear` resets; compaction never does.
    - `Taint.fileMark` and `Taint.markFile`.
    - Seeding for fork and rewind (AC 46).
  - **Egress lists** (default and user, the class model) for P's proxy; `guardrails.egress`,
    `addEgressHost`, `removeEgressHost`.
  - **Audit.** `guardrail_decisions` row in the same transaction as the `tool_calls` change
    (AC 33); daily prune at `guardrails.auditRetentionDays`.
  - **`guardrails.explain`** and **`guardrails.enforcement`**: the native column all `M`, CLI
    columns from the frozen matrix and unused until M6.
- **Offers:** `Guardrails` (`decide`, `visibleClasses`, `effectiveMode`), `PathPolicy`, `Taint`,
  `EgressPolicy`, `RuleStore`.
- **Consumes:**
  - `Approvals.raise` (A; G returns `ask` with details, and the pipeline asks A);
  - `vault.rowMac` and `verifyRowMac` (M);
  - `AgentDirectory` (mode, flags, `perm_mac` verified by M);
  - settings;
  - the `IntegrationGrants` port (M5; `noGrants` default).
- **ACs.** L09: 1, 2, 3, 4, 5, 6 (ask half), 8, 9, 10, 11, 12, 13, 14, 20, 22 (with U), 23, 27,
  29, 33, 35, 36, 37, 46, 53, 59, 70, 72.
- **Deps:** freeze.
- **Skills:** none specific; the L09 §5.2 table is the test generator.

#### A — approvals, budgets, kill switch, loop limits (wave 1); producers (wave 2)

- **Goal.** L09 §4 (approval state machine), §5.8, §5.12, §5.13, §5.14 and §5.16. Wave 2 adds L25
  producers and needs-you.
- **Owns:**
  - `src/core/guardrails/{approvals,budgets,kill-switch,limits}/`;
  - `src/core/inbox/{producers,needs-you}/` (wave 2);
  - `src/core/api/routes/approvals.ts`;
  - `test/contract/m3-approvals.contract.ts`.
- **Builds.**

  Wave 1:
  - **Approvals:**
    - 10 kinds with expiries from settings (attended 24 h, unattended 30 min; `remoteCallMinutes`
      unused at M3);
    - max 8 pending per run (`too_many_approvals`);
    - answer, retry and continue-without;
    - concurrency (exactly one answer wins, AC 15);
    - expiry **fails closed**: the call is denied and the run held `approval-expired` (AC 16);
    - `superseded` on a new user message (AC 17);
    - "Always allow" creates rules through G (never in unattended runs; `vault.locked` path, AC 68).
  - **Budgets:**
    - seeded rows, basis `billable`/`equivalent`;
    - pre-call evaluation with the output clamp (AC 44);
    - `budget_state` updates on `usage.recorded`, with `warned` and `exceeded` once per period;
    - run extension;
    - `held(budget)` for day and month (AC 30, 31, 42, 43);
    - `Budgets.copyAgentDay`.
  - **Loop limits** §5.12: steps, wall time counted only in `running`, identical calls, repeated
    results, consecutive failures (AC 29 with G).
  - **Kill switch** (§5.16):
    - engage within 1 s: runs go to `paused` with `resume_to = queued`; in-flight calls are
      aborted; jobs are killed; approvals are cancelled except `outcome_unknown`;
    - release resumes nothing;
    - engageable while locked (AC 67);
    - the global shortcut and tray actions through the HostBridge (`shortcut.fired`,
      `tray.action`, `os.globalShortcut.register`).

  Wave 2:
  - **Inbox producers** (L25 §5.x table):
    - `approval.requested` → `decision` item;
    - `approval.expired` → `failed`/`approval-expired` with Retry / Continue without it / Stop
      actions;
    - `run.failed` coalesced per conversation;
    - `run.waiting` forms.
  - **The snooze cap** at approval expiry (`inbox/commands.ts:59`, owed from M1).
  - **The `needs_you` projection** for keys `run:` and `apr:`, `needs_you.changed`,
    `needsYou.count` (Q5), and rebuild from cursor (L25 AC 23).

- **Offers:** `Approvals`, `Budgets`, `KillSwitch`, `LoopLimits`, `NeedsYou`.
- **Consumes:**
  - `RunTransitions` (S);
  - `Spend` and `UsageLedger.maxNextCallCost` (L and usage);
  - `RuleStore` (G);
  - row MAC (M);
  - the `HostBridge` shortcut and tray messages;
  - the `Inbox` writer.
- **ACs.**
  - L09: 6 (`always-allow` refusal), 15, 16, 17, 30, 31, 32, 42, 43, 44, 47, 67, 68, 69, 78, 79.
  - L06: 33, 35, 36, 68.
  - L25 (wave 2): 7, 8, 13, 14, 20, 22, 23, 37.
  - L22: 23 (kill switch half, with L).
- **Deps:** freeze. Wave 2 needs S and N merged.
- **Skills:** `add-rpc-endpoint`.

#### M — row MAC, covered rows, anchor, sealing, integrity

- **Goal.** L03 §5.14 and L09 §5.19 at M3 (R98 (c)).
- **Owns:**
  - `src/core/secrets/row-mac/**`;
  - `src/core/secrets/covered-rows.ts`;
  - `src/core/secrets/vault.ts` (replace the M1 throws);
  - `src/main/bridge/vault-anchor.ts` (main's handlers for `vault.anchorRead`, `anchorWrite` and
    `anchorDelete`; macOS Keychain through L29's `koda-keychain` addon, `m3-verify`; other platforms
    answer "not supported" and the Core uses `kernel_meta`);
  - `test/contract/m3-integrity.contract.ts`.
- **Builds:**
  - **`COVERED_ROWS`** with the registration API each owner calls from its module, and the static
    test (L03 AC 38).
  - **MAC format and epoch.**
  - **The `prepareCovered` / `rowMac` write protocol:**
    - mutex;
    - ticket;
    - anchor steps 1 and 3;
    - the 2 s timeout → `vault.locked` with reason `anchor_unavailable`.
  - **Verification at load** (two outcomes), reset actions per entry, the `row_mac.invalid` and
    `guardrails.integrity_failed` events, and the cap at `ask` until reviewed.
  - **Narrowings and revocations while locked** go to `guardrail_narrowings`, merged at unlock
    (L03 AC 42, 49). `folders.untrust` switches to the overlay (`secrets/folder-trust.ts`, M1
    interim, L03 §5.15).
  - **The sealing step** (seed, import, foreign restore, vault reset).
  - **The one-time legacy seal** of rows from M1/M2 dev builds (Q3).
  - **`storage/restore.ts` and `import.sanitize`** iterate `COVERED_ROWS` (L02 §5.8, §5.10). This
    is an edit in `core/storage`, coordinated with the storage owner, because nobody else touches
    storage at M3.
  - **`guardrails.reviewIntegrity`**, and `guardrails.state.integrity`.
  - **Signing call sites** for the existing writers of `agents.perm_*` (`agents/insert.ts:59`,
    update), `trusted_folders`, `model_defaults` (`fallback_allow_crossing`) and
    `provider_credentials` (`rotate_on_limit`) per R102. Each is a one-call change in the owner's
    file, listed in the package report for the coordinator to review.
- **Offers:** `vault.prepareCovered`, `vault.rowMac`, `vault.verifyRowMac`, `CoveredRows.register`,
  `Integrity`.
- **Consumes:** `HostBridge` anchor calls, `KernelMeta`, the vault keys.
- **ACs.**
  - L03: 26, 29 (`[macos-ci]`), 30, 32 (settings half), 36 (on `guardrail_rules` and
    `unsandboxed_targets`; the `runtime_full_access_acks` half is M6), 37, 38, 39, 42, 43, 44, 49,
    50, 59.
  - L09: 37 (with G), 53, 69, 71.
  - L10: AC 26.
- **Deps:** freeze.
- **Skills:** `db-migration` (review).

#### P — process spawner, sandbox, egress proxy

- **Goal.** L09 §5.10–§5.11 for the local target, and L06 §2.6 `processes`.
- **Owns:** `src/core/processes/**`, `src/core/sandbox/**`, `src/core/egress-proxy/**`,
  `test/contract/m3-sandbox.contract.ts`.
- **Builds.**
  - **Spike first (days 1–3).** `@anthropic-ai/sandbox-runtime` on Linux (bubblewrap) and macOS
    (Seatbelt), with the profile of §5.10: write roots, read roots, toolchain paths, denylist,
    git-internal writes denied, per-worktree caches. The result is written into the package report
    (Q6).
  - **`ProcessSpawner`:**
    - `child_process.spawn` with `detached` process groups (POSIX) or a Job Object (Windows,
      `m3-verify`);
    - environment from `secrets/child-env.ts`;
    - `processes` rows with `pid`, `pgid`, `proc_start_time` (`m3-verify` per OS), `boot_id` and
      `command_hash`;
    - kill-tree with the SIGTERM → SIGKILL escalation within 3 s (L06 AC 9).
  - **`Sandbox.wrap(command, profile)`.**
    - Fail closed on macOS and Linux with `sandbox_unavailable` and reasons `bwrap_missing`,
      `userns_restricted`, `seatbelt_failed`.
    - `unsandboxed_targets` rows; `guardrails.setAllowUnsandboxed` with the acknowledgement as a
      covered write (M); the effective-mode cap at `auto-edit` until acknowledged; the local
      Windows default.
    - The Ubuntu AppArmor message.
  - **`EgressProxy`:**
    - a loopback HTTP CONNECT and SOCKS listener with a per-process-group token;
    - host lists from G;
    - `fetch-only` only for tainted or unattended runs;
    - `egress.blocked` plus the `blocked_hosts` list in the tool result;
    - an `egress` approval raised through A;
    - the per-group "connection made" signal for shell taint (L08 AC 24).

    Browser listeners (L23) and SSH forwards (L24b) are M9 and M10.
- **Offers:** `ProcessSpawner`, `ProcessRegistry` (for V's reaping), `Sandbox`, `EgressProxy`,
  `SandboxStatus` (for `guardrails.state` and L22).
- **Consumes:** `EgressPolicy` and `PathPolicy` (G), `Approvals.raise` (A), row MAC (M), `ChildEnv`
  (secrets).
- **ACs.**
  - L09: 26 (`[linux-ci]` and `[macos-ci]`), 28, 40 (`[manual]`), 45, 65, 71 (with M).
  - L08: 11, 24 (with T).
  - L06: 9 (kill half), 19 (reap half, with V).
- **Deps:** freeze. Wave 2 continues with T's shell running inside the sandbox end to end.
- **Skills:** none.

#### R-a — renderer data layer, mock Core, simulator move

- **Goal.** L30 §5.3 and §5.9 for the M3 rows, run against both legs of the contract suite.
- **Owns:**
  - `src/renderer/src/services/mock-core/handlers/{sessions,runs,messages,tools,approvals,guardrails,status,live,usage}.ts`;
  - `src/renderer/src/services/mock-core/simulator/{activity,replies,runs}.ts`, moved from
    `app/activity/activity-engine.ts` and `features/chat/lib/canned-replies.ts`;
  - `src/renderer/src/services/views/{chat,tools,approvals,status}.ts` (view mappers:
    `labelKey` → label, activity refs);
  - `src/renderer/src/services/data/streams.ts` (adds `sessions.events`, `agents.live`,
    `status.watch`);
  - `test/contract/m3-renderer-meta.contract.ts`.
- **Builds:**
  - **Mock handlers** for every §2.2 procedure that has a screen at M3, with the same topics,
    `idempotencyKey`, `expectedRev` and coalescing windows (16/50/1,000 ms) as the Core.
  - **The simulator:**
    - `sessions.send` starts a scripted run from `test/fixtures/runs` (the same fixtures as the
      Core): `run.started`, token deltas every `TOKEN_MS`, block snapshots, tool steps, an
      approval for the approval fixture, and `run.completed` after `SETTLE_MS` (2,400 ms);
    - the idle loop emits `agents.live`;
    - `?live=on|off` (L30 AC 18, 19).
  - **The legacy adapter** routes `chat.messages`, `chat.slashCommands`, `session.status` and
    `agents.activityScript` to the new procedures. On the desktop, anything unimplemented returns
    `unavailable`.
- **Offers:** the mock leg of every M3 contract suite.
- **Consumes:** the frozen contracts only.
- **ACs.** L30: 18, 19. L06: 30 (with R-b, lint half).
- **Deps:** freeze.
- **Skills:** `wire-feature-store` (data half).

### Wave 2 (7 implementers, after S, X, T, G, A-wave-1 and M merge; P and U may still be closing)

#### N — native runtime and run driver

- **Goal.** L05 §3 (interface), §5.1–5.2 (native), §5.12 (interrupt), and the run loop that
  connects everything.
- **Owns:**
  - `src/core/runtimes/{ports.ts,index.ts,native/**}`;
  - `src/core/engine/runner/**`;
  - the `test.fakeModel.*` routes (test builds);
  - `test/contract/m3-runs.contract.ts`.
- **Builds:**
  - **`AgentRuntime`** with `capabilities`, `start`, `send`, `steer`, `interrupt`, `resume`,
    `compact` (rejects at M3), `dispose`, `events` and `oneShot`.
  - **`NativeRuntime`.** One step = one `streamText` call:
    - tools are declared **without `execute`** (L05 AC 3);
    - `RuntimeEvent`s are mapped from the AI SDK stream parts (`m3-verify` against `ai` 7.1.4);
    - usage is reported per call with `reportKind = 'per-call'`;
    - image-URL downloads are refused (Q16).
  - **`RunDriver`.**
    - Per step: assemble (X) → budget check and output clamp (A) → model call through
      `provider-net.languageModel` with the limiter and retry → stream to S (deltas, snapshots) →
      tool calls through T's pipeline (G decides, A asks) → next step or completion.
    - Steer cuts the stream and completes the message as `steered` (L06 AC 6, 7).
    - Pause at a step boundary (AC 8); stop (AC 9).
    - Usage-limit holds from L04 windows (AC 69).
    - Role calls (AC 73).
    - The run title as a one-shot within R97 reach.
    - `agent.no_model` on send when the agent has no reachable model (L10 AC 21 end to end, owed
      from M2 C).
  - **Ledger:**
    - every engine call recorded with `root_run_id` attribution;
    - aborted streams estimated through X's estimator (L21 AC 8).
  - **The `test.fakeModel.load` and `calls` routes** in test builds.
- **Offers:** `RunDriver.start(runId)`, `RuntimeRegistry` (only `native` at M3).
- **Consumes:** S, X, T, G, A, provider-net, usage, catalogue/model-policy (`isReachable`,
  fallback).
- **ACs.**
  - L05: 3.
  - L06: 6, 7, 8, 9, 20, 32 (with L), 34, 36 (with A), 50, 69, 73.
  - L07: 5 and 6 end to end.
  - L10: 21.
  - L21: 8.
  - L28: S1, S3 (with S), S14 (with A).
- **Deps:** S, X, T, G, A (wave 1).
- **Skills:** `add-rpc-endpoint`.

#### V — recovery, outcome-unknown, quit gate, system.v1 runs

- **Goal.** L06 §6 (boot recovery §6.1, unknown resolution §6.2 and §5.11) and §5.5 stop semantics
  across restarts.
- **Owns:**
  - `src/core/engine/recovery/**`;
  - `src/core/kernel/faults.ts` adoption sites (fault points are named in the owners' code; V
    writes the crash tests);
  - the `system.v1.listRuns`, `system.v1.stopRuns` and `test.crash` routes;
  - `e2e/electron/run-recovery.electron.ts`.
- **Builds the 8 boot steps:**
  1. Reap `processes`, guarded by `proc_start_time`.
  2. Interrupt runs.
  3. External waits.
  4. Classify open calls into the three unknown sets; `read`/`write` calls fail with
     `run.interrupted`.
  5. Model steps.
  6. Rehydrate native waits (`waiting_approval` survives, AC 38).
  7. Resume policy `runs.autoResume = safe | off`; skipped while the kill switch is engaged.
  8. Re-evaluate holds.

  It also builds:
  - **`outcome_unknown` approvals** with `happened`, `run_again` and `skip`. `runs.resume` is
    refused with `run.outcome_unknown` while one is open. `run_again` is refused with
    `guardrail.killed` while engaged.
  - **Graceful quit** leaves a `send` call `unknown`, not failed (AC 39).
  - **A crash loop** on a crashing tool stops re-queueing after the first crash (AC 40).
  - **`system.activity` run counts** and the quit gate's `confirmClose` input.

- **Offers:** `BootRecovery` (replacing `api/ports.ts:76`'s stub).
- **Consumes:** S, T (tool-call store), P (`ProcessRegistry`), A (approvals), the `faults` port.
- **ACs.**
  - L06: 17, 18, 19, 38, 39, 40, 41, 51, 64, 65, 67, 70.
  - L08: 21, 22.
  - L28: S2, S2a, and the Electron "Core crash → restart → resubscribe" with a run in flight.
- **Deps:** S, T, A, P.
- **Skills:** none.

#### L — live facts, mood and activity, status stream, today's numbers

- **Goal.** L10 §3.3 and §5.6.1–5.6.4, L22 (M3 row), and L21 (`usage.today`, `Spend`).
- **Owns:**
  - `src/core/status/**`;
  - `src/core/agents/live/**` (a new subdirectory; the agents owner reviews);
  - `src/core/usage/{today,spend}.ts` (new files; the existing usage files are untouched);
  - the routes for `agents.live`, `status.*` and `usage.today`;
  - `test/contract/m3-status.contract.ts`.
- **Builds:**
  - **Mood** (first matching row of the §5.6.1 table), with the 8 s `success` and 10 min `error`
    re-evaluations scheduled on `kernel/clock`.
  - **Activity message refs**, `workingCount`, and `contextUsage` from X.
  - **`agents.live`**, coalesced to ≤ 1 item per agent per 250 ms.
  - **The durable `activity` consumer** writing `agent_activity` (L10 AC 27).
  - **`status.watch`:** a full snapshot first, then patches (≤ 4/s per visible client).
  - **`running` and `runningAgents`**, `needsYou` from A, the today fields from `usage.today`, and
    `guardrails.killSwitch` and `sandbox`.
  - **Every M8 field honest:** `ports`, `memoryBytes`, `cpuPercent` and `processes` are `null`;
    `sync` is `'none'`; `ci` is absent; `hosts` is the local host only.
  - **`Spend`** for A, from `usage_hourly` plus estimated in-flight rows.
  - **`usage.today`.**
- **Offers:** `LiveFacts` stream, `Spend`, `StatusStream`.
- **Consumes:** S `LiveFacts` and session events, A `NeedsYou` and `KillSwitch`, P `SandboxStatus`,
  X `contextUsage`, the usage ledger.
- **ACs.**
  - L10: 11, 12, 27.
  - L22: 1, 2, 3, 4, 18, 19, 21, 22, 23.
  - L21: 11.
  - L06: 29 (stream half), 32 (CPU half).
- **Deps:** S, A, X (wave 1).
- **Skills:** `add-rpc-endpoint`.

#### R-b — renderer screens and e2e

- **Goal.** Chat, composer, pending card, run controls, status bar and kill switch on real data.
  `app/activity` is deleted.
- **Owns:**
  - `src/renderer/src/features/chat/**`: `store/chat-store.ts` (L30 row 13), `components/transcript`,
    `blocks` wiring, `composer` (send, steer, queue list, stop), `pending/PendingRequestCard.tsx`
    (approval answers, forms through `toolInputs.answer` and Secure Form);
  - `src/renderer/src/shared/agents/live-store.ts` (row 28; `setAgentLive` and `settleAgent`
    removed);
  - `src/renderer/src/features/statusbar/**` (hooks on `status.watch`; Today, Agents and NeedsYou
    items; the new kill-switch item);
  - `features/inbox/store.ts`, the `decide` → `approvals.answer` part only;
  - deletion of `src/renderer/src/app/activity/**`;
  - `e2e/flows.spec.ts` additions and `e2e/electron/chat.electron.ts`.
- **Builds:**
  - **Paged `messages.list`** plus `sessions.events` slices.
  - **The streaming message isolated** in its own store slice and applied per
    `requestAnimationFrame` (L27 B6, B7).
  - **`phase` derived from the head run.**
  - **The approval card:**
    - expiry countdown;
    - Always allow hidden when not offered;
    - "No sandbox" detail;
    - the Retry / Continue without it / Stop actions for `approval-expired`.
  - **Composer attach** shows "Coming soon" on the desktop (Q8).
  - **The context meter** stays `unavailable` until M4 (L30 row `chat.contextUsage`).
  - **The kill-switch item** with the release confirmation listing paused runs.
  - **Both locales.**
- **ACs.**
  - L06: 30.
  - L30: 19 (store half).
  - L27: B6 and B7 (timing, Chromium).
  - L28 Electron: "chat with approval", "reload the window during a run", "Core crash → restart →
    resubscribe" (with V).
- **Deps:** R-a, plus S, N and L merged for the Electron scenarios.
- **Skills:** `wire-feature-store`.

#### Continuations (same implementers as wave 1)

- **P2:** shell inside the sandbox end to end on Linux CI and macOS CI; egress taint into T's
  result; L09 AC 26 and 45 on both.
- **S2:** rewind restore through `Workspace` (L06 AC 21/22 preimage variants), fork and rewind taint
  with G.
- **X2:** BP placement per real provider once N runs (`m3-verify` cache hits on the real
  provider smoke run).

### Package and wave summary

| Wave | Packages                               | Implementers |
| ---- | -------------------------------------- | ------------ |
| 1    | S, X, T, U, G, A, M, P, R-a            | 9            |
| 2    | N, V, L, R-b, A (producers), P2, S2/X2 | 7            |

---

## 4. Security requirements

### 4.1 Rules every package follows

1. **Path scope and tool sandboxing.**
   - Every path argument of every tool goes through G's §5.9 algorithm before any `fs` call:
     NFC, realpath of the deepest ancestor, component-wise compare, `O_NOFOLLOW` plus handle
     re-resolution, temp-and-rename writes, `lstat`-only listing.
   - The denylist applies in every mode, including `full-access`, and inside the sandbox profile.
   - File tools never write inside `.git`.
   - Every `execute` runs inside P's sandbox on macOS and Linux, or is denied
     (`sandbox_unavailable`) until the user turns on `allowUnsandboxed` for that target with the
     acknowledgement.
   - No package calls `child_process` directly: only `ProcessSpawner`. A lint rule bans it outside
     `core/processes`.
2. **Taint.**
   - A session that read untrusted content (`web_fetch`, a networked shell, an unsandboxed shell,
     marked files, tool-output pages of an untrusted result) is `tainted`.
   - While tainted, every `execute send spend delete publish` call, and every `write` with
     `network`, **asks**. No allow rule and no mode skips this (steps 14 and 22).
   - `request_secret` is not exposed.
   - Only `fetch-only` egress is allowed, and only URLs present verbatim in a search result or a
     user message are fetched without asking (step 23).
   - Compaction never clears taint; only `/clear` and `guardrails.clearFileTaint` do.
   - Tool results are wrapped in the untrusted envelope with a fresh 16-hex id that a result
     cannot close (L08 AC 5).
3. **Approvals fail closed.**
   - An expired approval denies the call and holds the run `approval-expired`. Nothing is executed
     on expiry, on Core restart, or on kill-switch engagement.
   - A missing, malformed or late answer is a deny.
   - Exactly one answer wins (AC 15).
   - `always-allow` is never offered for `spend`, for unattended runs, or for tainted
     `write-capable` egress.
   - A rule created while the vault is locked is not saved, and the card says so.
4. **No secret in transcripts, events, logs or tool results.**
   - Tool output, shell job output and model text pass the streaming redactor
     (`secrets/redactor.ts` stream mode) before they reach `session_events`, blobs, logs or the
     wire.
   - Events and `guardrail_decisions` store only `args_digest` plus a redacted target.
   - `request_secret` returns refs (`secret://`), never values.
   - The L28 I2 canary scan runs over `session_events`, `messages`, `tool_calls`, blobs, logs and
     the fake model's recorded request bodies after every M3 integration scenario. It runs through
     the interceptor (owed from M1 P2).
5. **Child environment allow-list.**
   - Every spawned process gets only L03 §5.5's allow-list, plus the four shell variables of L08
     §5.10 and the per-worktree cache variables of L09 §5.10.
   - `SSH_AUTH_SOCK`, cloud keys and tokens never pass (L03 AC 10).
   - The static test of L03 AC 53 covers `core/processes`.
6. **SSRF guard for web fetch.**
   - `web_fetch` and `render_block` images use only `net.guardedFetch`.
   - All A/AAAA records are checked; the connection is pinned to the checked IP; each redirect hop
     is re-checked.
   - No cookies, auth or referrer are sent.
   - Loopback is allowed only for a port the same session's shell job holds, on the local target,
     and never a Koda port.
   - The AI SDK's own URL download is disabled (Q16), so no model-directed fetch bypasses the guard.
7. **Recovery never repeats side-effecting calls.**
   - `tool.started` is committed before the first side effect.
   - At boot, an open call in the remote-effect, process or home-effect set becomes `unknown` with
     an `outcome_unknown` approval. It is never re-run automatically, and `runs.resume` is refused
     until it is resolved.
   - `run_again` is an explicit human answer.
   - Auto-resume (`safe`) re-queues only runs whose open calls were `read`/`write` and failed with
     `run.interrupted`.
8. **Integrity.**
   - Rows that widen access (`COVERED_ROWS`) are written only through `prepareCovered` and
     `rowMac`.
   - A row found unsigned, invalid or replayed is reset to its narrower default, and modes are
     capped at `ask` until reviewed.
   - No tool can change permissions, mode, grants, rules, egress or budgets (L08 AC 19, static
     test).
9. **Kill switch.**
   - Engaging it works while the vault is locked, from the status bar, tray, global shortcut and
     RPC, and takes effect within 1 s.
   - While engaged, no transition leads to `queued` or `running`, and no model call (title,
     compaction) is made.
10. **Determinism and validation.**
    - Model output, tool input, tool results crossing back into the Core, fake-model scripts and
      `test.*` inputs are Zod-parsed.
    - Time comes from `kernel/clock`, including the expiry and mood timers.
    - `test.*` procedures exist only when `__KODA_TEST_HOOKS__` is true. A bundle test asserts
      their absence in the production build.

### 4.2 Adversarial review focus (max 3 rounds, `logic-phase.pt-BR.md` orchestration rules)

- **G, M, P, T:**
  - a symlink or hard-link race on every file tool;
  - a denylisted path reached through `extraDirs`;
  - argv evasion (wrappers, PowerShell aliases, `git -c`);
  - a rule MAC forged or replayed;
  - anchor rollback;
  - a sandbox escape through toolchain paths;
  - egress through a `write-capable` relay while tainted.
- **N, X:**
  - prompt-injection paths into instructions;
  - a tainted summary missing its envelope;
  - a tool result closing the envelope;
  - BP placement leaking another session's prefix.
- **S, V:**
  - a replay of `sessions.events` across sessions;
  - deleted-message text surviving in the log;
  - an unknown call re-executed by any path (auto-resume, retry, steer, fork).
- **U:**
  - DNS rebinding;
  - redirect to a private address;
  - an IPv6-mapped IPv4 address;
  - `request_secret` with a host the user did not see.

---

## 5. Merge order, exit gate, deferred, verify markers, owed items

### 5.1 Merge order

| Step | Merge                                                             | Gate before the next step                                                  |
| ---- | ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 0    | Coordinator freeze (§2), compose split, test helpers              | `pnpm check`; `m3-schema` tests; mock leg of every M3 suite compiles       |
| 1    | M                                                                 | covered-row static test; legacy seal on an M2 dev database fixture         |
| 2    | G, then A (wave 1)                                                | L09 §5.2 table test green; kill switch on a fake run store                 |
| 3    | P, T, U (T after P's `ProcessSpawner` interface, not its sandbox) | `Workspace` contract suite; L08 ACs in scope                               |
| 4    | S, X                                                              | log, projection and replay ACs; L07 hard checks                            |
| 5    | R-a                                                               | `test:contract` mock leg for every M3 procedure                            |
| 6    | N                                                                 | S1 headless with the fake model; one real-provider smoke run (`m3-verify`) |
| 7    | V, L, A (producers)                                               | S2, S2a, S14; L22 and L25 ACs in scope                                     |
| 8    | R-b, P2, S2/X2                                                    | `pnpm e2e`, `xvfb-run -a pnpm e2e:electron` with the M3 scenarios          |

### 5.2 Exit gate

Evidence at `42aa80b6` on 2026-12-16. The local gate used one heavy command at a time.
A checked handoff records an explicit owner for the remaining variant.

- [x] Three consecutive `CI=1 pnpm check` runs each passed 4,793 tests with 13 skips.
      The commands cover the three TypeScript projects, lint, the spec regression check
      and unit tests. Formatting and the production build passed.
- [x] `pnpm contract:top-commands --check` passed. The mock suite passed 159 tests
      and skipped 156. The combined suite passed 314 and skipped 1.
      The matrix recorded both responses on all 214 implemented paths of the 216 in
      0.4.0. It validated successes on both transports for 201. For 13, at
      least one side established a typed refusal only. These paths were `app.chooseFolder`,
      `app.revealPath`, `guardrails.confirmRule`, `links.preview`, `secrets.copy`,
      `secrets.reveal`, `storage.deleteBackup`, `storage.export`, `storage.import`,
      `storage.inspectImport`, `storage.restore`, `storage.wipe` and `vault.reset`.
      The combined suite skipped the PWA bundle check until M10. M4 owns
      `storage.importAgents` and `storage.recount`.
  - [x] In a fresh Linux checkout the mock run passed 157 and skipped 158. The
        desktop and web bundles were absent before the combined build. In CI the
        combined run passed 310 and skipped five, including three background jobs
        in `m3-shell-jobs.contract.ts` and the S2 shell case in `m3-recovery.contract.ts`.
        Those four require the sandbox. With Bubblewrap and socat in the Linux VM,
        all ten shell job and all eight recovery tests passed. Only the PWA check
        remained skipped. The Linux matrix also validated successes on both
        transports for 201 paths and recorded no missing implementations in scope.
- [x] `pnpm e2e -- --trace off` passed 149 browser tests. In a disposable Linux
      environment `xvfb-run -a pnpm e2e:electron` passed 30, including all of the following.
  - [x] Chat, tool approval, execution and completion in `chat.electron.ts`.
  - [x] Reload with an active run, same process and resumed transcript.
  - [x] Forced Core restart and resubscription in `run-recovery.electron.ts`.
  - [x] The same 30 cases passed on a separate Linux VM with Bubblewrap and socat,
        `CI=1`, `KODA_REQUIRE_SANDBOX=1` and Playwright retries disabled. L01 AC 7
        covers live and held runs, an idle quit, and changes inside the tray debounce.
        The listening server and Windows desktop variants still require separate checks.
- [x] Real headless Core with scripted providers. `m3-scenarios.contract.ts` covers
      S1 and S3. DMs keep their title, so S1 expects chat charges only. S2 and S2a
      exercise crash recovery in `m3-recovery.contract.ts`. In `m3-budget.contract.ts`
      S14 charges 240,070 micro-USD, holds through a smaller budget increase, resumes
      the same run after a sufficient increase and ends with 240,087 micro-USD.
- [x] Of 203 distinct AC identifiers in the §3 packages, 202 have numbered tests.
      L06 AC 64 and 70 run in `api/compose/runner-tools.test.ts`. L03 AC 39 is assigned
      to M11. The L08 AC 13 local variant is tested and the SSH variant belongs to M10.
      The repository-wide floor is 423/1,360, plus two manual entries. Strict
      coverage remains open for later milestones.
- [x] L28 I2 scanning ran on disposable Core, real transport and Electron fixtures.
      Controls detected planted leaks before normal cleanup and on crash, in the child
      argument list and environment, raw files, SQLite cells and fake provider traffic.
      §5.3 records the SSH and relay scope. Browser preview tests use fixtures.
- [x] The production desktop build and release marker check passed. The JavaScript in
      main, preload and renderer contained no fixture RPC names, fake player, fixture
      tool or `app/activity/` path. Both Vite modes are covered in `scripted-bundle.test.ts`.
- [x] M17 assigned to M11. The live provider conversation is a release blocker and was
      not run. Only the secure credential form can supply a real key.
- [x] Linux and macOS run the mandatory sandbox project in CI. L09 AC 26 and 45
      exercise real confinement in `sandbox.posix.test.ts`. A separate Linux guest
      ran the real sandbox and the child environment probe documented in the final review.
- [x] L27 AC 10 tests snapshot writes. L06 AC 32 tests four streams on the fake clock.
      The [four-stream diagnostic](../testing/verify-log.md#l06-ac-32-cpu-diagnostic)
      measured median CPU of 13.213% on macOS and 14.619% in a Linux VM.
      One of the six trials exceeded the 15% target at 15.751%.
      M11 owns the reference measurements and the complete B14 workload.
- [x] Reconciled the §11 questions, the remaining verification items, the runtime
      architecture and the decisions through R242.
- [x] Three rounds complete. See [the final review](adversarial-m3-round3.md) and
      [the four correction reports](m3-fix-reports/). The last blocker has composed
      and sandbox regression tests. No additional M3 review is outstanding.

### 5.3 Deferred explicitly (with owner milestone)

The budget hold S14 and L06 AC 64 and 70 have composed coverage. They no longer
require M4 work. A named test for a local variant does not close a later platform variant.

- **M4** owns provider-native search and the associated run facts. Retain L08's separately
  reviewed fetch path. Only Linux has the explicit loopback exception. Frame CSP, history
  import and storage recount and agent import are in M4.
- **M10** owns the SSH workspace half of L08 AC 13, the listening server variant of
  L01 AC 7 and the SSH, relay and device controls of the canary invariant.
- **M11** owns same-machine recovery (L03 AC 39 and the native Keychain anchor), Windows
  Job Objects and orphan cleanup (R124), reference CPU in L06 AC 32 and B14, moving reader
  work (L02 AC 2), backups and catalogue parsing off the Core thread, installed protocol
  registration and the M17 real-provider smoke. The B14 workload requires M4 ingestion
  and M8 reports. L29 documents the AppArmor restriction on Ubuntu.

- **L05:** CLI and ACP adapters, detection, sign-in, `runtimes.*`, the enforcement columns other
  than native (M6). ACs 1, 2, 4–44 except 3.
- **L06:**
  - git checkpoints and rewind with HEAD and branches (L20, M6): AC 21/22 git variants;
  - native → CLI handoff (M6): AC 25, AC 53 handoff half;
  - mirror and host sessions (M10): AC 45, 60, 62;
  - external runtimes: AC 52;
  - external-instruction conversations and bridges (M5/M7): AC 54, 59;
  - `importHistory` (M4): AC 61;
  - routines (M7): AC 63;
  - device steer (M10): AC 66;
  - slot lending to workers (L19, M7): AC 72.
- **L07:** compaction layers, `context.usage`/`compactions`/`summary`/`inspect`/`compact`, and
  memory, skills and knowledge sections (M4). ACs 8, 10–24, 27–30, 32–37, 39, 40.
- **L08:**
  - MCP tools (M5): AC 18, 43 (stdio MCP half);
  - git tools and the program-key list (M6): AC 23, 29, 41, 42;
  - artifacts registration (M4): AC 27;
  - browser tools (M9): AC 30, 45;
  - host tools (M10): AC 31–33, 36–40;
  - `remember` and `create_skill` (M4): AC 34, 35;
  - `read_attachment` (M4).
- **L09:**
  - device answers and `remote_call` (M10): AC 18, 19;
  - external-instruction runs (M5/M7): AC 25, 56, 57, 76, 77;
  - CLI enforcement (M6): AC 34, 51, 52;
  - tasks (M7): AC 38, 66, 73;
  - automations (M7): AC 39, 60;
  - hosts (M10): AC 41, 48, 55, 64, 75, 81;
  - delegation (M7): AC 24, 49;
  - memory and skills (M4): AC 21, 50, 63;
  - browser and computer (M9): AC 54, 80;
  - imported-conversation fork (M4): AC 58;
  - bridges (M5/M7): AC 61, 62;
  - knowledge (M4): AC 74;
  - integration grants (M5): AC 7.
- **L03:**
  - `runtime_full_access_acks` covered rows (M6);
  - host vault (M10): AC 31, 40, 41;
  - frame CSP (M4);
  - push (M10);
  - `mcp-oauth` (M5).
- **L22:** process sampler, ports, sync, usage chips, hosts, notifications count (M8, M10).
- **L25:** notifications, badge and the full event-driven inbox (M7).
- **L21:** reports, `costOf`, `agentStats` and alert rules (M8).
- **L14:** uploads and attachments (M4).

### 5.4 `m3-verify` markers

See [the verification log](../testing/verify-log.md#m3) for observations and limits
by item. Live provider and signing results require external accounts.

1. AI SDK `ai` 7.1.4 `streamText`:
   - tools declared without `execute` end the step with tool calls;
   - the abort-signal semantics mid-stream;
   - the stream-part names mapped to `RuntimeEvent`;
   - usage fields per provider (cache read and write, reasoning).
2. The AI SDK image-URL download hook: the option name and whether a refusing function stops
   every fetch (owed from M2 D).
3. Anthropic `cacheControl` with TTL `1h` through `providerOptions` (L07 AC 25); implicit caching
   on OpenAI and Google (no breakpoints sent).
4. Provider-native web search: which brands of the catalogue expose it in AI SDK 7, and the
   per-request fee source.
5. `@anthropic-ai/sandbox-runtime`: version, license, Linux and macOS support, profile API,
   network-proxy hookup, behaviour on Ubuntu 24.04 with AppArmor userns restriction.
6. Path-check step 4 on macOS: Node has no `F_GETPATH`. The fallback must be decided: `fstat`
   dev/ino plus parent re-check, or a small native addon. On Windows, `GetFinalPathNameByHandleW`
   availability from Node.
7. Process start time per OS for `proc_start_time` (`/proc/<pid>/stat` field 22 on Linux; macOS
   `proc_pidinfo` or `ps -o lstart`; Windows creation time), and Windows Job Objects from Node
   without a native addon.
8. `@vscode/ripgrep` binary in a packaged Electron app (asar unpack, signing on macOS).
9. `gpt-tokenizer` o200k counts versus reported input tokens for Anthropic, Google and Mistral.
   Calibration bounds the error; record the observed ratios.
10. macOS Keychain anchor through L29's `koda-keychain` addon: whether it exists before M11.
    Otherwise the anchor uses `kernel_meta` on every platform at M3, and macOS tamper evidence is
    weaker until the addon ships (stated residual, L03 T15).
11. Manual item M17 still requires a real account. Check streaming, one tool call, usage
    recording and cancellation of the HTTP stream on stop for each supported provider.

### 5.5 Owed items picked up at M3

| From    | Item                                                                                                                                                                                               | Package                 |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| m1 P1   | compose split (`compose.ts`, `interceptor.ts`)                                                                                                                                                     | coordinator, step 0     |
| m1 P1   | db writer before-commit hook so the idempotency row is in the command's transaction (needed by `sessions.send`)                                                                                    | coordinator             |
| m1 P2   | `secret.request_tainted` thrown                                                                                                                                                                    | U                       |
| m1 P2   | canary through the interceptor                                                                                                                                                                     | coordinator (I2 gate)   |
| m1 P6   | snooze cap at approval expiry                                                                                                                                                                      | A                       |
| m1 P3   | L02 AC 2 read workers: needed for `messages.search` and L10 stats at scale. Recommend M3 builds the worker pool for queries tagged heavy (Q15).                                                    | coordinator + S         |
| m1 §12  | `spec:coverage` script; macOS CI leg                                                                                                                                                               | coordinator             |
| m2 D    | AI SDK image-URL download outside the funnel                                                                                                                                                       | N (Q16)                 |
| m2 D    | `net.egress_refused` / `net.ssrf_blocked`: use L03's `net.ssrf_blocked` for the guard; providers keep `provider.invalid_url`                                                                       | coordinator             |
| m2 D    | `transport.ts` passes `KODA_TEST_PROVIDER_BASE` to the spawned Core                                                                                                                                | coordinator             |
| m2 B    | stream error over dev-attach WS arrives as `INTERNAL_SERVER_ERROR` instead of the Koda code. This must be fixed before `sessions.events` and `status.watch` ship                                   | coordinator (transport) |
| m2 C    | end-to-end L10 AC 21 through the real Core                                                                                                                                                         | N                       |
| m2 F    | tighten `usage.recorded` attribution                                                                                                                                                               | coordinator (§2.1)      |
| L01 §11 | HostBridge `vault.anchor*`, `shortcut.fired`, `tray.action`, `tray.setState`, `os.globalShortcut.*`; `system.v1.listRuns`/`stopRuns`. `os.appMetrics` stays declared with no consumer until L22 M8 | M, A, V                 |
| L02 §11 | the deferred columns of L02 §5.4 for M3; `COVERED_ROWS` in sanitize and restore                                                                                                                    | coordinator, M          |
| R102    | `model_defaults.fallback_allow_crossing`, `provider_credentials.rotate_on_limit` become covered rows                                                                                               | M                       |

---

## 6. Risks and open questions

### 6.1 Risks

1. **Scope.**
   - L09 alone has 81 ACs, of which about 45 are in scope here. L06 has 73 (about 50), L08 has 46
     (about 25).
   - Mitigation:
     - the per-package AC lists of §3 are the contract;
     - anything not listed is deferred in §5.3 by name;
     - a package that finds a listed AC needing a later module reports it instead of stubbing.
2. **Sandbox.** The `sandbox-runtime` maturity and the CI kernel settings may block `execute` on
   Linux CI. Mitigation:
   - P's 3-day spike;
   - the spec's own fail-closed path is a valid M3 outcome (execute denied until acknowledged), so
     the milestone does not depend on the spike succeeding;
   - the CI job sets `kernel.apparmor_restrict_unprivileged_userns=0` (L28 §5.6).
3. **Path checks on macOS** (`m3-verify` 6). If the handle re-resolution cannot be done in Node,
   L09 AC 12 `[macos-ci]` needs a native addon (a packaging cost) or a documented weaker check.
   Recommend the `fstat`/`lstat` dev+ino comparison plus parent re-verification, and record the
   residual in L09 §7.
4. **Write throughput and the event loop.** Streaming snapshots, `tool_calls`, `guardrail_decisions`
   and usage rows all go through one writer on the Core thread, against B14 (p99 ≤ 20 ms).
   Mitigation:
   - snapshots batched per 500 ms;
   - the decision row in the tool-call transaction (one write, not two);
   - the W-stream benchmark early in step 4.
5. **Row MAC across platforms.** The macOS anchor depends on an addon that may not exist (`m3-verify`
   10). Everything else in M is pure Core. Risk of locking users out: a bug in verification resets
   rows and caps modes at `ask`. Mitigation:
   - the reset actions are narrowing by construction;
   - the M2-database fixture test in merge step 1.
6. **AI SDK stream semantics** (`m3-verify` 1). N's mapping is the single point where the SDK shape
   matters. Mitigation:
   - the fake model is an AI SDK `MockLanguageModelV4`, so the mapping is tested on the real stream
     machinery;
   - the real-provider smoke run before the M11 release gate (manual item M17).
7. **Renderer migration size.** `chat-store.ts` is the largest store. Mitigation: R-a lands the
   mock leg first, so R-b migrates against a working stream; the legacy adapter keeps the web
   target working throughout.
8. **Contract churn.** 73 procedures and a large event union are frozen at once. Mitigation:
   packages report contract defects instead of editing, and the coordinator batches fixes into
   `0.4.x` patch commits during wave 1.

### 6.2 Open questions (each with a recommendation)

**Q1. Freeze the runtime interface at M3, though L05 §11 says M6?**

L05 §11 lists `RuntimeKind`, `RuntimeCapabilities`, `EnforcementRow`, `SessionView.notEnforced` and
`InterruptReason 'hold'` as M6 contracts. L06 §11 lists `SessionView.notEnforced` at M3.

_Recommend_ freezing all of them at M3 in `entities/runtime.ts`:

- the native runtime fills them (`notEnforced = []`);
- `guardrails.enforcement` already needs the matrix;
- M6 then adds adapters without a contract bump.

Update L05 §11 in the same commit.

**Q2. `tool_definitions.mac`, `guardrail_narrowings`, `unsandboxed_targets` and the `guardrail_state`
epoch columns: M3 or M7?**

L08 §11 and L09 §11 say M7. L00 §7, L03 §11, L02 §5.4 and R98 (c) say M3.

_Recommend_ M3. The covered-row registry must cover `tool_definitions` from the first day tool
overrides exist (core5#2), and the integrity model is all-or-nothing. Fix the two §11 lists.

**Q3. Where does the R98 (c) legacy sealing step run, given that migrations are SQL-only?**

_Recommend_ a boot step in M's `row-mac/seal-legacy.ts`:

- it runs once when `kernel_meta.guardrail.legacySealDone` is absent and the database was created
  before `20261221000500_row_mac`;
- it applies the registry reset actions;
- it marks covered rows `unsigned`;
- it writes the anchor per L03 §5.14 "Sealing step";
- it sets the marker in the same transaction.

Do not add `up(tx)` to `Migration`: a code migration cannot reach the vault or the anchor. No
release precedes M11, so only dev databases take this path.

**Q4. What does `autoCompact = auto` do at M3, with no compaction?**

_Recommend_:

- `auto` behaves as `off`;
- an overflowing call fails with `context.window_exceeded`;
- the run fails with a notice offering Clear (`sessions.clear`);
- the threshold is computed and stored, so M4 only adds the action.

Alternative: ship layer 4 (truncation) at M3. Rejected: it changes the transcript-to-model mapping
that M4 must then keep compatible, for little gain at M3 window sizes.

**Q5. The needs-you projection is L25 M7, but L22's M3 bar shows "needs you".**

_Recommend_ pulling the `needs_you` table and the `run:` and `apr:` producers into M3 (package A).
`push:` and `home:` keys, notifications and the badge stay M7. The alternative, counting from
`approvals` and `runs` directly in L, would duplicate L25 §2.4's rules. Update the L25 header and
the inbox migration header note.

**Q6. Which sandbox outcome is acceptable for M3 if the spike fails?**

_Recommend_ accepting the spec's fail-closed state as the floor:

- `execute` is denied with `sandbox_unavailable` on macOS and Linux;
- the user can turn on `allowUnsandboxed` with the acknowledgement, after which every `execute`
  asks unless an allow rule exists, and every card shows "no sandbox";
- Windows ships unsandboxed by default, per L09 §5.10.

M3 must not ship a sandbox that "mostly works".

**Q7. Does M3 implement the `remote-with-approval` path in `api/access.ts`?**

No device or host principal can exist before L24 and L24b (M10).

_Recommend_ keeping the `rpc.forbidden` (`approval`) refusal, declaring the `remote_call` approval
kind in the schema without a producer, and noting it in L01 §5.9. The device-answer ACs (L09 AC 18, 19) are M10.

**Q8. Attachments before L14 (M4).**

`sessions.send` takes `uploadIds ≤ 10`, but `uploads.*` and `message_attachments` are M4.

_Recommend_:

- keep the contract field;
- the Core answers any non-empty `uploadIds` with `upload.not_found` (catalogue it now if absent);
- the composer's attach entry shows "Coming soon" on the desktop;
- the mock Core keeps fixture attachments for the web target.

No `message_attachments` table at M3: it comes with L14, whose FK to `messages` then exists.

**Q9. `web_search` backend at M3.**

L08 orders the backends as provider-native, then integration (L16, M5), then not exposed.

_Recommend_:

- provider-native only, for brands where AI SDK 7 exposes a search tool (`m3-verify` 4), with the
  per-request fee recorded as a ledger row of purpose `tool`;
- otherwise the tool is absent from the definitions, never failing at call time.

**Q10. Checkpoints at M3.**

_Recommend_ preimage checkpoints only (`kind = 'preimage'`), taken by file tools for every write
inside write roots, whether or not the folder is a git repository. `git` checkpoints arrive with L20
worktrees at M6; agent output folders are not worktrees. L06 AC 21 and 22 are tested in their
preimage form at M3 and in their git form at M6.

**Q11. Module placement for L07.**

L07 names `src/core/engine/prompts/`, but S owns `core/engine`.

_Recommend_ a separate module `core/context` with `core/context/prompts/`, for disjoint ownership,
and updating L07's path in the same change. Same for the runner: `core/engine/runner/` (owned by N)
is a subdirectory with its own `index.ts`, imported only through compose.

**Q12. Where does `net.guardedFetch` live?**

L03 names it `net.guardedFetch` with no module.

_Recommend_ `core/provider-net/guarded/`, reusing `ip.ts` and the transport. provider-net is the
Core's single egress module, and the guard needs the same proxy (`HTTPS_PROXY` CONNECT) handling.
Export it as a separate port (`GuardedFetch`) so tools never see the provider funnel.

**Q13. Fake-model scripts over RPC.**

`FakeTurnSchema.when.system` is `z.instanceof(RegExp)`, which `test.fakeModel.load` cannot carry.

_Recommend_ adding `systemIncludes: string`, keeping `system` for in-process tests only, and
rejecting `system` in the RPC loader's schema.

**Q14. Title generation at M3.**

L06 §5.8 titles a conversation with a one-shot call.

_Recommend_ M3, through `provider-net.oneShot` within R97 reach, with purpose `title`, and skipped
while the kill switch is engaged. L28 S1 expects the title row in the ledger.

**Q15. Read workers (L02 AC 2, owed from M1).**

`messages.search` over 100k messages (L25 AC 5, p95 ≤ 50 ms) and the B14 event-loop budget under
streaming both argue for them.

_Recommend_ that the coordinator builds the read-worker pool in step 0, with `messages.search`,
`messages.list` beyond the first page and `guardrails.audit` routed to it. If time does not allow,
report the CPU diagnostic separately and keep B14 open until both ingestion and reports
are available for the complete workload (M11).

**Q16. The AI SDK fetches image URLs outside the funnel** (owed from M2).

_Recommend_ that N passes a download function that refuses every URL (`m3-verify` 2), so model
messages never carry remote URLs at M3 (attachments are M4 and arrive as blob bytes). Add a unit
test that a message part with an `https:` image URL produces no network access under the egress
guard.

**Q17. `usage.costOf` at M3?**

The budget approval card shows "spent so far". That comes from `Budgets` state, not `costOf`.

_Recommend_ keeping `costOf` at M8 with reports.

**Q18. `approvals` topic.**

L09 publishes approvals under `guardrails` unless L00 §4.6 lists `approvals`.

_Recommend_ the coordinator checks L00 §4.6. If `approvals` is absent, publish under `guardrails`
and have the renderer's approvals list subscribe there. Do not add a collection without L00.
