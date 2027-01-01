# Adversarial review 06 (hosts B) — L24b §5.16 to the end

Coverage: read in full, line by line, L24b §5.16–§5.34, §6, §7, §8, §9, §10 (ACs 1–92) and §11
(lines 1303–2921). Read as reference, also in full: L24b §1–§4 (tables, §3.1–§3.4, state machines
§4.1–§4.9), §5.14 and §5.15. Seams checked by section or grep: RECONCILIATION R58–R90, L03 §5.1.1,
L08 §5.10 "Host runs", L09 §5.20, L21 §5.12, L02 import rules for `host_installs`, L05/L23/L28 for
the review-05 closure items, and the whole spec for `host_sync`, the cursors, `dataDirId`,
`resetNamespace`, `lastLinkedAt`/`lastDesktopAt`, `home_grants`, `detached`, `abandon` and
`cleanup_pending`. Nothing was executed.

## Verdict

The review-05 fixes in this slice hold: the single run-header feed, the `seq` acknowledgement, the
derived install state, the in-flight `home.*` rule and the authenticated challenge are consistent
between §3.2, §4, §5 and the ACs. What is left is concentrated in the **end-of-life and identity
paths**, which the rewrite did not touch: the desktop keeps every `host_sync` cursor when the host's
data directory is replaced (one blocker), a `detached` mirror leaves its host runs running and
unstoppable, forget/archive/abandon never settle the installs or sync what the host still holds, and
the `home.*` check names two different grant sets for a worker of another agent. Every fix below
reuses a mechanism the document already has (owed stop, the `unknown` reconcile answer, the
`put_owed` state, the import rule of L02); none adds a capability.

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 1     |
| MAJOR    | 5     |
| MINOR    | 9     |

## Review 05 closure

Edge5 findings that land in this slice: #1, #2, #3, #4, #5, #6, #9, #10, #11, #13, #14, #15. All are
closed in the current text (§2.8 deletion rule and AC 85; `runsHead` and AC 86; §5.19 in-flight rule
and AC 87; outcome-gated pruning and AC 71; challenge `meta` and AC 76; §4.8 `unknown` column and
rule 2 with AC 59; `proofD` gate and AC 88; bridge challenge and AC 89 with L05 §5.14.2; `desk.sock`
and the per-namespace launch agent in §2.6 and L23 §5.11; step-5 completion and §2.4 retention with
AC 90; R79 wording; L28 S17). No regression found. One residue:

| Review 05 item             | Status                                                                                                       | Finding |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | ------- |
| #13 step-5 completion rule | closed for a busy host; the new condition "every mirror has reached … `lastSeq`" cannot be met by a detached | 7       |

## Findings

### 1. [BLOCKER] `host_sync` survives a change of the host's data directory: stale cursors hide the new Core's runs and spend, and an engaged kill switch is never re-sent

**Where:** L24b §2.3 (`remote_data_dir_id`: "a change detaches every mirror"; `runs_cursor`,
`usage_cursor`, `automation_cursor`, `remote_change_seq`, `deferred_acked_seq`, `kill_switch_sent`),
§5.28 step 1 ("reads `dataDirId` — a change detaches every mirror of the host, §4.5"), §5.16 "Run
headers" ("on every watch item whose `runsHead` is past `host_sync.runs_cursor`"), §5.26 ("the state
is owed: `host_sync.kill_switch_sent` differs from the desktop's kill-switch state"), §5.23
`hosts.forget`, §5.22 `resetNamespace`, §4.8 (`unknown`: "the data dir was replaced"), §6 row "Host
data directory lost or replaced"; L21 §5.12 rule 2.

**Problem:** Detaching the mirrors is the only effect the spec gives a new `dataDirId`. No sentence
anywhere (grep of the whole spec) resets `host_sync`. The identity changes in three supported paths:
the data dir is lost or restored (§6), `hosts.forget` followed by using the host again (forget
deletes `~/.koda/n/<ns>/` but keeps the `hosts` and `host_sync` rows), and `resetNamespace`.

