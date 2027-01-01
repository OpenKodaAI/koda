# Adversarial review of the M3 code: engine

Fable 5.2 (low), read-only. Verbatim report.

Adversarial audit: Koda M3, slice engine. Read-only, nothing built or run. The tree was read as found on `claude/wizardly-archimedes-6qmdw3`, including uncommitted edits by the closing agent to `src/core/api/compose/{safety-adapters,runner,m3,guardrails-safety}.ts`. All paths are under `/home/user/koda`.

## Findings

**1. [BLOCKER] Continue-without always fails, and Retry-that-asks queues the run instead of waiting**

- Where: `src/core/api/compose/safety-adapters.ts:116-121` (`approvalRunsOf.retried` / `continuedWithout`); `src/core/engine/runs/table.ts` rows 13, 14; `src/core/engine/runner/call-approvals.ts:174-180`. Spec: L06 §4.1 rows 13/14, AC 33, AC 68.
- What:
  - `continuedWithout` applies `continue_without` with no `approvalKind`. Row 14's guard is `CONTINUABLE.has(e.approvalKind ?? '')`, so no row matches and the command throws `run.invalid_transition`. `approvals.continueWithout` therefore cannot succeed in the composed Core.
  - `retried(runId, _outcome, tx)` ignores `outcome.kind === 'waiting_approval'` and never sets `requestOpen`. Row 13 then resolves to `queued` although a new pending approval was raised. The run is dispatched and the model is called while the card is still pending.
  - When the user then answers Allow, `answered` hits a `running` or terminal run, which has no row, so the answer transaction throws and rolls back.
  - `calls.settle` has already added an in-memory grant inside that transaction (`grants.set`, not in `afterCommit`). The next dispatch of the run executes the tool through `takeGrants` with no committed answer.
  - AC 33 is only tested in `src/core/guardrails/approvals/approvals.test.ts:317-325` against a fake `runs` port. No composed test covers the positive path.
- Fix: pass `{ approvalKind: approval.kind }` on both events and `requestOpen: outcome.kind === 'waiting_approval'` on retry (the port needs the kind for `continuedWithout`). Move the `grants.set` into `tx.afterCommit`. Add a composed-Core test of AC 33 in `src/core/api/compose/`.

**2. [BLOCKER] A run returned to `running` by an answer has no driver when the driver already left**

- Where: `src/core/engine/runner/driver.ts:110-158` (`park`, `askEgress`, `awaitAnswers`); `src/core/engine/recovery/rehydrate.ts` (`wake` only covers parked tool calls); `src/core/engine/scheduler/scheduler.ts:113` (the only `driver.start`). Spec: L06 rows 9, 18, 20, §6.1 step 6.
- What:
  - `limit`, `budget` and `egress` approvals have `stepId: null`, so nothing is parked for them at boot.
  - Same boot: a run waits on a limit approval, the user pauses it (row 18). `watch.settled` returns `paused` and the driver exits. Resume (row 20) returns it to `waiting_approval`, the answer moves it to `running` (row 9), and nothing drives it.
  - After a restart: a native run still `waiting_approval` on one of these kinds is answered and ends up in the same state.
  - The run stays `running` until the next boot, holds a slot and blocks its session queue.
- Fix: in the `answered`/`steer`/`input_expired` path, when the target is `running` and `driver.driving()` does not include the run, call the driver wrapper's `start` after commit. Add tests for pause→resume→answer on a `limit` approval and for restart→answer on `budget` and `egress`.

**3. [MAJOR] `sessions.events` can drop events committed while the last replay page is being yielded**

