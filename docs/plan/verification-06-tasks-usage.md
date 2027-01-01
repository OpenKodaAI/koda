# Verification of review 06 — tasks-usage

Summary: 17 findings — 15 closed, 2 partly, 0 open (blockers/majors not closed: none)

Checked against the current text of L17, L19, L21, L22 and L25, and the restatements in L01, L06,
L16, L18 and L24b that the fixes name. Not a new review: only the findings of
`adversarial-review-06-tasks-usage.md` were checked.

| #   | Severity | Title (short)                                                          | Status | Where fixed (doc §)                                                                                                                                                                                                                              | What remains (if not closed)                                                                                       |
| --- | -------- | ---------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| 1   | MAJOR    | Held push leaves `awaiting-user` without `task.push_resolved`          | closed | L17 §4.6 rows (`pushed`, `replaced`, `discarded`) and "Leaving `awaiting-user`" paragraph, §3.5 `HeldPushSource.forTask`, AC 59; L25 §5.13 re-read on every outcome, AC 33; L18 §2.6 payload (`pushed·discarded·replaced`, `expired`)            | —                                                                                                                  |
| 2   | MAJOR    | Runs held for credentials/runtime/storage have no inbox item           | closed | L25 §5.2 `run.held` row (`failed`/`held`, `needs_you_key = run:<run_id>`) and the paragraph under the table (budget item is a summary without a key), §5.2.1 `held`, §5.11, AC 21 and AC 32                                                      | —                                                                                                                  |
| 3   | MAJOR    | `tasks.resolveConflict { keep: 'koda' }` releases held text unapproved | closed | L17 §3.2 `accessFor` (A when `keep = 'koda'` and a `task_field_holds` row exists), §7, AC 55; L01 widening test list names the call                                                                                                              | —                                                                                                                  |
| 4   | MAJOR    | Slot lending not transitive (B → A → B deadlock)                       | closed | L19 §2.2 `lender_run_id`, §5.3 "Slot lending", AC (B → A → B with `taskLimit = 1`); L06 §5.4 same rule, AC 72                                                                                                                                    | —                                                                                                                  |
| 5   | MINOR    | L17 §4.6 missing rows; §5.10.5 discard contradiction                   | closed | L17 §4.6 (`sending` + newer write, `pending`·`sending` error rows, `conflict` in the hash-equal row, `conflict` + upstream again, 30-day `disconnected` row, keep-`upstream` deletes the hold), §5.10.5 ("ends only when the user sends"), AC 60 | —                                                                                                                  |
| 6   | MINOR    | Account removal: FK cascade vs `disconnected`                          | closed | L17 §4.5 split row, §3.5 `taskSync.onAccountRemoving`, §5.10.7 "Account removed", AC 61; L16 §5.7 step 4 calls the port                                                                                                                          | —                                                                                                                  |
| 7   | MINOR    | Jira description hash cannot be equal                                  | closed | L17 §5.10.3 description row (canonical form on both sides), §5.10.5 (hash of the value read back, Koda keeps its text), AC 56                                                                                                                    | —                                                                                                                  |
| 8   | MINOR    | `push_state`, 1,000-row limit, "Edit and send" undefined               | closed | L17 §2.2 (`discarded`, no `conflict`; outbox-full rule), §4.6 `resolvePush` row, §5.10.5, §6 "Outbox full", AC 62                                                                                                                                | —                                                                                                                  |
| 9   | MINOR    | L17 §4.3 three assignment situations without a row                     | closed | L17 §4.3 (`routing` + user action, any assigned + `'lead'`, running handed to B + comment), §5.4 (run end returns the task), AC 63                                                                                                               | —                                                                                                                  |
| 10  | MINOR    | Lead follow-up run has no stored marker                                | closed | L19 §2.2 `followup_run_id`/`followup_round`, §4.2, §5.2, §6 restart row, AC 7                                                                                                                                                                    | —                                                                                                                  |
| 11  | MINOR    | Worker lifecycle and deferred-call gaps in L19                         | partly | L19 §4.1 rows and closing sentence, §5.4 replay table row 2 and "Other deferred `channel_*` calls", ACs 30–31; L24b §2 `host_delegations.detached`, §4.9                                                                                         | L19 §2.2 `workers.detached` column note still defines the flag only for a caller that had ended                    |
| 12  | MINOR    | `usage_hourly` "kept forever" vs rebuild from deleted rows             | closed | L21 §2.3 heading, §5.6, §5.7 frozen rows, §5.10 invariant 6, §6 drift row, AC 31                                                                                                                                                                 | —                                                                                                                  |
| 13  | MINOR    | Mirrored rows share the `idempotency_key` namespace                    | closed | L21 §5.12 rules 1, 3 and 4, AC 32; L24b §5.17 stores `host:<hst_id>:<key>`                                                                                                                                                                       | —                                                                                                                  |
| 14  | MINOR    | Honesty and naming gaps in L21                                         | closed | L21 §5.9 null rule and §5.9.2 per bucket, §5.5 (divisor ≥ 1 day, `null` in the first day), §3 `usage.mirror_flagged`, §5.1 `sub-agent` row, AC 33; L19 §5.8 (`mention` workers are `chat`)                                                       | —                                                                                                                  |
| 15  | MINOR    | L22: two lease fields, undefined values, numbers with no AC            | partly | L22 §3.1 (`offlineLimitAt` removed, `lastSuccessAt` defined), §3.2 (`cpuPercent` null for devices), §5.8 precedence and `leaseEndsAt`, §9 `TodayPopover` line, ACs 13, 25, 27–33                                                                 | L25 §5.2 `host_autonomy_resumed` row still measures the offline limit from the last link and cites L22 §5.8 for it |
| 16  | MINOR    | Inbox items with no resolving transition; duplicates                   | closed | L25 §2.4 rebuild provenance, §4.1 three resolving rows, §5.2 (`worker.failed` keyed on the parent, worker `run.failed` makes no item), §5.5 snoozed coalescing, ACs 31, 34–36; L24b §3.1/§5.19 `DeferredWriteSource` lists waiting `delegate`    | —                                                                                                                  |
| 17  | MINOR    | L17 guarantees with no AC; stale owner list in L18                     | closed | L17 ACs 64–69; L18 §2.6 `sync_job.changed` owners "L04, L13, L17, L18, L20, L24b"                                                                                                                                                                | —                                                                                                                  |