Scenario: an autonomous host with `runs_cursor = 500`. The user chooses "Forget host-side data" and
later re-installs the host Core, or the data dir is restored from an old copy. The reconcile answers
`unknown`, the templates are re-sent (§4.8) and the host fires again. Its new runs have `runSeq`
1…N. As written:

- `runsHead` (N) is not past `runs_cursor` (500), so `hostlink.runs.after` is never called;
  `after: 500` would return nothing anyway. No `host_runs` row, `runs` row or mirror is created for
  any of them. L21 §5.12 rule 2 then rejects their ledger rows ("still unknown, it is rejected"):
  the runs are invisible and their spend is never counted against a budget or the envelope. A
  dispatched run's sub-agent has no header either, so its first event rejects the page and detaches
  the new mirror (§5.27), and its `home.*` calls get `rpc.forbidden`.
- `usage_cursor` and `automation_cursor` are opaque cursors of another database, and
  `remote_change_seq` is ahead of the new change feed, so the watch `after` yields nothing until the
  new Core passes the old position; step 5 has no first item and steps 6–11 (dispatch) never start.
- `kill_switch_sent = 'engaged'` equals the desktop's state, so step 2 does not send
  `hostlink.killSwitch` to a Core that has never heard of it: the kill switch is engaged on the
  desktop and the host fires.
- `host_vault_index` rows stay `present` for a vault that no longer holds them; `hello` reports no
  "vault problem", so step 3 re-pushes nothing and installed runs are held `credentials` for good.
- `deferred_acked_seq` makes the new Core delete `stored` rows the desktop never acknowledged.

**Fix:** L24b §5.28 step 1 and §2.3, one rule, "**new data directory**": when `hello.dataDirId`
differs from `host_sync.remote_data_dir_id` (including the first `hello` after `hosts.forget` and
after `resetNamespace`), the desktop, in the transaction that detaches the mirrors, sets
`remote_change_seq`, `runs_cursor` and `deferred_acked_seq` to 0, sets `usage_cursor`,
`automation_cursor`, `kill_switch_sent`, `autonomy_sent` and `reconciled_at` to NULL, empties
`pending_closes` and `pending_deletes`, marks every `host_vault_index` row `put_owed` (OAuth grants
→ `needs_reauthorize`, as §5.33.3 already does for a vault problem), and settles the old directory's
non-terminal `host_runs` rows as finding 2 does. Then the sequence continues from step 2, so the
kill switch and policy are sent first. §5.22: `resetNamespace` applies the same rule and, as L02's
import does, clears `runs_on_host` and deletes the host's `host_installs` rows (the installs belong
to the namespace that made them; the dialog says so). ACs: after forget-and-reinstall with an
engaged kill switch, `hostlink.killSwitch` is the first call after `hello`; an autonomous run fired
by the re-installed Core appears with its ledger row; a sub-agent run keeps the new mirror `live`.

### 2. [MAJOR] A `detached` mirror leaves its host runs running, unstoppable and non-terminal for good

**Where:** L24b §4.5 ("`detached` is final for that session: it stays readable and every command on
it returns `run.invalid_transition`. Its non-terminal mirrored runs are shown 'Disconnected'; their
state is no longer updated"), §5.16 "Pull" and "Re-seed", §5.27 last paragraph, §5.17 "Committed
spend" ("While a host run is non-terminal …"), §5.24 (`runs.stop` row), §5.23 (`pending_closes`
only on archive, delete and `sessions.clear`).