- Where: `src/core/engine/streams/events-stream.ts:116-131`. Spec: L06 §5.2 steps 2/4, AC 13.
- What: `head = ctx.log.lastSeq()` is read after the page's `yield`s. Events appended during those yields are in the hub buffer, but `at.seq` jumps to `head` and the live loop discards every buffered item with `seq <= at.seq`. A client reloading mid-run can miss, for example, `approval.requested` or `message.block_closed`, and `live.snapshot.asOf` claims the higher seq. It needs a macrotask between yields, so it is more likely under transport backpressure than on the local port. The AC 13 test (`events-stream.test.ts:107`) drains replay synchronously and never appends during it.
- Fix: read `lastSeq` before reading the page and advance to `max(lastEventSeq, headBeforeRead)`; extend the AC 13 test to append between yields.

**4. [MAJOR] `waiting_input` is never entered or left**

- Where: no producer of `input_requested` or `input_expired` anywhere in `src/core` (grep); table rows 8 and 12b exist only in `src/core/engine/runs/table.ts`. Spec: L06 rows 8, 12b, §5.4.
- What: `ask_user`, `request_decision`, secure forms and similar block inside `tools.runStep` while the run stays `running`. The run keeps its concurrency slot while waiting for a person. Needs-you reason `input` (`src/core/inbox/needs-you/reason.ts:33`) is never produced, and a restart treats the run as crashed (row 33) instead of a surviving native wait.
- Fix: have the agent-inputs `open` apply `input_requested`, and answer/expiry apply `answered` / `input_expired`, through an adapter like `approvalRunsOf`; bracket with `limits.leaveRunning`/`enterRunning`. Test with the row.

**5. [MAJOR] Held runs with no exit: budget, usage-limit, and unwired hold conditions**

- Where: `src/core/engine/scheduler/scheduler.ts:23-32,80` (`RECHECKED`); `src/core/engine/runner/driver.ts:279`; `src/core/api/compose/engine-runs.ts` (no `holds` passed). Spec: L06 §4.2, rows 27, 29, 31, §6.3.
- What:
  - `budget_clear` has no caller, and `runs.resume` from `held(budget)` is `run.invalid_transition`. A run held on the agent-day budget never returns, and the session queue behind it is blocked until the user stops it.
  - Row 27 always writes `holdUntil: null`, including for `provider.rate_limited`, and nothing re-queues at `hold_until`. Every rate limit becomes a manual needs-you hold.
  - `ctx.holds` is never wired, so `credentials`, `offline`, `storage` and `runtime-unavailable` holds are never set at dispatch or mid-run. A locked vault or unreachable provider fails the run instead.
- Fix: emit `budget_clear` from budgets on rollover / `budget.changed`; carry the provider's reset time into `holdUntil` and add a scheduler timer or re-check for `usage-limit`; wire a `HoldProbe` and map `provider.unreachable` / `vault.locked` to row 31. If any of this is deferred, say so in L06 and RECONCILIATION.

**6. [MAJOR] A steer during a `budget` or `limit` approval counts as approval**

- Where: `src/core/engine/runner/driver.ts:110-128, 160-169, 221-228`. Spec: L06 row 16 ("superseded = deny"), L09 §5.13.
- What: row 16 moves the run to `running`, so `park()` returns `true`. For `budget`, the gate returns `true` and the over-budget model call is made with no `extend`. For `limit`, `limits.continued()` is called. Any principal that may steer, including a `device:*` on an `auto-edit` head, gets one over-budget call per steer.
- Fix: after `settled`, read how the approval was resolved (answered `continue`/`extend` versus superseded). On superseded, return the gate `false` and re-evaluate the limit or budget at the next step rather than calling `continued`.

**7. [MAJOR] A tool executes while its run is `paused` or `held`**

- Where: `src/core/tools/pipeline/pipeline.ts:81-88, 135-139` (`start` checks only kill switch and abort signal); table rows 23 and 10. Spec: L06 rows 10, 18, 23.
- What: pause a run in `waiting_approval`; the pipeline waiter stays alive. Answering Allow moves the run to `paused (resume_to = queued)` and the waiter immediately runs the tool, which may be `send` or `execute`. The same happens for row 10: the run is `held(agent-busy)` with no slot and the tool runs.
- Fix: before `start`, re-read the run state. If it is not `running`, leave the call `awaiting_approval` with the answered approval and return, so the next dispatch runs it once through the existing rehydration path.

