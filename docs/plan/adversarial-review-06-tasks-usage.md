# Adversarial review 06 — tasks, channels, usage, status bar, inbox (L17, L19, L21, L22, L25)

## Coverage

Read in full, every line including data model, failure tables, UI mapping, acceptance criteria and
§11: L17, L19, L21, L22, L25. Also read in full: L00, RECONCILIATION rows R58–R90 (Round 6, its
closing decisions and Round 7), `adversarial-review-05-work.md`, and finding 1 of
`adversarial-review-05-edge.md`.

Seams checked by targeted reads only (not whole documents): L24b §3.1 ports, §4.8 rule 2, §4.9
table, §5.16 run-header and pull rules, §5.17, §5.19 deferred `delegate` paragraph, §5.28 steps
3–6, §5.32 link-down paragraph, §5.33.8; L06 §5.4 limits and slot lending; L09 §5.6.3 and §5.13
(greps); L18 §2.6 rows for `task.*`, `worker.*`, `usage.*`, `budget.*`, `run.held`, `sync_job.*`;
L10 `task_limit`; L16 account removal. Nothing outside those passages is vouched for.

## Verdict

No blocker. The five documents are implementable as written, and the review-05 fixes in this slice
are all present and consistent with their ACs. Four defects need a decision. Three of them sit on
the seam between the task outbox and the needs-you projection, or inside the projection itself: a
held push can leave `awaiting-user` without the event that removes its needs-you row; runs held
for credentials, runtime or storage count as "needs you" but have no inbox item, so they raise no
notification and cannot escalate; and `tasks.resolveConflict` releases held text from a paired
device without the approval that `tasks.resolvePush` requires. The fourth is a dispatch deadlock
when a delegation chain returns to an agent whose slots are held by a blocked ancestor. The rest
are missing state-machine rows, two contradictions between a table and its prose, and missing ACs.
Every fix keeps the capability and adds none (R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 4     |
| MINOR    | 13    |

## Review 05 closure

Checked against the current text. All seven are closed; none regressed.

| Finding                    | Status | Where                                                                                     |
| -------------------------- | ------ | ----------------------------------------------------------------------------------------- |
| work5#2                    | closed | L17 §2.1, §5.13 table and bold rule, AC 54; L09 §5.6.3 restates it                        |
| work5#7                    | closed | L17 §4.6 two `awaiting-user` + upstream rows, AC 55 (residual gaps: findings 1 and 5)     |
| work5#8                    | closed | L17 §4.6 second row, AC 56 (does not hold for Jira descriptions: finding 7)               |
| work5#9                    | closed | L17 §4.6 comment rows and closing paragraph, AC 57 (stale enum value: finding 8)          |
| work5#12                   | closed | L19 §5.4 replay table row 3, AC 28                                                        |
| work5#13                   | closed | L17 §3.4 "Host runs", AC 58                                                               |
| edge5#1 (L21 §5.12 rule 2) | closed | L21 §5.12 rule 2 and AC 27; L24b §2.8 keeps the removed row until the pulls have finished |

## Findings

### 1. [MAJOR] A held push can leave `awaiting-user` without `task.push_resolved`, so its needs-you row and undismissable inbox item stay forever

**Where:** L17 §4.6 rows "`awaiting-user` | upstream changed, title or description → `conflict`",
"`awaiting-user` | upstream changed, auto-resolvable … `dropped`", "any non-final | link removed or
`two_way` turned off → `dropped`", "`awaiting-user` | `tasks.resolvePush { push }` → `pending`";
L17 §3.5 `task.push_resolved`; L25 §5.13 ("from the first `task.push_pending` until
`task.push_resolved` leaves the task with no `awaiting-user` row"); L25 §4.1 ("A pending `decision`
cannot be marked read … while its `needs_you_key` is pending"); L17 §3.5 `HeldPushSource`.

**Problem:** L25 removes the `push:<tsk_id>` row only on `task.push_resolved`. L17 names that event
on three transitions only: discard, the 30-day expiry, and `replaced`. Four other transitions take
a row out of `awaiting-user` and name no event, or a different one:

- held description, upstream text changes → `conflict`, emitting `task.sync_conflict`;
- held state, upstream changed later → `dropped`, hold deleted, no event named;
- link removed or two-way turned off → `dropped`, no event named;
- `resolvePush { push }` → `pending`, no event named (AC 43 and L25 AC 29 assume the row goes).

Scenario: a tainted run edits the description of a two-way task. One `push:<tsk_id>` row and one
`task-push` decision item exist. Someone edits the description in Linear. The outbox row becomes
`conflict`. The task now has no `awaiting-user` row, `HeldPushSource` returns nothing for it, but
no `task.push_resolved` was emitted. The needs-you count, the badge and the status bar stay at 1,
the row escalates to paired devices, and the inbox item cannot be marked read. A rebuild would
drop the row, so the live projection and the rebuilt one disagree.

**Fix:** L17 §4.6, one sentence under the table: "Every transition that takes a row out of
`awaiting-user` emits `task.push_resolved`: `pushed` on `resolvePush { push }`, `discarded` on
discard, expiry, link removal and two-way off, `replaced` on a newer write, on an upstream value
applied, and on the move to `conflict`." L25 §5.13: on each `task.push_resolved` the consumer
re-reads `HeldPushSource` for that task and removes the row when the count is 0. Add an AC in L17:
a held description whose upstream text changes leaves no `push:<tsk_id>` row.

### 2. [MAJOR] Runs held for `credentials`, `runtime-unavailable` or `storage` are needs-you rows with no inbox item

**Where:** L25 §5.13 table priorities 6–7; L25 §5.2 (no row for `run.held`); L25 §4.1 row "unread
(`failed`, held) | the run leaves the hold → read"; L25 §5.4 ("needs-you = items whose
`needs_you_key` is in the projection"); §5.7 (`inbox.counts.needsYou` = `needsYou.count.count` +
unread reviews); §5.11 ("the row's inbox item is unread and not answered",
`RemotePush.push({ itemId, … })`); L18 §2.6 `run.held` consumers "needs-you, inbox, activity".

**Problem:** The projection creates `run:<run_id>` rows for runs held with `credentials`,
`runtime-unavailable` and `storage`. §5.2 maps no event to an inbox item for them: the only
neighbours are `provider.credential_failed` (per provider, key `provider:<prv>`) and
`budget.exceeded` (per scope, key `budget:<scope>`, so one item stands for every run held on that
budget). L18's catalogue and §4.1 both assume a held-run item exists. As written:

- no OS notification is raised for such a run, because notifications are created per inbox item;
- escalation is undefined, because its last condition and its push payload need an item;
- the inbox "Needs you" filter lists fewer items than `inbox.counts.needsYou` reports;
- for `budget`, N held runs give N needs-you rows but one item, whose `needs_you_key` holds one.

An unattended run that stops overnight because a token expired is in the count but never reaches
the user's phone. That contradicts L00 principle 5.

**Fix:** L25 §5.2, add a row: `run.held` with reason `credentials`, `runtime-unavailable`,
`storage` or `budget` → `failed` / variant `held`, title key `inbox.run_held.<reason>`
`{ agent }`, coalesce key `failed:<run>`, deep link `/chat/<cnv>`, `needs_you_key = run:<run_id>`.
§5.2.1: variant `held` → Open, Stop (`runs.stop`). State that the per-scope `budget.exceeded` item
is a summary with no `needs_you_key`. §5.11: a row without an item does not exist after this
change, so the condition stands. Add the row to AC 21 and an AC that a run held with `credentials`
escalates.

### 3. [MAJOR] `tasks.resolveConflict { keep: 'koda' }` releases a held value from a device without approval

**Where:** L17 §3.2: `tasks.resolvePush` rule A (`remote-with-approval`), `tasks.resolveConflict`
rule R; §4.6 row "`conflict` | `tasks.resolveConflict` keep `koda` → `pending` …; a hold of the
field is deleted (the user chose to send that text)"; §4.6 row "`awaiting-user` | upstream
changed, title or description → `conflict` with the hold kept"; §7 ("the hold belongs to the value
… text written by a tainted run … wait for the user").

**Problem:** Releasing held text is `remote-with-approval`. The work5#7 fix added a second way to
release the same text, and that command is `remote-allowed`.

Scenario: a tainted run writes an injected description on a two-way Jira task; it is held. The
upstream description then changes (anyone with access to the project can cause that, including
the author of the injected issue). The row moves to `conflict` with the hold kept. "Push mine" from
a paired device now deletes the hold and posts the tainted text as the user, with no desktop
approval. The same call on the row one state earlier would have required one.

**Fix:** L17 §3.2: `tasks.resolveConflict` declares `accessFor` (L00 §4.2): `remote-with-approval`
when `keep = 'koda'` and a `task_field_holds` row exists for the field, `remote-allowed`
otherwise. Add to AC 55: "Push mine" from a `device:` principal on that row needs approval.

### 4. [MAJOR] Slot lending is not transitive, so a delegation that returns to a blocked ancestor's agent deadlocks

**Where:** L19 §5.3 "Slot lending" ("when the child runs as the same agent, the caller's
`taskLimit` slot … A child for a different agent still needs a free slot of that agent's
`taskLimit`. With depth ≤ 2 and lending, two depth-1 workers that each delegate can always make
progress"); L06 §5.4 (same rule; "Only `running` holds a slot"); L19 §5.4 (`delegate { agent_id }`
may name any member); L19 §6 "Limit queue starvation"; AC 21 (same-agent case only).

**Problem:** A run blocked on `delegate` is `running` and keeps its own `taskLimit` slot. It lends
that slot only to a direct child of the same agent.

Scenario: agent B has `taskLimit = 1` (allowed range 1–8). B's run calls `delegate { agent_id: A }`.
A's worker (depth 1) calls `delegate { agent_id: B }`, which §5.4 allows because B is a member. The
depth-2 worker needs a B slot. B's only slot is held by the root, which waits on A, which waits on
the new worker. The worker is `held(agent-busy)` until the 24-hour cancellation. At the default
limit of 2 the same happens with two such trees, or one tree plus any other B run that is itself
blocked on a delegate.

**Fix:** L19 §5.3 and L06 §5.4: lending follows the chain of blocked callers. "A child is
dispatched against the `taskLimit` slot of the nearest ancestor run of the same agent that is
blocked on this child's branch (`lender_run_id` names that ancestor for the agent slot)." Add an AC
beside AC 21: with `taskLimit = 1`, B → A → B completes and no run stays `held`.

### 5. [MINOR] L17 §4.6 still lacks rows for several (state, event) pairs, and §5.10.5 contradicts the table on discard

**Where:** L17 §4.6 table; §5.10.5 "The hold ends only when the user sends or discards at the task
… Discarding keeps the Koda value and its hold"; §5.10.7 first bullet.

**Problem:**

- `sending` + a newer Koda write to the same field: no row. "One non-final row per
  `(task_id, field)`" cannot hold while a call is in flight.
- `sending` + vendor error: the error rows start from `pending`, but the row is `sending` when the
  vendor answers.
- `conflict` + the upstream field changes again, and `conflict` + upstream equal to `value_hash`:
  no row (the first row covers `pending`·`sending` only).
- `pending` kept 30 days while the link is `disconnected`, then `dropped` with a notice: stated in
  §5.10.7, absent from the table, and no event is named.
- `conflict` (hold kept) + keep `upstream`: the row is `dropped` but nothing says what happens to
  the hold. The field now holds upstream's text, yet every later write to it is held.
- §5.10.5 says in one sentence that discarding ends the hold and in the next that it keeps it. The
  table keeps it.

**Fix:** L17 §4.6, add rows: "`sending` | newer Koda write → the new row waits `pending` behind
the in-flight one (the one exception to one row per field); decided after the in-flight row
ends"; make the three vendor-error rows start from "`pending`·`sending`"; "`conflict` | upstream
changes again → stays `conflict`, upstream value applied"; add `conflict` to the first row;
"`pending` | link `disconnected` for 30 days → `dropped`, `task.push_resolved` (`expired`)"; in
the keep-`upstream` row add "a hold of the field is deleted (§5.10.4 step 2)". In §5.10.5 delete
"or discards" from the first sentence.

### 6. [MINOR] Account removal: the foreign key deletes the link that §4.5 says becomes `disconnected`

**Where:** L17 §2.2.1 `account_id` "FK `integration_accounts.id` ON DELETE CASCADE"; §2.2
`task_sync_outbox.link_id` FK CASCADE; §4.5 row "`active` | account expired, errored or removed →
`disconnected`"; §5.10.7 "Account expired, errored or removed … outbox rows stay `pending` (kept
30 days, then `dropped` with an inbox notice)"; L16 (removal deletes the account row).

**Problem:** On removal the cascade deletes the link and, through it, every outbox row. The
`disconnected` state, the 30-day retention and the notice cannot happen, and unpushed Koda changes
disappear without a `dropped` record. A removed account also cannot reconnect: a new sign-in is a
new `acc_` id.

**Fix:** L17 §4.5 and §5.10.7: split the row. Expired or errored → `disconnected`, as written.
Removed → the effect of `taskSources.remove`, applied by the `task-sync` consumer on
`integration.account_removed` before the row goes: tasks unlinked, outbox rows `dropped`,
`task_source.changed`, one inbox notice naming how many changes were not sent.

### 7. [MINOR] Hash equality cannot hold for a Jira description, so the work5#8 row and the post-push agreement do not apply to it

**Where:** L17 §5.10.3 description row ("Markdown → ADF; the drawer says the conversion is lossy
for Jira"; inbound "ADF converted to Markdown"); §4.6 second row ("upstream field's hash equal to
the row's `value_hash`"); §5.10.5 ("step 2 is applied to that snapshot with the pushed field as
agreed"); §2.1 `external_hashes`.

**Problem:** The document never says which form of a description is hashed. Koda's `value_hash` is
of its Markdown; the upstream hash is of ADF converted back to Markdown. After a lossy round trip
the two differ. Then:

- a lost answer on a Jira description push is retried, the pre-push read finds a hash equal to
  neither `base_hash` nor `value_hash`, and the row becomes a false `conflict` (the case work5#8
  closed for other fields);
- after an accepted push, depending on which hash is stored as agreed, the next poll either
  replaces Koda's Markdown with the round-tripped text or sees nothing. The text does not say
  which.

**Fix:** L17 §5.10.3, description row: "Hashes of a Jira description are taken over the canonical
form `adfToMarkdown(markdownToAdf(text))` on both sides, so a pushed value and its read-back hash
equal." §5.10.5: "after an accepted push `external_hashes[field]` is the hash of the value read
back; Koda keeps its own Markdown." Extend AC 56 with a Jira description.

### 8. [MINOR] Outbox details left undefined: comment `push_state` values, the 1,000-row limit, and "Edit and send"

**Where:** L17 §2.2 `task_events.push_state` (`koda-only·pending·awaiting-user·sending·sent·
conflict`); §4.6 closing paragraph ("`conflict` is never a comment state"); §2.2
`task_sync_outbox` "max 1,000 per link"; §3.2 `tasks.resolvePush { edited? }`; §5.10.5.

**Problem:** `push_state` describes a comment, lists `conflict`, which a comment never has, and
has no value for a discarded comment. Nothing says what a Koda write does when the link already
has 1,000 outbox rows: the write applies in Koda and then either fails or silently never syncs.
`edited` gives the value to send, but the text does not say whether the Koda field takes it too;
if not, Koda and upstream differ at once and the next poll overwrites Koda.

**Fix:** L17 §2.2: `push_state` = `koda-only·pending·awaiting-user·sending·sent·discarded`. Same
table: "at 1,000 non-final rows the link pauses pushes of new writes: the write applies in Koda,
gets no row, the task shows the `pending` chip and `task-sync:<tsl_id>` is `failing` with
`tasks.outbox_full`; the first sync after rows drain compares hashes and queues what differs."
§5.10.5: "an edited value replaces the Koda field value in the same transaction (a user write)".

### 9. [MINOR] L17 §4.3 leaves three assignment situations without a row

**Where:** L17 §4.3 table and "One active linked run per task at a time"; §5.4; §5.11.

**Problem:**

- `routing` has rows only for the routing run's own outcomes. A user assigning an agent, moving
  the task to a `cancelled` state, or calling `tasks.stop` while the lead's run is active has no
  row; `'lead'` on an already assigned task has none either.
- After the running agent hands the task to B, the task is "running until A's run ends" with B as
  assignee. A user comment then is "queued as input to the assignee's task conversation", which
  starts B's run while A's is active: two linked runs.
- `tasks.stop` on a run that waits on an approval leaves the task in the needs-you state with
  nothing pending; §5.4 returns it only on `run.resumed` or an answer.

**Fix:** L17 §4.3, add rows: "`routing` | user assigns an agent, unassigns, stops, or moves to
`cancelled` → the routing run is cancelled, then the row for that event from `unassigned`";
"any assigned | assign `'lead'` → as unassign, then routing"; "`running` (handed to B) | user
comment → stored and queued for B; B's run starts when A's ends". §5.4: "a linked run that ends
while the task is in needs-you because of its wait returns the task to `pre_wait_state_id`".

### 10. [MINOR] The lead follow-up run has no stored marker, so "exactly one" is not guaranteed across a restart or a second round

**Where:** L19 §2.2 `channel_requests` columns; §4.2 row 3; §5.2 ("the Core queues one lead
follow-up run … Its output closes the request"); §6 "Core restart … `workers.state` is recomputed
from run states at boot"; AC 7.

**Problem:** The condition "all workers with `synthesize = 1` final" stays true after the
follow-up was queued and after it ended. No column records that it was queued. A crash between a
worker's final transition and the queueing, or the recompute at boot, gives zero or two follow-up
runs. The text also does not say whether a follow-up that calls `channel_assign` again (the
8-assignment limit allows it) gets another follow-up.

**Fix:** L19 §2.2: add `followup_run_id` TEXT null and `followup_round` INTEGER default 0. §5.2:
"the follow-up is queued in the transaction that makes the last `synthesize` worker of the round
final, and only when `followup_run_id` is null or that run is terminal and newer `synthesize`
workers exist; each round gets one." Extend AC 7 with a Core kill between the last worker's end
and the follow-up.

### 11. [MINOR] Worker lifecycle and deferred-call gaps in L19

**Where:** L19 §4.1 table and closing sentence; §3.3 `delegate`; §5.4 replay table and "`channel_*`
| deferred the same way"; L24b §4.9 table, §5.32 last paragraph.

**Problem:**

- §4.1 has no row for `queued` or `waiting` + run `failed`, nor for a worker run that becomes
  `held` (budget, credentials).
- "A run `completed` without `channel_result` … posts the final message in the channel" does not
  exclude `delegate` workers, whose result is the caller's tool result. Read literally, the result
  is delivered twice, and for a `delegate` in a DM there is no channel.
- The replay table covers `delegate` only. A deferred `channel_assign`, `channel_transfer`,
  `channel_reply`, `channel_result` or `channel_cancel` whose caller has ended has no rule;
  `channel_transfer` "ends the lead's run", which already ended.
- "Run it now" is reached when no root cap is left, and the text does not say which budget the
  user-started worker runs under.
- A caller that continued without `wait` and is `running` at replay gets an ordinary worker; if
  the caller ends a minute later, L24b §4.9 stops that worker. Had the replay come two minutes
  later the same call would have run to completion as a detached worker.

**Fix:** L19 §4.1: add "`queued`·`waiting` | run `failed` → `failed`" and "`running` | run `held`
→ `waiting` (`update`)"; change the closing sentence to "a `channel_assign` or `mention` worker
posts …; a `delegate` worker's final message is only the caller's tool result". §5.4, under the
replay table: "A deferred `channel_assign` or `channel_cancel` is applied as a live one whatever
the caller's state (a lead's run may end before its workers). A deferred `channel_reply` or
`channel_result` posts the message once. A deferred `channel_transfer` whose caller ended starts
the target as the request's responder. A worker started for a caller that did not wait is
recorded `detached = 1` at replay, so the caller ending later does not stop it. `Run it now`
starts a new root budget (L09 §5.13) for the answering user."

### 12. [MINOR] `usage_hourly` is "kept forever" but every rebuild and the nightly drift check recompute it from raw rows that retention deleted

**Where:** L21 §2.3 ("projection; rebuildable from `usage_events`"); §5.7 ("`usage_hourly` is kept
forever"); §5.6 (time-zone change "rebuilds `usage_hourly`"); §5.10 invariant 6; §6 "Projection
drift detected (invariant 6 run nightly at idle) → rebuild `usage_hourly`".

**Problem:** Once the first raw rows pass 400 days, a from-scratch rebuild no longer equals the
maintained table. The nightly check then reports drift every night and the rebuild deletes every
hourly row older than the retention cut-off, as does any time-zone change. "Kept forever" is false
from day 401. No report reads that far back today (ranges end at 90 days plus the previous
period), so the loss is silent rather than visible.

**Fix:** L21 §5.7: "`usage_hourly` rows whose bucket is older than the raw retention cut-off are
frozen: the drift check, the from-scratch rebuild and the time-zone rebuild cover buckets at or
after the cut-off only; frozen rows keep the zone they were written in." Invariant 6 gets the
same bound.

### 13. [MINOR] Mirrored rows share the `idempotency_key` namespace with local rows

**Where:** L21 §2.1 `idempotency_key` "`UNIQUE` — a replayed write is ignored"; §5.12 rule 1
(validation covers fact columns and id shape), rule 4 ("`INSERT … ON CONFLICT(id) DO NOTHING` (and
the `idempotency_key` uniqueness)"); §7 ("A host cannot add spend to local runs"); L24b §5.17
("inserts each row with the same `id` and `idempotency_key`").

**Problem:** The host supplies the key, and nothing checks that it belongs to the row's own run.
A local `record` whose key already exists is "ignored" as a replay. A host row that carries a key
of a local run it knows (the root or the caller of its worker) therefore makes the later local
call go unrecorded, which lowers `spend` for a local run. How guessable the `<step>` part is
depends on L06 and was not verified here; the rule should not depend on it. Rule 4 is also
incomplete: `ON CONFLICT(id)` does not catch a key collision under a different id, which raises
instead of being ignored.

**Fix:** L21 §5.12 rule 3: "the stored key of a mirrored row is `host:<hst_id>:<key>`", and rule
1: "a row whose key's first segment is not its own `run_id` is rejected `usage.mirror_invalid`".
Rule 4: "`ON CONFLICT DO NOTHING` on both unique columns".

### 14. [MINOR] Small honesty and naming gaps in L21

**Where:** L21 §5.9.2; §5.5; §3 "Domain events"; §5.1 row `sub-agent`; L19 §5.1, §5.8.

**Problem:**

- §5.9.2 gives `billedUsd` = `billed / 1e6` with no null rule. A bucket whose only API rows are
  unpriced plots as $0, while totals and breakdowns for the same rows say unknown (§5.3).
- §5.5: `rate_c` divides by `min(7, elapsedDays)` with today as a fraction. Five minutes into the
  month one $1 call projects to several thousand dollars; at 00:00 the divisor is 0.
- §3 says which events L21 emits and omits `usage.mirror_flagged`, which §5.12 emits and L18 §2.6
  lists as L21's.
- L19 §5.8 records every worker call as `sub-agent`, and L19 §5.1 makes a member answering a
  user's `@mention` a worker (origin `mention`). L21 §5.1 describes `chat` as "each step of an
  agent run in a conversation … or channel". The same call fits both rows.

**Fix:** L21 §5.9.2: "each point applies the null rule of §5.9 per bucket". §5.5: "the divisor is
at least 1 day; while less than one local day of the month has elapsed, `projected_c` is `null`
(shown as 'not enough data')". §3: add `usage.mirror_flagged { hostId, runId, usageEventId,
reason }` to the persisted events. L19 §5.8: "workers of origin `mention` are recorded as `chat`
with `parent_run_id` null".

### 15. [MINOR] L22: two fields for one lease, undefined values, and numbers with no AC

**Where:** L22 §3.1 `autonomousHosts.offlineLimitAt` and `leaseEndsAt`; §5.8 table and the
paragraph under it; R83; L24b §5.33.8; §3.1 `syncDetail.lastSuccessAt`; §3.2 (device nulls); §7;
§5.1 `todayCostUsd`; L21 §5.12 last paragraph; §10.

**Problem:**

- `offlineLimitAt` (last link + days) and `leaseEndsAt` (last reconcile + days) describe the one
  per-host lease of R83 from two base times that can differ by up to a day. The host stops by its
  last reconcile, so `likely-stopped-offline-limit` can be shown before or after the real stop.
- A host can be both past the limit and envelope-paused; the `state` precedence is not given.
- `syncDetail.lastSuccessAt` has no definition (oldest or newest job).
- Devices get `ports`, `processes` and `memoryBytes` as `null`, but `cpuPercent` is not listed,
  while §7 says they never receive process metrics.
- While an autonomous host is unlinked, its spend is not in the ledger yet (L21 §5.12), and the
  Today item shows a figure with no sign that part of today is outstanding.
- No AC covers `terminals`, `hostsOnline`/`hostsTotal`, `notificationsUnread`, `remote`,
  `syncDetail`, `paused-envelope` or the stale rule of §4.1.

**Fix:** L22 §3.1 and §5.8: remove `offlineLimitAt`; derive `likely-stopped-offline-limit` from
`leaseEndsAt`; state the precedence `linked` > `paused-envelope` > `likely-stopped-offline-limit` >
`running-on-its-own`. §3.1: "`syncDetail.lastSuccessAt` = the oldest `last_success_at` among jobs,
`null` when any job never succeeded". §3.2: add `cpuPercent` to the device nulls. §9 `TodayPopover`:
"when any `autonomousHosts` entry is not `linked`, a line 'does not include work on <host> since
<lastSyncAt>'" (existing fields only). §10: one AC per field listed above; update AC 25.

### 16. [MINOR] Inbox items with no resolving transition, and three ways to get duplicates

**Where:** L25 §4.1 table; §5.2 rows `rule.pending_confirmation`, `task.push_pending`,
`host.deferred_needs_user`, `worker.deferred_waiting`, `run.interrupted`, "`run.failed`,
`worker.failed` at depth 1"; §5.5; §2.4; L24b §3.1 `DeferredWriteSource`; AC 9, AC 31.

**Problem:**

- §4.1 resolves a `decision` item only on an approval answer, an input answer, a run end or an
  approval expiry. A `task-push`, `deferred-write`, `deferred-worker` or `rule_pending` item has
  no transition: after "Send all", "Discard", "Run it now" or `guardrails.confirmRule` it stays
  unread in `all`. The `interrupted` item is not a hold, so the "(`failed`, held)" row does not
  mark it read after Resume.
- A pending decision can be snoozed, and a snoozed item does not coalesce (§5.5). A second
  `task.push_pending` for the task then inserts a second decision item for the one
  `push:<tsk_id>` row.
- A failing depth-1 worker emits both `run.failed` and `worker.failed`. The row lists both events,
  and their conversations differ (worker conversation and parent), so the keys differ and two
  items appear unless one event is skipped. The text does not say which.
- The rebuild does not say where `pending_since` and `inbox_item_id` come from, and
  `DeferredWriteSource` is defined as rows with `outcome = 'needs_user'`; whether a waiting
  deferred `delegate` has that outcome is not stated, and AC 31 tests the rebuild for the write
  family only.

**Fix:** L25 §4.1, add rows: "unread (`decision` with `needs_you_key`) | its needs-you row is
removed → read, resolved"; "unread (`decision`, `rule_pending`) | rule confirmed or rejected →
read"; "unread (`failed`, `interrupted`) | run resumed or ended → read". §5.5: "an item whose
`needs_you_key` is pending coalesces while snoozed as well". §5.2: "`run.failed` of a worker run
creates no item; `worker.failed` at depth 1 does, keyed on the parent conversation". §2.4: "a
rebuilt row takes `pending_since` from the run's last state change (or the source's `oldestAt` /
`recordedAt`) and `inbox_item_id` from the item with that `needs_you_key`". L24b §3.1: say that
`DeferredWriteSource` includes waiting deferred `delegate` calls. Extend AC 31 to rebuild the
worker family.

### 17. [MINOR] Guarantees in L17 with no AC, and a stale owner list on the L18 seam

**Where:** L17 §4.5, §5.10.7, §7, §10; L18 §2.6 row `sync_job.changed`; L22 §5.6.

**Problem:** These L17 statements have no test:

- link pauses `scope_missing` and `schema` (§4.5);
- `tasks.unlinkExternal` and `taskSources.remove` leave tasks with history and drop outbox rows;
- a held push expiring after 30 days (AC 51 covers `conflict` only);
- "a write to any other upstream resource is refused at the outbox (`linkId` scope check)" (§7);
- `push_agent_text` not lifting `other_issue` or `agent_comment`;
- the `task-sync:<tsl_id>` job states of §5.10.5.

L18 §2.6 names the `sync_job.changed` row owners as "L13, L18, L20, L24b"; L22 §5.6 also lists L17
(`task-sync`) and L04 (`catalogue`).

**Fix:** L17 §10: add one AC per item above. L18 §2.6: change the owner list to "L04, L13, L17,
L18, L20, L24b".