## Not closed

### 11 (MINOR, partly) — `workers.detached` column note

The rules are fixed: L19 §5.4 replay table row "non-terminal, continued without `wait`" records the
worker `detached = 1`, AC 31 tests it, and L24b (`host_delegations.detached`, §4.9) restates both
cases. One restatement in L19 was not updated. L19 §2.2, `workers` table:

> `detached` … "1 for a replayed deferred `delegate` whose caller had ended (§5.4); default 0"

That contradicts §5.4: "a worker recorded `detached = 1` at replay (so the caller ending later does
not stop it, L24b §4.9)" for a caller that is still running.

Smallest change: in L19 §2.2 make the note "1 for a replayed deferred `delegate` whose caller had
ended, or whose caller continued without `wait` (§5.4); default 0".

### 15 (MINOR, partly) — offline limit still counted from the last link in L25

L22 is fixed: §5.8 says "The one lease time is `leaseEndsAt` … the separate `offlineLimitAt`,
counted from the last link, is removed because the host stops by its last reconcile, R83". L25 §5.2
still words the related notice on the removed basis and cites L22 §5.8 for it:

> "`host.status_changed` to `online` for an autonomous host whose last link is older than its
> offline limit (L22 §5.8)" → `inbox.host_autonomy_resumed`

Last link and last reconcile can differ by up to a day, so this notice can fire for a host L22
never showed as `likely-stopped-offline-limit`, or not fire for one it did.

Smallest change: in that L25 §5.2 row, replace "whose last link is older than its offline limit"
with "that was past its `leaseEndsAt`".