**Problem:** A page is rejected (`invalid_page`, `foreign_id`) exactly when the desktop has reason
to distrust the host, and from that moment the run on the host keeps going with its credentials
while the desktop can no longer see or stop it: `runs.stop` returns `run.invalid_transition`, and no
rule sends an owed stop or closes the host session. Only the global kill switch reaches it.
`hosts.reattachMirror` starts a second host session beside the still-running one, in the same
working directory. On the desktop the `runs` and `host_runs` rows stay non-terminal for ever, so the
run keeps its committed spend (`cap − mirrored spend`), its concurrency slot (§5.11) and makes
`hosts.update`, `hosts.forget` and the automatic host Core update fail or wait (`host.busy`, "when
no runs") with no way to clear it.

**Fix:** L24b §4.5 and §5.16, reusing the owed stop of §4.6: when a mirror becomes `detached`,
every non-terminal `host_runs` row of that session gets `pending_control = 'stop'` (sent at once
while linked, owed otherwise; `known: false` is success), its local `runs` row becomes `cancelled`
(reason `mirror_detached`) in the same transaction, the `host_runs` row moves to `ended` when the
stop is answered (or immediately for `data_dir_changed`, `namespace_reset`, `host_removed`, where
the run no longer exists), and the host session id is added to `pending_closes`. Ledger rows of
those runs are still mirrored (§4.6 rule 4 already says so for tombstoned runs). §5.27's "the host
is not trusted again until the user re-seeds" is replaced by this rule. AC: a rejected page on a
running host run → the host run is stopped, the local run is `cancelled`, committed spend returns to
the mirrored rows only, `hosts.forget` no longer answers `host.busy`.

### 3. [MAJOR] Forget, archive and abandon discard what the host still holds and leave installs in `uninstall_owed` for ever

**Where:** L24b §5.23 (`hosts.forget`: "`cleanup_pending` is set, and the cleanup runs at the next
connect"; "Its mirrors become `detached`"; `hosts.archive`: "keeps reconnecting with backoff only to
run the owed cleanup (no other work)"; `hosts.abandon`), §4.8 (`uninstall_owed`: "Desktop fires:
no"; removal reason `host_archived`), §2.8 (`automation_id` … "ON DELETE RESTRICT"; deletion rule),
§5.19 ("never failed and never silently dropped"), R77, R82, R78.

**Problem:** Three gaps on the same path.

1. **Nothing is synced before the delete.** The cleanup of an unreachable host runs "at the next
   connect" with "no other work": the namespace directory is deleted without reconnect steps 3–6.
   An autonomous host may have fired for up to the lease (30 days by default) since the last sync.
   Its runs and ledger rows (spend that really happened), its deferred home writes (R77: never
   dropped) and each install's intake (R82: "comes back in the reconcile call so nothing re-fires")
   are deleted unseen. The mirrors were already detached at forget time, so they could not receive
   the events even if the pull ran.
2. **The installs never settle.** Archive sets `desired = removed` (`host_archived`); the rows are
   `uninstall_owed` and wait for the host to report `removed` or `tombstoned`. After the cleanup
   deleted the namespace of an archived host, or after `hosts.abandon`, no reconcile will ever
   answer. The automations stay "Desktop fires: no" unless the user takes each one over by hand, the
   rows never meet §2.8's deletion rule, and `ON DELETE RESTRICT` then blocks deleting the
   automation.
3. `hosts.archive` lists `host.in_use` for "automations" while §4.8 defines `host_archived` as a
   removal reason; whether an archive with installs is refused or proceeds is not stated.

**Fix:** L24b §5.23. (a) For a remote-core host the owed cleanup, and `hosts.forget` on a reachable
host, first run reconnect steps 1–6 with every install `desired = removed` (so removals return their
intake, runs and ledger rows sync and deferred writes replay); steps 7–11 are skipped except owed
stops; only then is the namespace deleted and are the mirrors detached (`host_removed`). "No other
work" becomes "no dispatch". (b) When the cleanup has completed, or `hosts.abandon` or a wipe gives
up on the host, every remaining `host_installs` row of the host is settled as if the host had
answered `unknown` to a desired removal (§4.8: `desktop`, empty intake) and deleted without the
cursor condition; the abandon dialog states that runs and spend of that host since `last_sync_at`
will not appear and that events it handled may fire again. (c) §3.1: `host.in_use` lists active
runs and worktrees; installed automations do not block an archive, they are removed with
`host_archived`. ACs: archive an unreachable host that fired three runs → after the next connect the
three runs and ledger rows are present and the namespace is gone; `hosts.abandon` → the automation
fires on the desktop at its next occurrence and can be deleted.

### 4. [MAJOR] The `home.*` check names two different grant sets for a worker of another agent

**Where:** L24b §2.4 (`root_run_id`: "the run whose `home_grants` authorise it: itself for `root`
and `autonomous`, the caller's root for `worker` and `sub`"; `home_grants`: "`sub` rows use their
root's"), §3.2 closing paragraph ("`rootRunId` is a `host_runs` row … of kind `root`, `worker` or
`autonomous`"; "the tool is in the root's `home_grants`; and the target (agent memory scope, …) is
one `home_grants` names"), §5.19 ("as for a local run of the **calling run's agent** (`runId`: for a
worker of agent B under a root of agent A, B)"), §5.32 ("builds a worker bundle (§5.15) for the
target agent"), §7 rows on `home_grants`, AC 92.

**Problem:** Review 05 (work5#13) moved the decision to the calling run's agent but left the
authorisation on the root. For a worker of agent B under a root of agent A the text now says: the
tool and target must be in **A's** `home_grants` (A's memory scope, A's knowledge items, A's task,
A's vault entries), and the call is then decided as **B**. Read literally, B's `remember` either is
refused (`rpc.forbidden` plus a `host.home_denied` audit row, because B's memory scope is not in A's
grants) or is checked against A's scope and writes there; a home tool B was granted and A was not
never works on a host; a home tool A has and B lacks passes the check for B. The worker's own
bundle has a `home` member "copied to `host_runs.home_grants`" that nothing reads. §3.2 also lists
`worker` as a possible kind of `rootRunId`, which §2.4's definition of `root_run_id` makes
unreachable. AC 92 only passes if "task id" is not checked against A's grants.

**Fix:** L24b §2.4, §3.2, §5.19, §7: authorisation follows the calling run, like the decision. The
check reads the `home_grants` of the row named by `runId` when its kind is `root`, `worker` or
`autonomous` (each was built from that agent's bundle or template), and of its nearest such ancestor
for a `sub` row. `rootRunId` is kept only for what §5.19 already says: fan-out count, budgets and
the "root is `accepted`" liveness test. §2.4's `root_run_id` note becomes "the run whose caps and
fan-out it counts under". Extend AC 92: worker B's `remember` lands in B's scope; a home tool
granted to A only is refused for B with `rpc.forbidden`.

### 5. [MAJOR] `key_file_insecure`: three texts disagree on whether step 3 re-pushes, and a refused put loops the reconnect sequence

**Where:** L24b §5.33.3 ("`key_file_insecure` …: the vault stays locked … until the user re-enables
autonomy (a fresh key)" and, same bullet, "In both cases the desktop re-pushes every
`host_vault_index` row it holds a value for"), §5.28 step 3 ("owed `hostlink.vault.put` (every ref
when `hello` reported a vault problem)") and its preamble ("A step's failure drops the link and the
sequence restarts from step 1"), §6 row "Host vault key file insecure, missing, …" ("the desktop
recreates the key where needed and re-pushes every ref"); L03 §5.1.1 ("the host vault stays locked …
until the user re-enables autonomy"); AC 64.

**Problem:** A key file found with a wider mode means another account may have copied the key. L03
and the first half of §5.33.3 require a user action and a fresh key. Step 3 and §6 push every
credential automatically at each reconnect. What `hostlink.vault.put` does on a locked vault is not
defined: if it stores, fresh pushes are sealed under the key that failed its check; if it refuses,
step 3 fails, the link drops, and every reconnect repeats it, so the host never reaches step 4
(run sync) or step 11 (dispatch), also for runs that have nothing to do with autonomy. AC 64 stops
at "held `credentials`".

**Fix:** L24b §5.28 step 3 and §5.33.3, aligned to L03: puts are sent at step 3 for
`host_key_mismatch` and `orphan_deleted` only. Under `key_file_insecure` the host refuses
`hostlink.vault.put` (`vault.key_file_insecure`), the desktop marks every row `put_owed` without
sending, shows the host-row warning, and the sequence continues; the puts go out after the user
re-enables autonomy and `hostlink.autonomy.set` answered `vaultKey: 'created'`. §6 row: "recreates
the key" is removed for this case. §5.28 preamble: a refusal that names one item (a put, a
template) is recorded on that item and does not drop the link; only transport failures restart the
sequence. Extend AC 64: no `vault.put` reaches the host before the re-enable, and a dispatched run
on that host still starts.

### 6. [MAJOR] A frozen or `newer_on_host` link does not count as a desktop: the offline limit pauses runs nobody can resume, and the orphan timer deletes the vault under a daily link

**Where:** L24b §5.14 step 4 ("A different contract major → Core link `frozen` … Otherwise
`hostlink.hello`"), §3.2 `hostlink.hello` ("sets `lastLinkedAt` and `lastDesktopAt`"), §5.26
("no linked desktop for `maxOfflineMs`, it pauses every non-terminal run … They resume only when
the user resumes them on the desktop"), §5.22 ("running runs continue. The desktop then updates the
host Core automatically as soon as its runs end"), §5.33.8 (orphan timer on `lastDesktopAt`), §5.24
(`runs.resume`: `hostlink.runs.control`).

**Problem:** Both clocks are fed only by `hello`, which a frozen link never sends. Scenario: the
desktop updates to a new contract major while a long host run is active. §5.22 promises the run
continues and the host is updated when it ends. After `maxOfflineMs` (24 h) the host pauses it as
"no desktop", although an authenticated desktop is connected and can stop runs. A paused run never
ends, `runs.resume` needs `hostlink.runs.control`, which does not exist while frozen, and the
automatic update waits for "no runs": the state can only be left through "Stop runs and update now",
losing the run. Under `newer_on_host` (the user stays on the rolled-back desktop) the orphan timer
deletes the vault and every host OAuth grant after 30 days of daily authenticated links.

**Fix:** L24b §5.14 and §5.26: the host sets `lastLinkedAt` and `lastDesktopAt` when `proofD`
verifies (the same point at which it acts on `meta`, §5.14), not only in `hello`. The kill switch
stays reachable in that state through `system.v1.stopRuns` (§5.26), which is what the offline limit
protects. §5.22: "runs paused by `offline_limit` before the freeze do not block the update: the
update proceeds while every remaining run is `paused`, and they resume from the desktop afterwards".
Extend AC 38: a frozen link held for longer than `hosts.maxOfflineHours` pauses nothing.

### 7. [MINOR] Reconnect step 5 cannot complete when a mirror is or becomes `detached`

**Where:** L24b §5.28 step 5 ("every mirror has reached that item's `lastSeq` for its session"),
§5.19 (offline treatment lasts "until it has answered a flush page with `remaining: 0`").

**Problem:** A detached mirror is never pulled, so it never reaches `lastSeq`; a page rejected
during step 5 has the same effect. Read literally, step 6 never starts, the host keeps deferring
writes until 500 are pending and holds its runs `home`, and nothing is dispatched.

**Fix:** step 5: "every mirror that is not `detached` … ; a mirror that detaches during the step
counts as done".

### 8. [MINOR] The disabling `hostlink.autonomy.set` has no place in §5.28, and §5.33.10 gives another order than step 3

**Where:** L24b §5.33.10 ("the reconcile …, `hostlink.autonomy.set({ enabled: false })`,
`hostlink.vault.delete` of every ref"), §5.28 step 2 ("for an autonomous host
`hostlink.autonomy.set`") and step 3 ("Owed `hostlink.vault.delete`, then … reconcile"), §3.2
(`autonomy.set`: "owed while the desktop state differs").

**Problem:** §5.28 is "the one statement of the reconnect order", yet after the opt-out the host is
no longer "an autonomous host" and the owed `enabled: false` appears in no step. If it is sent in
step 2, the host loses its vault and key before the reconcile removed the installs, and what the
host does with installs it still holds on `enabled: false` is not defined (their intake could be
lost).

**Fix:** §5.28 step 3 gains its last item: "when autonomy was turned off: after the reconcile
reported every install `removed`, `tombstoned` or `unknown`, `hostlink.autonomy.set({ enabled:
false })`, then the vault deletes"; step 2 sends `autonomy.set` only with `enabled: true`. §5.33.10
links to it. The host refuses `enabled: false` while it holds an install that is not removed.

### 9. [MINOR] Committed spend is counted once per `host_runs` row, so a worker tree reserves its root's cap several times

**Where:** L24b §5.17 "Committed spend" ("While a host run is non-terminal, for each desktop budget
it counts against, the desktop adds `max(0, cap sent for that budget − the run's mirrored spend so
far)`"), §5.32 ("`budget` inheriting the caller root's caps (the host's L09 counts the worker tree
against the root's run cap)"), §2.4 (`run_cap_micro_usd` NOT NULL for every kind), §5.33.7
(envelope "counted as committed spend").

**Problem:** A root with two workers reserves three times one cap; an autonomous run reserves its
run cap on top of the envelope that already covers it. The error is on the safe side but holds
unrelated runs `budget`. The value of `run_cap_micro_usd` for rows the header feed creates (`sub`,
host-decided `worker`, `autonomous`) is not stated.

**Fix:** §5.17: committed spend is computed per root: `max(0, root cap − mirrored spend of the
root's whole tree)`; `worker` and `sub` rows contribute spend only; `autonomous` rows contribute
spend only, the envelope being their reservation. §2.4: rows created by the header feed store 0 in
`run_cap_micro_usd`.

### 10. [MINOR] Vault fill: a delivery whose acknowledgement is lost, and `expiresAt` on two clocks

**Where:** L24b §5.19 ("stores `filled_sent` only once the `hostlink.runs.credentials` delivery was
acknowledged; an approved fill whose values could not be delivered is stored as … `denied`"), §5.20
step 4 ("`expiresAt` = now + 30 s"; "The host fills, keeps the values in memory …").

**Problem:** If the host received the values and the acknowledgement was lost, the desktop stores
`denied` while the host holds a live password. Whether the host fills on receiving the credential
or on the `filled_sent` answer is not stated; in the first case the model is told "denied" for a
field that was filled. `expiresAt` is the desktop's clock, checked by the host's.

**Fix:** §5.20: the host fills only when the `filled_sent` answer for that `fillCallId` arrives and
zeroes an unused value 30 s after **receiving** it; the credential carries `ttlMs: 30000`, not an
absolute time. AC 87 gains: values delivered, acknowledgement lost → the field is not filled and the
value is zeroed.

### 11. [MINOR] Runs paused by a lease expiry have no stated way back

**Where:** L24b §5.33.8 ("the host stops firing that install and pauses its runs (reason
`offline_limit`) … the next reconcile renews it"), §5.26 ("They resume only when the user resumes
them on the desktop"), §4.8 rule 2 ("clears them on the host").

**Problem:** After the renewing reconcile the install fires again, but whether its paused unattended
runs resume on their own or wait for the user is not said; §5.26's sentence was written for the
offline limit, from which these runs are exempt.

**Fix:** §5.33.8: "runs paused by `lease_expired` stay `paused` and are listed in `hello`'s
`offlinePausedRunIds`; the user resumes or stops them on the desktop (L18's missed-run policy does
not restart them)". Extend AC 59.

### 12. [MINOR] Windows tier 2: no stated channel for secret environment values of a detached command, and the boot service names a helper tier 2 does not have

**Where:** L24b §5.30 ("secrets resolved per command — only on stdin and in the child's
environment"; tier-2 `exec`: "a PowerShell wrapper started detached as a one-shot scheduled task"),
§7 ("never argv or files"), §5.33.5 Windows row ("scheduled task … running `koda-winsup detach` of
the core"), §5.30 "Remote-core on Windows" (tier 2: "a scheduled task … running `node.exe`"); AC 9
(POSIX only), ACs 50 and 81.

**Problem:** A scheduled task inherits neither the bootstrap's stdin nor its environment; the only
obvious carriers are the task's arguments (stored in the task definition) or a file, both forbidden.
No Windows AC checks a canary. The boot-service row cannot be installed on a tier-2 host as written.

**Fix:** §5.30: "tier 2: the task's action carries only the `prc_id`; the wrapper reads its script
and environment once from the named pipe `\\.\pipe\koda-<ns>-<prc_id>` (DACL: the SSH user only)
served by the bootstrap process, so no secret is in the task definition, an argv or a file". §5.33.5
Windows row: "`koda-winsup detach` (tier 1) or `node.exe` directly (tier 2)". AC 81 gains the
canary check of AC 9 (task XML, process command lines, files under `%USERPROFILE%\.koda\`).

### 13. [MINOR] The picker string "Plan mode only: forwarding is off" asserts what R72 replaced

**Where:** L24b §9 row "New conversation / task / worktree dialogs" ("or 'Plan mode only:
forwarding is off on mac-mini' (§5.31)"); §5.31 item 9; R72 ("never 'plan only'").

**Fix:** §9: "'Limited on mac-mini: forwarding is off' with the modes L05 offers for that runtime
(`claude-cli`: `plan`, or `full-access` behind its acknowledgement; `codex` and ACP: `ask` and
`auto-edit`), §5.31 item 9".

### 14. [MINOR] Wording that leaves a case open or contradicts a neighbour

**Where and fix (L24b unless noted):**

- §5.18 and §5.27 rule 3 accept an approval copy for "a `host_runs` root or a mirrored sub-agent of
  one"; §5.33.9 proxies approvals of autonomous runs and §5.32 workers have approvals too. Write
  "any `host_runs` row of this host".
- §3.2 closing paragraph and §5.19: a **replayed** call refused by the §3.2 check (for example a
  root in `tombstoned`, which ran briefly before its stop arrived, §4.6 rule 4) is neither "failed
  with a payload" nor retryable. State: the host stores it `failed` with `rpc.forbidden`, no
  needs-you item is raised, and the audit row names the `callId`; "never dropped" is scoped to calls
  that pass the check.
- §5.19 last bullet: a `home.*` command that reaches its 30 s timeout while the link stays up is not
  covered by the in-flight rule. Add "a timeout is treated like a link drop for that call: same
  `callId`, deferred or repeated".
- §5.19 "a live call once its calling run's `host_runs` row has been `ended` for 30 days" and §2.4
  delete that row at the same moment. Write "pruned in the transaction that deletes its `host_runs`
  row".
- §6 row "Automation install cannot reach the host": "occurrences held, not lost" is true while
  waiting but not after "Run on this computer instead" with `install_sent_at` set (R88: never caught
  up). Add "after a take-over they are not caught up (§4.8 ³)".

### 15. [MINOR] Guarantees with no acceptance criterion

**Where:** L24b §10.

**Fix:** add criteria for: the kill switch engaged under a frozen link stops every host run through
`system.v1.stopRuns` (R90, §5.26); `hosts.resolveDeferred` from a device without the `approve` scope
is refused and "Apply now" from one with it re-asks where L09 requires the desktop (§3.1); the
host's `home.*` cap of 10 concurrent calls per run (§5.19); `hostlink.runs.budget` re-sent on
reconnect while the run is held `budget` (§5.17, §5.28 step 8); `resetNamespace` (§5.22: new
namespace, old mirrors detached, the first desktop's namespace untouched); turning autonomy off
while unreachable (§5.33.10: `HostOwedView` lists the owed items and the next link applies them in
the order of finding 8); plus the criteria named in findings 1–6.
