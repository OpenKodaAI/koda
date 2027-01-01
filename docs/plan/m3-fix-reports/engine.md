# adv-m3 engine fixes: fixer report (verbatim)

## Report: adv-m3 engine fixes (20 findings)

**Branch:** `worktree-agent-abb5115b6795207a2`, 16 commits on `cc3c193`, all committed, nothing pushed.

**Checks are not fully confirmed on the final commit.** On `eedbcb4` (the commit before last), `pnpm check` passed (464 files, 3610 tests) and `pnpm format:check` passed. `pnpm test:contract:real` then failed 4 tests in `m3-runs` and `m3-recovery`. That was my bug: the new hold probe held every run whose connection had a default credential while the vault was locked, including local (Ollama) credentials, which have no secret. The fix is `0f8071e`. After it I rebuilt and reran those two contract files: 6 passed, 6 skipped. A full `pnpm check` plus `pnpm test:contract:real` on `0f8071e` was still running when I was asked to hand back. Logs: `/tmp/claude-0/s/161458780641/scratchpad/FE-check3.log` and `/tmp/claude-0/s/161458780641/scratchpad/FE-contract4.log`.

**Two other things to know:**

- **Two commits don't build on their own.**
  - `b79dcff` has a TypeScript error; `463797c` fixes it.
  - `0c78f5c` imports `runner/waits.ts`, which only arrives in `ded381b`.

  I did not rewrite history.