**8. [MAJOR] A provider `error`, `length` or `content-filter` finish completes the run**

- Where: `src/core/runtimes/native/runtime.ts:40-48`; `src/core/engine/runner/model-step.ts:143`; `src/core/provider-net/stream-step.ts` (records the ledger row `status: 'ok'`). Spec: L06 row 26, L05 §5.2.
- What: only `interrupted` is inspected. `finishReason: 'error'` yields `turn.completed { stopReason: 'error' }`, and the driver then applies `final`, so the run is `completed`. `length` is mapped to `max-steps` and also ends as a silent `completed` with a truncated answer or a cut tool call.
- Fix: in `modelStep`, map `stopReason` `error` to a thrown `provider.bad_response`, and `refusal` and output truncation to a failure or a notice. Record the ledger row as `error` for an error finish. Map `length` to its own stop reason.

**9. [MAJOR] Rewind restores files before the transaction that can still refuse it**

- Where: `src/core/engine/sessions/rewind.ts:117-148`. Spec: L06 §5.6, §5.13.
- What: `requireIdle` is checked, then `conflictsOf` and each `files.restore` are awaited, then `commit` re-checks. A `sessions.send` in that window starts a run that writes the same files. The commit then throws `conversation.busy` with the tree already rolled back and the transcript not rewound.
- Fix: take a per-conversation maintenance lock that `send`/`enqueueRun` refuse against (for example `copy_state`-style `rewinding`, set in a first transaction and cleared in the commit or on failure).

**10. [MAJOR] `run_again` cannot be aborted and is not tied to its run**

- Where: `src/core/engine/runner/call-approvals.ts:201`. Spec: L06 §5.5 aborted calls, row 19, L01 §5.5.
- What: `runAgain(call, new AbortController().signal)`. A stop, kill-switch engagement or quit drain during the re-execution of a remote-effect call cannot cut it, and the drain does not wait for it. `driver.quit()` only waits on driven runs.
- Fix: run it under a controller registered per run, aborted by `driver.abort(runId, …)`/`abortAll`, and awaited in `quit()`.

**11. [MINOR] Row 16a cancels agent inputs it must leave alone**

- Where: `src/core/engine/runner/driver.ts:100-105`. Spec: L06 row 16a.
- What: `supersede` returns early when an `outcome_unknown` approval is pending, but `cancelInputs(runId, tx)` runs unconditionally.
- Fix: skip `cancelInputs` when `supersede(...).steerWaits`.

**12. [MINOR] A throw outside the driver's try, or inside `fail`, leaves the run `running` undriven**

- Where: `src/core/engine/runner/driver.ts:286-298, 268-284`. Spec: L06 §6.3.
- What: `facts`, `limits.begin` and `watch.steers` run before the `try`. `transitions.apply` inside `fail` can throw (for example `SQLITE_FULL`). `rehydrate.drive` only logs "run driver stopped". `held(storage)` and `db.write_failed` are not implemented.
- Fix: move the setup inside the `try`; in `fail`, catch write errors and map them to `held(storage)` or `failed(db.write_failed)`.

**13. [MINOR] Aborted and failed model calls are not linked from the step**

- Where: `src/core/provider-net/stream-step.ts` (catch/finally `recordOnce` discards the id); `src/core/engine/runner/model-step.ts:207`. Spec: L06 §2.3 `steps.usage_event_id`, L21 AC 8.
- What: the ledger row is written exactly once, but `steps.usage_event_id` stays null and no `usage.recorded` session event is appended for aborted or failed calls.
- Fix: attach `usageEventId` to the mapped error, or yield a final `usage.recorded` part before rethrowing.

**14. [MINOR] `runs.promote` never steers, and the queue cap counts only `queued`**

