# Verification of review 06 — guardrails

Summary: 15 findings — 13 closed, 2 partly, 0 open (blockers/majors not closed: #4, partly — two
stale restatements in L02 and L03; the defect itself can no longer occur)

Checked against the current text of L09 (§2.4, §3.1, §3.2, §5.1–§5.11, §5.14, §5.19, §7–§10) and
the seam text the fixes moved to: L05 §5.7 rule 4, §5.9 letters table, §5.16, AC 39; L06 §4.1 rows
13, 13a, 14, 16b, §5.3 rules 3 and 7, §5.5, §7, AC 66; L10 §2, §5.5.1, AC 33; L16 §5 (external
read tools); L18 §4.2 and events; L25 §5.2; L02 and L03 §5.14 (registry and locked-vault text).

| #   | Severity | Title (short)                                               | Status | Where fixed (doc §)                                                                                                                                                                                         | What remains (if not closed)                                                                                                                                  |
| --- | -------- | ----------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | MAJOR    | External run reads the whole delivering account             | closed | L09 §5.6.1 (text and table row), §5.2 step 24 (`external_read`), §7, §9 item 4, AC 25; L16 §5 defines "read tools"                                                                                          | —                                                                                                                                                             |
| 2   | MAJOR    | External restrictions not carried to CLI runtimes           | closed | L09 §5.6.1 "CLI runtimes" (items 1–3), §3.1 `guardrails.enforcement.external`, §7, §9 item 4, AC 76; L05 §2 `cwd`, §5.7 rule 4, §5.9 letters table, §5.16, AC 39; L10 §2, §5.5.1, AC 33; L18 §4.2; L25 §5.2 | —                                                                                                                                                             |
| 3   | MAJOR    | Device steer into a desktop `full-access` run               | closed | L06 §4.1 row 16b, §5.3 rules 3 and 7, §5.5, §7, AC 66; L09 §5.1 cap row, §7, AC 20                                                                                                                          | —                                                                                                                                                             |
| 4   | MAJOR    | "Always allow" on `egress` has two stores                   | partly | L09 §2.4 (`source`: `default`, `user`), §5.7.1, §5.8.1 `egress` row, §5.11 (single store, proxy reads `host` rules, pending and locked rules allow nothing), §7, AC 18                                      | L02 (line 806) and L03 §5.14 registry row `egress_hosts` still say "user and approval rows" of `egress_hosts`; no such rows exist any more                    |
| 5   | MINOR    | `sensitive_file` "Always allow" rule never applies          | closed | L09 §5.2 step 18, §5.7.1, AC 3                                                                                                                                                                              | —                                                                                                                                                             |
| 6   | MINOR    | `first_use` vs `new_recipient` in AC 5                      | closed | L09 §5.5, §5.8.2 item 5, AC 5                                                                                                                                                                               | —                                                                                                                                                             |
| 7   | MINOR    | "Always allow" in unattended runs stated three ways         | closed | L09 §5.2 "Unattended runs", §5.8.1, §5.11, §5.14, AC 3                                                                                                                                                      | —                                                                                                                                                             |
| 8   | MINOR    | Sensitive-file scan "with `.gitignore`"                     | closed | L09 §8, AC 36                                                                                                                                                                                               | —                                                                                                                                                             |
| 9   | MINOR    | Input redirection not checked                               | closed | L09 §5.7.2 "Matching", §5.7.3, §5.2 step 18, AC 36                                                                                                                                                          | —                                                                                                                                                             |
| 10  | MINOR    | `WRAPPERS` and dangerous-pattern gaps, `start` listed twice | closed | L09 §5.7.2 table (`find`, POSIX names, `ssh docker kubectl make`; "`cmd`'s `start`" removed), §5.7.4, §7 "Rule evasion", AC 72                                                                              | —                                                                                                                                                             |
| 11  | MINOR    | Leading environment assignments                             | closed | L09 §5.7.2 "Matching", §7, AC 8                                                                                                                                                                             | —                                                                                                                                                             |
| 12  | MINOR    | `~/.config/git/credentials` not denylisted                  | closed | L09 §5.9 Credentials group, AC 11                                                                                                                                                                           | —                                                                                                                                                             |
| 13  | MINOR    | Approval lifecycle: four undefined cases                    | partly | L09 §3.2 (`retry`, `continueWithout`), §5.2 "Too many approvals", §5.8.2 items 4 and 6, AC 78; L06 rows 13, 14                                                                                              | The `allow` result of the re-run `decide` on native Retry is not defined in §5.8.2 item 6, §3.2 or L06 row 13, while AC 78 asserts it ("runs without asking") |
| 14  | MINOR    | Locked vault `ask` rules; three caps missing; §5.10 wording | closed | L09 §5.1 (three cap rows and the mediation-`none` list), §5.10 (table cell and "Without an active sandbox"), §5.19 "Locked vault", AC 79; L03 §5.14 locked-vault paragraph                                  | —                                                                                                                                                             |
| 15  | MINOR    | Residuals and limits not stated                             | closed | L09 §7 (search residual; `run_urls`, `budget_state`), §2.4 `tainted_files` cap, §5.19 "Uncovered decision inputs", §5.8.1 and §5.8.2 item 6 (one wording for `outcome_unknown`), AC 80                      | —                                                                                                                                                             |

