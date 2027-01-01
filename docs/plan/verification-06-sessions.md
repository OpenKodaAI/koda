# Verification of review 06 — sessions

Summary: 16 findings — 15 closed, 1 partly, 0 open (blockers/majors not closed: #1)

Checked against the current text of L06 and L07 and the documents that restate each rule (L05, L08,
L09, L12, L18), by grep for the key terms of every finding across `docs/spec/logic/L*.md`.

| #   | Severity | Title (short)                                              | Status | Where fixed (doc §)                                                                                                                                                                                    | What remains (if not closed)                                                                                                                           |
| --- | -------- | ---------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | MAJOR    | Steer cancels a pending "Did this happen?" approval        | partly | L06 §4.1 rows 16 (guard), 16a; §5.3 rule 3; §5.5 "Steer"; §6.2 last bullet; §7; criterion 7. L09 §4.1 supersede row and criterion 17. L08 §4.1 (unknown never superseded) and §4.3 input row           | L05 §5.2 native "Steering" bullet still says a steer during a pending approval closes it as superseded, with no exception, and cites the wrong L06 row |
| 2   | MAJOR    | Failed unattended run pauses the queue for good            | closed | L06 §5.3 rule 4 (pause only when `unattended = 0`); criterion 10. Consistent with L18 §5.9 table (every automation, routine, Run now and bridge run has `unattended = 1`) and L09 §5.14                | —                                                                                                                                                      |
| 3   | MAJOR    | External-instruction rules only for the native runtime     | closed | L07 §5.11 row "External-instruction runs", criterion 33 CLI case; L05 §2.3 `cwd`, §5.9 item 4 and letters column "external", §5.16, criterion 39; L09 §5.6.1 "CLI runtimes"; L06 §5.3 rule 8; L12 §3.3 | —                                                                                                                                                      |
| 4   | MAJOR    | Rewind `restore` outside git has no algorithm              | closed | L06 §2.6 (`file_preimages.after_sha256`), §5.13 item 3 and item 4 "Preimage case", criteria 21–22 (non-git fixtures)                                                                                   | —                                                                                                                                                      |
| 5   | MINOR    | Missing (state, event) pairs in §4.1                       | closed | L06 §4.1 rows 12, 23a, 36, 36a; kill-switch invariant (rows 13, 13a, 14 refused `guardrail.killed`); §4.2 `approval-expired` row; criteria 65(d), 67. L09 §5.8.2 item 6 and §5.16 say the same         | —                                                                                                                                                      |
| 6   | MINOR    | Model-visible result of an `unknown` call                  | closed | L07 §5.1 "History conversion", criterion 38; L06 §5.5 "Aborted calls", §6.2 table (`run_again` only while the run is non-terminal) and "cancelled" bullet, criterion 70                                | —                                                                                                                                                      |
| 7   | MINOR    | Second summary does not include the previous one           | closed | L07 §5.5 layer 3, §5.6 first paragraph, criterion 37                                                                                                                                                   | —                                                                                                                                                      |
| 8   | MINOR    | Compaction: `scheduled` can stick; kill switch not handled | closed | L07 §3.2 (errors and closing paragraph), §4.1 (three new rows), criterion 19; L06 §5.8 (no handoff call while engaged), §5.10 (no title call), criterion 73; L09 §5.16                                 | — (see note)                                                                                                                                           |
| 9   | MINOR    | Truncation and pruning: pairs, re-injection, attachments   | closed | L07 §5.5 layers 2 and 4, §5.7 (title and first paragraph), §5.12 item 3, criteria 13 and 40                                                                                                            | —                                                                                                                                                      |
| 10  | MINOR    | No rule when compaction cannot reach the target            | closed | L07 §5.5 "When the target cannot be reached", criterion 39                                                                                                                                             | —                                                                                                                                                      |
| 11  | MINOR    | Fork and rewind details                                    | closed | L06 §5.6 (fork of a `handoff` source; rewind target in an ancestor, `rewind.invalid_point`; last bullet: fork needs no idle session), criterion 71; L07 §5.13 `handoff` row                            | —                                                                                                                                                      |
| 12  | MINOR    | Rows 29 and 30 send a run to the head                      | closed | L06 §4.1 rows 29, 30, 30a ("keeping its `queue_ord`"), criterion 67                                                                                                                                    | —                                                                                                                                                      |
| 13  | MINOR    | Dispatch blocks not in row 2 / §4.2                        | closed | L06 §4.1 row 2 guard (`copy_state`, running compaction), §6.1 step 4 (`delegate` call of a `held(home)` run excepted), criterion 5; L07 §4.1 closing paragraph                                         | —                                                                                                                                                      |
| 14  | MINOR    | Notice messages and the pure projector                     | closed | L06 §3.4 "Notice messages" paragraph, criterion 71                                                                                                                                                     | —                                                                                                                                                      |
| 15  | MINOR    | L06 §5.8 vs L07 §5.13 on wrapping copied messages          | closed | L06 §5.8 (summary wrapped, last 6 messages keep their envelopes, L07 §5.13 owns the rule)                                                                                                              | —                                                                                                                                                      |
| 16  | MINOR    | Criteria and wording asserting superseded behaviour        | closed | L06 criterion 35, criterion 5, the paragraph under the §4.1 table (command vs system event; "runs a Core executes itself")                                                                             | —                                                                                                                                                      |

## Not closed

### 1. [MAJOR] Steer and the `outcome_unknown` approval — partly

The owning text is fixed and consistent in L06 (rows 16 and 16a, §5.3 rule 3, §5.5, §6.2, §7,
criterion 7), L09 (§4.1: "blocking kinds except `outcome_unknown`"; criterion 17) and L08 (§4.1 "a
steer never resolves or supersedes an `unknown` call or its `outcome_unknown` approval"; §4.3).

One restatement still contradicts it. L05 §5.2 (native runtime, "Steering" bullet, line 406–408):

> "Steering: a steer message arriving during a step is appended after the current step's tool
> results (`steer = 'native'`); during a pending approval it closes the approval as superseded (L06
> §4.1 row 12)."

Against L06 row 16a: "no approval or input is superseded (the `unknown` call stays `unknown` and its
approval `pending`), no model call is made". The L05 sentence has no exception, and it is the text
the native adapter is built from, so an implementation of L05 alone reproduces the bypass. Its row
reference is also wrong: row 12 is approval expiry; the steer rows are 16, 16a and 16b.

Smallest change that closes it, in L05 §5.2: replace the tail of the bullet with "during a pending
approval it closes the approval as superseded, except while an `outcome_unknown` approval of the run
is pending, when nothing is superseded and the message waits for the answer (L06 §4.1 rows 16,
16a)."

## Notes on closed items (no status change)

- #3: L07 §5.11's row names the condition as "`scope` or `denylist` `A`/`N`", while L05 §5.16 item 3
  and L09 §5.6.1 name `approval`, `scope` or `denylist`. The L07 sentence defers to "L09 §5.6.1's
  runtime rule", so it does not contradict it; adding `approval` there would make the three read
  alike.
- #8: L07 §4.1 has no row for a `scheduled` compaction at the moment the kill switch is engaged. The
  two new rows cover it only when read together (the run is parked → `running` between runs; the
  switch is engaged → `failed (context.cancelled)` → `idle`), and §3.2 states that no compaction
  makes a model call while engaged. One explicit row "`scheduled`, kill switch engaged → `idle`"
  would remove the need to combine them.
