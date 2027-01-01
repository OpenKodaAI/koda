# adv-m3 Core numbers and context fixes: fixer report (verbatim)

## Report: Core-side adv-m3 fixes (context, numbers and renderer), plus the requests from the other fixers

**Branch:** `worktree-agent-a229288897679704d`. It has 22 commits on `8a6861d`. Everything is committed and the tree is clean. Nothing was pushed or merged, and no history was rewritten.

**Commit trailer:** every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and the Claude-Session line. I used that wording because the session's system attribution instruction says to, as the other fixers did. Your brief asked for "Claude Fable 5.2"; switching would mean rewording all 22 commits, which you told me not to do.

### The extra model call: root cause

- **It was a race in the test, not a double drive.** Every test in `guardrails-pipeline.test.ts` shares one scripted connection, and a script's first turn (no `when`) matches any call. `decideCall` returned as soon as the decision row existed. A run whose call was allowed or denied (the "plain" write just before step 18, and the step 4 and step 5 denials) then made one more model call on its own. On a loaded machine that late call came after the next test had loaded its script, so it took that script's first turn, and the next run found "no scripted turn left".
- **Evidence:** I added temporary logging to the scripted player and looped the file under CPU load. The failure itself did not reproduce in 6 runs. The log shows the allowed run's follow-up call (`take at=1 … notes.md`) landing right before the next test's first call, which is the race window.
- **Fix:** `decideCall` now waits until the run is `waiting_approval`, `completed`, `failed` or `cancelled` before returning.
- **Production cannot hit it.** The shared per-connection script exists only in the test build. In production each run's calls go to its own provider request.
- **The single-driver guarantee holds.** `driver.start` checks and fills `runs` synchronously, so a second start returns the existing promise. Engine #2's start after commit is a no-op for a run being driven. The rehydration wrapper skips `adopt` when `driving()` includes the run.
- **Regression test:** `driver.test.ts` "one driver per run…". It runs two `start`s, a waiting→`running` answer and a third `start` during a held tool step, and asserts exactly 2 model calls, 2 model step rows and at most one step in flight.

### Findings and items