- **Commit trailer:** I used `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, as the session's system attribution instructs, rather than the "Claude Fable 5.2" line in your task. Each commit ends with that line and the `Claude-Session` line.

### Findings

Paths below are under `src/core/`; "runner-adv" is `api/compose/runner-adversarial.test.ts` (new composed-Core test file).

| #   | Sev | Status                                                                   | Proving test                                                                                                                                                                                                                                                               |
| --- | --- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | B   | fixed                                                                    | runner-adv "L09 AC 33 / L06 row 14…" and "L06 row 13: a Retry that asks again…"; `engine/runner/call-approvals.test.ts` (rolled-back allow grants nothing)                                                                                                                 |
| 2   | B   | fixed                                                                    | runner-adv "row 18 → 20 → 9 …limit approval…"; `api/compose/recovery.test.ts` "adv-m3 engine #2…" (restart, then `continue`; I checked it fails without the fix)                                                                                                           |
| 3   | M   | fixed                                                                    | `engine/streams/events-stream.test.ts` "AC 13 (adv-m3 engine #3)…"                                                                                                                                                                                                         |
| 4   | M   | fixed (restart part fixed differently)                                   | runner-adv "#4" (rows 8 → 9, 12b, no slot held while waiting); recovery.test "adv-m3 engine #4…"                                                                                                                                                                           |
| 5   | M   | fixed                                                                    | `engine/runner/driver.test.ts` "#5 / row 27", "#5 / row 31"; runner-adv "#5" budget clear and offline; `engine/runner/failure.test.ts`; stream-step and runtime tests                                                                                                      |
| 6   | M   | fixed                                                                    | runner-adv "#6: a steer during a limit approval is a deny…"                                                                                                                                                                                                                |
| 7   | M   | fixed                                                                    | runner-adv "#7: …answered while the run is paused…"                                                                                                                                                                                                                        |
| 8   | M   | fixed                                                                    | driver.test "#8" (three tests); `provider-net/stream-step.test.ts` "#8" (ledger row is `error`)                                                                                                                                                                            |
| 9   | M   | fixed                                                                    | `engine/sessions/sessions.test.ts` "adv-m3 engine #9…"                                                                                                                                                                                                                     |
| 10  | M   | fixed                                                                    | call-approvals.test "#10"                                                                                                                                                                                                                                                  |
| 11  | m   | fixed                                                                    | driver.test "#11 / row 16a"                                                                                                                                                                                                                                                |
| 12  | m   | fixed (no `db.write_failed` code exists; `core.internal` used meanwhile) | driver.test "#12"; failure.test "#12"                                                                                                                                                                                                                                      |
| 13  | m   | fixed                                                                    | driver.test "#13"; stream-step.test "#13" (two tests); runtime.test                                                                                                                                                                                                        |
| 14  | m   | fixed                                                                    | `engine/runs/commands.test.ts` "#14" (three tests)                                                                                                                                                                                                                         |
| 15  | m   | fixed                                                                    | `engine/recovery/boot.test.ts` "adv-m3 engine #15…"                                                                                                                                                                                                                        |
| 16  | m   | fixed                                                                    | events-stream.test "#16" (I checked it fails with a single page)                                                                                                                                                                                                           |
| 17  | m   | fixed                                                                    | driver.test "#17"                                                                                                                                                                                                                                                          |
| 18  | m   | fixed                                                                    | `engine/messages/messages.test.ts` "#18" (two tests)                                                                                                                                                                                                                       |
| 19  | m   | fixed                                                                    | recovery.test "adv-m3 engine #19…" (I checked it fails without the fix)                                                                                                                                                                                                    |
| 20  | m   | fixed, except AC 68                                                      | AC 13 and 14 strengthened in events-stream.test; AC 33, rows 8/12b, 29 and `hold_until` covered above. AC 68 has no composed test: no RPC or test hook can lock the vault in a composed Core. Its run side is the same `allow-once` path the composed tests already drive. |

### Decisions (R-row form)

1. **#2:** a transition from `waiting_*` to `running` (rows 9, 12b, 16) starts the driver after commit (a no-op if already driven). A fresh drive first grants an unused `continue` on the run's last `limit` approval and applies any steer that arrived while nobody drove the run. Row 20's "request still open" means a pending blocking approval or a pending agent input. (L06 §4.1)
2. **#6:** a steer that supersedes the run's own `limit` or `budget` approval is a deny: no grant, and the limit or budget is evaluated again before the next model call.
3. **#4:** the agent inputs used by `ask_user` / `request_decision` apply row 8 in the request's own transaction, and rows 9/10/12b (23 and 23a while paused or interrupted) when the wait ends. The wall clock stops meanwhile.
4. **#4, fixed differently:** a pending agent input does not survive a crash. The call fails `run.interrupted` (row 35, or 33), the input is cancelled at boot, and the model asks again on resume. Delivering the answer to the original call would need L08 to rehydrate UI calls, which is outside my area. (L06 §6.1 step 6)
5. **#5:**
   - **Hold probe:** disk `critical` → `storage`; vault not unlocked and the default credential is a vault secret → `credentials`; an `offline` hold is retried 60 s after `held_since`, and that retry is the spec's probe.
   - **Mid-run errors:** `vault.locked`, `provider.unreachable`/`provider.local_unreachable` and `storage.disk_full` hold the run (row 31).
   - **Row 27:** `hold_until` is the provider's `retry-after`, else L04 `limitResetAt`, else null. A scheduler pass at or after `hold_until` clears the hold (at most one 5 s pass late).
   - **Row 29:** on every `budget.changed`, each `held(budget)` run whose budgets no longer hold it on spend alone goes back to `queued` in place.
   - **Deferred:** `runtime-unavailable` to M6, `host.status_changed` to M10. (L06 §4.2)
6. **#7:** the pipeline starts an allowed call only while its run is `running`. Otherwise the call stays `awaiting_approval` and the run's next start runs it once, under its own step id, before the model is called.
7. **#8:** an `error` finish → `provider.bad_response` (ledger row `error`). A refusal → `provider.content_filtered`. A `length` finish with no complete tool call → `limit.reached {limit: 'max_output_tokens'}`. Partial text is kept. (L06 §6.3)
8. **#9:** a rewind holds an in-memory per-conversation maintenance lock from its busy check until commit or failure; `send` and every enqueue are refused `conversation.busy` meanwhile.
9. **#12:** if recording a failure fails, a full disk gives `held(storage)` and any other error gives `failed`. If even that write fails, the hold is written at the next successful commit.
10. **#13:** provider-net yields a `failed` part (ledger row id and retry hint) before rethrowing, so the step links its ledger row and `usage.recorded` is appended.
11. **#14:** `runs.promote` steers a `running` or `waiting_*` native head when the steer may join (row 16b: a device above auto-edit only reorders). The promoted run ends `cancelled` with no code and the head's view is returned. The 20-run queue cap counts every non-terminal run behind the head. (L06 §5.3)
12. **#15:** a quit's run whose last `run.interrupted` still says `autoResume: true` remains a boot step 7 candidate at any later boot.
13. **#18:** retry on an earlier message does its rewind and send in one transaction, and a message whose run is not terminal is `message.not_retryable`. (L06 §5.7)
14. **#10, #19:** `run_again` runs under a controller per run that stop, kill and quit abort and the quit drain waits for. The scheduler stops when the drain starts. (L06 §6.1)
15. **#17:** the driver opens the run's agent message on demand for a call taken before its drive, and the drive adopts it. UI tools throw a `KodaError` if there is still no message.

### Edits outside my directories

- `src/core/tools/pipeline/pipeline.ts` (#7), in its own commit `65bc15c`: re-read the run's status before starting an allowed call.
- `docs/spec/logic/L06-sessions-runs.md`: §4.1 (who drives a run, rows 10/20/23), §4.2 (how M3 evaluates holds), §5.3 rules 2 and 7, §5.6, §5.7, §6.1 (step 6, step 7, drain, `run_again`), §6.3.

### Contract changes needed

- `db.write_failed` error code (L06 §6.3) is not in the catalogue; `core.internal` is used until it is.
- Optional: a test hook to lock the vault, so AC 68 can be tested on a composed Core.

### Strings to add

None. No new message keys; `limit.reached`, `provider.content_filtered` and `provider.bad_response` already have strings.

### Last lines of the checks

- `pnpm check` (on `eedbcb4`): `Test Files 464 passed (464)` / `Tests 3610 passed | 3 skipped (3613)`, exit 0.
- `pnpm format:check`: `All matched files use Prettier code style!`, exit 0.
- `pnpm test:contract:real`, full run (on `eedbcb4`): `Tests 4 failed | 184 passed | 29 skipped`. All 4 were the credentials-probe bug fixed in `0f8071e`.
- After the rebuild with `0f8071e`, `m3-runs` + `m3-recovery`: `Tests 6 passed | 6 skipped (12)`, exit 0.
- Full `pnpm check` and `pnpm test:contract:real` on `0f8071e`: started, not finished at handback (logs above).