## Not closed

### 4. [MAJOR] "Always allow" on `egress` — partly (stale restatements only)

The defect itself is removed. L09 §5.7.1 names the `host` rule in `guardrail_rules` "the only
store", §5.11 has the proxy read active, enabled, MAC-valid `host` allow rules and says "A rule in
`pending_confirmation`, a rule while the vault is not `unlocked` (§5.19) and an `ask` rule allow
nothing" and "No approval answer writes `egress_hosts`", §2.4 lists `source` as `default | user`,
and AC 18 tests the device case. Two documents that restate the table still name a row kind the
fix removed:

- L03 §5.14 registry, row `egress_hosts`: "user and approval rows deleted; `default` rows reset to
  the compiled list".
- L02 (the sealing-step list, line 806): "`allow` rows of `guardrail_rules`, user and approval
  rows of `egress_hosts`".

Both contradict L09 §5.11 "No approval answer writes `egress_hosts`". The effect is harmless (the
`allow` rows of `guardrail_rules`, which now hold the host rules, are deleted by the same lists),
but the text disagrees. Smallest change: in both places replace "user and approval rows" with
"user rows" (L09 §5.19 already reads "`egress_hosts` (grant; `default` rows reset …)").

### 13. [MINOR] Approval lifecycle — partly (one branch of the new Retry rule)

Three of the four cases are closed (double Retry, `continueWithout` on `limit`/`budget`, the ninth
approval). Native Retry now re-runs `decide`, which closes the reported defect (a flag turned off
since expiry is honoured), but the three places that state the rule list only two results:

- L09 §5.8.2 item 6: "`deny` delivers the denial and queues the run; `ask` creates a new pending
  approval built from the new reasons".
- L09 §3.2 `approvals.retry` output: "native: `decide` runs again, run → `waiting_approval` or the
  denial is delivered".
- L06 §4.1 row 13: "`ask` → `waiting_approval` with a new pending approval built from the new
  reasons; `deny` → the denial is delivered and the run is `queued` (head)".

AC 78 asserts a third result: "Retry runs decide again, so a call that an allow rule created
meanwhile runs without asking". The `allow` branch (which run state, and what `approvals.retry`
returns when there is no new approval) is not defined. Smallest change: add to §5.8.2 item 6 and
L06 row 13 "`allow` → the call runs and the run returns to `running`" and make the §3.2 output
"new `ApprovalView`, or `{ ok }` when `decide` now allows or denies the call".