| Item                                       | Status                                                                                                                                                                                 | Proving test                                                                                                                                                                                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Intermittent extra model call              | test race fixed; single-driver regression added                                                                                                                                        | `driver.test.ts` "one driver per run…"; `guardrails-pipeline.test.ts` now waits for the run to settle                                                                                                                                       |
| B2 ledger rule for failed/aborted calls    | fixed (`provider-net/failure-usage.ts`, used by stream-step and one-shot; known-zero rows cost 0, never "unpriced")                                                                    | `stream-step.test.ts` (4 new cases + `failureUsage`), `one-shot.test.ts` (aborted → `usage: null`), `recorder.test.ts` (429 row: 0 tokens, not estimated, cost 0 priced or not), `cost.test.ts`, contract `m3-usage.contract.ts` (real leg) |
| B1 Core half                               | fixed: `AgentSummary.contextUsage` nullable; summary reads `agents.live`'s own evaluation (mood, workingCount, share or null)                                                          | `compose/live.test.ts` "adv-m3 renderer #1…"                                                                                                                                                                                                |
| #31 Core half                              | fixed: `status.terminals`, `hostsOnline`, `hostsTotal` nullable, null on the Core and the mock                                                                                         | `compose/live.test.ts` "#31"; `status/service.test.ts`; contract `m3-status`                                                                                                                                                                |
| M4 estimate of a growing message           | fixed: agent text counted by content (section cache)                                                                                                                                   | `assembler.test.ts` "L07 AC 6 (adv-m3 renderer #4)" (fails without the fix)                                                                                                                                                                 |
| M5 history per model step                  | fixed: each model step closes its text into its own blocks and records `steps.blocks_end` (new migration); history sends one assistant/tool pair per step                              | `history-steps.test.ts` (order, and the step-1 pair byte-identical on steps 2 and 3; fails without the fix)                                                                                                                                 |
| M6 results after a restart                 | fixed: new table `context_sent_results` (context migration). Calls from before it send preview + fixed marker, enveloped with an id derived from the step. Recovery's calls record too | `history-steps.test.ts` (both cases)                                                                                                                                                                                                        |
| M10 "today" at local midnight              | fixed: day timer while a stream is open (`nextLocalDayAt`, DST-aware), plus a `usage` feed row                                                                                         | `status/service.test.ts` "#10"; `usage/today.test.ts` (DST)                                                                                                                                                                                 |
| M12                                        | fixed: `agents.live` strips activity params for remote principals; both streams capped at 16 in all, 8 per principal, 4 always left for this computer                                  | `agents/live/live.test.ts` (2 new); `status/service.test.ts` (2 new)                                                                                                                                                                        |
| M14 throwing inbox/needs-you handler       | fixed: batch stops without advancing; retried at the next wake-up or after 1 s, at most 3 times, then passed over with a needs-you rebuild; rebuild at boot                            | `needs-you.test.ts` (3 new; all fail without the fix)                                                                                                                                                                                       |
| M15 Core-side tests                        | added: today null-money and day boundary, principal view of `agents.live`, multi-step estimate, error-row cost, contract ledger cases (see limits below)                               | `usage/today.test.ts`, `live.test.ts`, `assembler.test.ts`, `recorder.test.ts`, `m3-usage.contract.ts`                                                                                                                                      |
| #9 Core half                               | already in the contract (`today.unpricedRequests`, `estimatedRequests`); now tested                                                                                                    | `usage/today.test.ts`                                                                                                                                                                                                                       |
| #16 ledger exception on success            | fixed: reply kept; one retry without usage, else no row id                                                                                                                             | `stream-step.test.ts` "#16"                                                                                                                                                                                                                 |
| #17                                        | already fixed by engine #13; cancelled path now tested                                                                                                                                 | `driver.test.ts` "#17"                                                                                                                                                                                                                      |
| #18 title attribution                      | fixed: adds `agentId`, `rootRunId`                                                                                                                                                     | `compose/runner-title.test.ts`                                                                                                                                                                                                              |
| #28 docs                                   | fixed: L01 says status coalesces at 250 ms; `compose/context.ts` header corrected                                                                                                      | —                                                                                                                                                                                                                                           |
| #29 determinism                            | fixed: envelope ids, platform and host name injected from compose; `auto` zone from `Clock.zone()`                                                                                     | `assembler.test.ts` "#29"                                                                                                                                                                                                                   |
| #30 reply-to quote                         | fixed: quote wrapped when the session is tainted; `<turn_context` / `</turn_context` neutralised inside the block                                                                      | `assembler.test.ts` "#30"                                                                                                                                                                                                                   |
| #32 estimator memory                       | fixed: a step's noted text is freed when the step closes                                                                                                                               | `step-estimates.test.ts`; `driver.test.ts`                                                                                                                                                                                                  |
| Identical-call limit (L09 AC 29)           | fixed: pipeline asks `beforeToolCall` before the decision; `repeated_call` returns `guardrail.repeated_call` unexecuted, `loop_detected` fails the run                                 | `compose/loop-limits.test.ts` (calls 4–5 `guardrail.repeated_call`, 6th `limit.reached`, run failed)                                                                                                                                        |
| `afterToolCall` approval verdict           | fixed: consecutive failures raise a `limit` approval before the model goes on; only ended calls count                                                                                  | `driver.test.ts` "L09 §5.12: consecutive failed calls…"                                                                                                                                                                                     |
| Seed `runningMs` and loop counters         | fixed: every drive seeds from the stored run (resume and restart included)                                                                                                             | `engine/runner/seed.test.ts` (2)                                                                                                                                                                                                            |
| `recordUrl` from user messages             | fixed: URLs of the root run's user messages go into `run_urls` before each model step                                                                                                  | `loop-limits.test.ts` "free URLs"                                                                                                                                                                                                           |
| `decideAgain` with prepared facts          | fixed in process; after a restart the strict derivation still applies                                                                                                                  | `call-approvals.test.ts` (new case)                                                                                                                                                                                                         |
| `db.write_failed`                          | catalogued, strings added, used by `failure.ts`                                                                                                                                        | `failure.test.ts` "#12 / L06 §6.3"                                                                                                                                                                                                          |
| Run taint for the renderer                 | `RunView.sessionTaint` added (optional)                                                                                                                                                | `engine/runs/view.test.ts`                                                                                                                                                                                                                  |
| `media.allowOnce`                          | now returns a command result; it fits the contract rules                                                                                                                               | contract `m3-media`; web tests                                                                                                                                                                                                              |
| Projected decision block's real resolution | fixed: answer, else `resolution_reason`, else state; renderer names each reason                                                                                                        | `compose/approval-blocks.test.ts`; `localize-decision.test.ts`; `runner-tools.test.ts`                                                                                                                                                      |
| `inbox.latest` in the mock                 | served: one unread decision per pending approval; mock `notificationsUnread` follows                                                                                                   | contract `m1-shapes` (both legs)                                                                                                                                                                                                            |