- Where: `src/core/engine/runs/commands.ts:105-131`; `src/core/engine/queue/enqueue.ts:64`. Spec: L06 §5.3 rules 2 and 7, row 16b, AC 66.
- What: promote only reorders (`void principal`; the comment defers it to "M3b") and the spec is unchanged. Individually paused queued runs do not count toward 20, so pause-then-send grows the queue without bound.
- Fix: implement rule 7 or record the deferral in L06; count `queued`, `paused (resume_to = queued)` and `held` behind the head.

**15. [MINOR] A cleanly-quit run can be stranded `interrupted` with no inbox item**

- Where: `src/core/engine/recovery/boot.ts:161-170`. Spec: L06 §6.1 step 7, R126.
- What: candidates are matched on `boot_id = bootId - 1`. If a boot dies before `recover` runs, the run announced with `autoResume: true` is never a candidate again and is never re-announced.
- Fix: select `status = 'interrupted' and recovery_count = 0 and boot_id < current` whose last `run.interrupted` says `autoResume: true`.

**16. [MINOR] Session-switch crossing reads a single page**

- Where: `src/core/engine/streams/events-stream.ts:208-221`. Spec: L06 §5.2 step 6.
- What: more than 500 undelivered events in either session leaves a seq gap.
- Fix: loop the pages as the initial replay does.

**17. [MINOR] A rehydrated UI tool call has no open message and throws a bare `Error`**

- Where: `src/core/api/compose/runner-tools.ts:171`; `src/core/engine/recovery/rehydrate.ts` (`settleCalls` runs before `driver.start`). Spec: AGENTS rule 8.
- What: `throw new Error('no open message')`. The tool step is also written with `message_id` null.
- Fix: open the run's agent message before settling parked calls; throw a `KodaError`.

**18. [MINOR] Retry on an earlier message is rewind then send, not atomic**

- Where: `src/core/engine/runs/retry.ts:75-83, 13`. Spec: L06 §5.7.
- What: if `send` refuses (kill switch, `queue.full`, size check), the conversation stays rewound with no run. `RETRYABLE` includes `steered`, so a still-running run can be retried in parallel.
- Fix: pre-check the send guards, or do both in one transaction; refuse while the message's run is non-terminal.

**19. [MINOR] The scheduler keeps dispatching during drain**

- Where: `src/core/engine/recovery/rehydrate.ts` (`start` while `draining`); `src/core/api/compose.ts:403-408`. Spec: L01 §5.5.
- What: queued heads go `running` then `interrupted` (row 32), emitting `run.started`/`run.interrupted` pairs for runs that never ran.
- Fix: stop the scheduler at the start of `drainWork`.

**20. [MINOR] Tests that assert less than their AC**

- Where: `src/core/engine/streams/events-stream.test.ts:107, 138`; `src/core/guardrails/approvals/approvals.test.ts:317-325`.
- What: AC 13 has no append concurrent with replay. AC 14 compares cursors, not the transcript. AC 33 and AC 68 run against a fake runs port. No test was found for rows 8/12b, row 29, or `hold_until` expiry beyond the table sample.
- Fix: add composed tests for those rows.

## Counts

- Blocker: 2
- Major: 8
- Minor: 10

## Could not verify by reading

1. Whether a release build really drops the scripted player, the fixture tools and the `test.*` handlers. The `__KODA_TEST_HOOKS__` gating reads consistent, but only the bundle test (`test/vite/scripted-bundle.test.ts`, `scripts/release-bundle.ts`) proves it.
2. Runtime timing: whether the transport lets a commit interleave between replay yields (finding 3), and whether an answer can land between `approvals.raise` and `wait()` registration. The latter would leave a stale Retry grant that re-executes the call at the next dispatch.
3. L08 pipeline and AI SDK behaviour on abort: the `unknown` versus `cancelled` classification, the durable `tool.started` write, the order of `outcome_unknown` approvals after a kill-switch cancel pass, and whether the SDK emits an `abort` part or throws (which decides ledger status `aborted` versus `error`).