**Not done, or only partly:**

- **Priced and unpriced calls are not covered at contract level.** The harness's only connection is local, so every cost there is $0. Those two cases are covered by the Core ledger tests instead.
- **`continued('consecutive_failures')` has no unit test.** The driver's fake approvals have no DB rows, so a grant cannot be observed there.
- **No composed test pushes `agents.live` through the router as a device.** The router refuses an unpaired device principal (`rpc.forbidden`), so that case is tested at the module level only.
- **`#20` window-state test is a guard only.** Its test passes without the fix, because `watch` takes the visibility from its options anyway.

### Decisions (R-row form)

- **R-c1 (#2):** one rule for failed calls in both paths (`failureUsage`):
  - reported usage wins;
  - an `error` before any vendor part (`start` does not count) gets `{}`;
  - anything else gets `null`, so it is estimated, or unknown when nothing can count it.
  - Known zero counts with no fee cost 0 under any price and are never unpriced. (L21 §5.8)
- **R-c2 (#5):** a model step closes its text into its own blocks; `steps.blocks_end` records where. History sends one assistant/tool pair per step. Blocks after the last step (UI decisions) join the last step. Messages from before the migration are sent as one entry. (L07 §2, L06 §2.3)
- **R-c3 (#6):** the exact result text sent is stored in `context_sent_results` (owned by context, cascades with the step). The fallback is the preview, then `RESULT_PREVIEW_ONLY`, enveloped with sha256(stepId)[0..16] when the call was untrusted. (L07 §2)
- **R-c4 (#4):** agent text is estimated by content; `message_token_estimates` is for user messages only. (L07 §2)
- **R-c5 (B1):** the agent views use `agents.live`'s own evaluation (mood, workingCount, share rounded to 3 decimals). `activity` stays null in the views, because its params are filtered per principal on the stream. (L10 §5.6)
- **R-c6 (#31):** `terminals`, `hostsOnline` and `hostsTotal` are null until L20 and L24b serve them. This replaces L22's "0 and 1/1". (L22 §3.1)
- **R-c7 (#12):** `status.watch` and `agents.live` each allow 16 streams in all, 8 per principal, and remote principals together 12. `agents.live` sends remote principals activity keys only. New code `agents.too_many_subscribers`. (L22 §5.7, L10 §3.3)
- **R-c8 (#10):** while a stream is open, a timer at the next local midnight in the workspace zone dirties today and appends a `usage` feed row. (L22 §5.7)
- **R-c9 (#14):** a throwing handler stops its batch without advancing the cursor. It is retried after 1 s or at the next wake-up, at most 3 times, then passed over with a needs-you rebuild. `start` also rebuilds once. (L25 §3.4)
- **R-c10 (#30):** the reply-to quote is wrapped (`message:<id>`) when the session is tainted; the turn delimiters are neutralised inside the block. (L07 §5.1)
- **R-c11 (guardrails requests):**
  - Running time is rebuilt from `run.state_changed` events; a `from: running` close into `interrupted` ends at the run's last earlier event, so downtime is not counted.
  - The failure, identical-call and repeated-result counters are rebuilt from `tool_calls`.
  - The identical-call check runs in the pipeline after prepare and before the decision. A run no drive has begun gets `ok` there; the step limit already refuses such a run.
  - User URLs are noted before each model step from the root run's triggering message and the user messages of runs in its tree.
- **R-c12:** the projected block's `resolvedOptionId` is the answer, else `resolution_reason`, else state. (L09 §5.8.2)
- **R-c13:** `media.allowOnce` returns `{ value: { token }, changeSeq: head }`. (L03 §3)
- **R-c14:** `RunView.sessionTaint` is optional; absent means not reported and must be treated as not clean. (L06 §3)

### Contract additions (0.4.0, unreleased)

- `AgentSummary.contextUsage` is `number | null` (also in the renderer view type in `views/agent.ts`).
- `StatusSnapshot.terminals`, `hostsOnline` and `hostsTotal` are nullable.
- `RunView.sessionTaint?` is new: `clean | exposed | tainted`.
- `media.allowOnce` output is now a command result.
- New error codes: `agents.too_many_subscribers` (retryable) and `db.write_failed` (not retryable).
- Two new migrations:
  - `20261221000800_engine_step_blocks` (`steps.blocks_end`);
  - `20261221000900_context_sent_results`.

### Strings added (en and pt-BR)

- `errors.agents.too_many_subscribers`
- `errors.db.write_failed`
- chat `pending.resolution.{superseded, run_stopped, kill_switch, agent_deleted, core_restart}`

### Edits outside my area (each in its own commit, or named in the message)

- **`src/core/tools/module.ts` and `tools/pipeline/pipeline.ts`** (`f2b2f6d`): the optional `limits` port and the repeated-call refusal.
- **`src/core/api/compose/runner-tools.test.ts`** (`d7e5a77`): the assertion now expects `superseded`.
- **`src/core/api/routes/live.ts`** (one line, the principal) and **`compose/recovery.ts`** (records sent results).
- **`src/core/guardrails/limits/loop.ts`:** seed fields in `RunLimitConfig`.
- **Renderer:**
  - mock Core: seed, agent-create, status simulator, `handlers/live.ts` (`inbox.latest`), `handlers/media.ts`, `implemented.ts`;
  - `services/media.ts`, `services/views/status.ts` and `agent-extras.ts`, `mocks/context.ts`;
  - status bar `status-items.tsx`, `localize-decision.ts` and its test;
  - i18n JSON.
- **Contract suites:** `m1-shapes`, `m3-media`, `m3-status`, and the new `m3-usage`.
- **Docs:** L01, L02, L03, L06, L07, L10, L21, L22, L25.

### Last lines of the checks

- `pnpm check` (run 1, before the last two fixes): 2 failures, both mine: the L02 table index lacked `context_sent_results`, and the `runner-tools` assertion still expected `cancelled`. Both fixed (`ec24f76`, `d7e5a77`).
- `pnpm check`, three consecutive runs on the final tree: each `Test Files 496 passed (496)`, `Tests 3888 passed | 3 skipped (3891)`, exit 0.
- `pnpm format:check`: "All matched files use Prettier code style!", exit 0.
- `pnpm test:contract:real`: `Test Files 27 passed (27)`, `Tests 193 passed | 30 skipped (223)`, exit 0.
- `pnpm e2e -- --trace off`: `149 passed (5.7m)`, exit 0.

Logs are in `/tmp/claude-0/s/161458780641/scratchpad/`: `FN-check2.log`, `FN-check3.log`, `FN-check4.log`, `FN-fmt.log`, `FN-real.log`, `FN-e2e.log`.
