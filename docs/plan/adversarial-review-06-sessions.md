# Adversarial review 06 — sessions slice (L06, L07)

Coverage: L06-sessions-runs.md and L07-context-compaction.md read in full, every section and every
acceptance criterion (L06 §10 #1–65, L07 §10 #1–36). Seam checks only: L09 §4.1, §5.6.1, §5.8.1,
§5.8.2, §5.16, §5.18; L08 §4.1 and the `executor = runtime` paragraph; L05 §2.3 (`cwd`), §5.9 matrix,
the failure table row `runtime.process_exited` and "Restart and recovery"; L18 §5.8 and §5.14 rules
1–4; L24b §4.6; L10 §5.5 (output folder); RECONCILIATION R76, R77, R80, R90. Not read: the rest of
those documents. Greps over the whole of `docs/spec/logic` were run for every rule cited in a MAJOR
(`superseded`, `queue_state` / `paused_after_failure` / `queue.continue`, `preimage`,
`external-instruction` / `instruction_source` in L05, L08, L11, L12, L14, L24b).

## Verdict

No BLOCKER. Four MAJOR, so this slice does not close yet. The run table of L06 §4.1 is now complete
for the kill switch (core5#3 holds, criterion 65 covers it), and crash recovery never re-executes a
call on its own. The remaining defects are at the edges of three guarantees: the "Did this happen?"
confirmation can be dismissed by a steer; the queue pause after a failed run has no exit for runs
that are not started by `sessions.send`, which stops an automation or a bridge thread for good after
one failure; the external-instruction rules of L07 §5.1 exist only for the native runtime; and
rewind with file restore has no algorithm and no conflict check outside git. Every fix below aligns
existing text or reuses an existing mechanism; none adds a capability (R85) and none removes one.

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 4     |
| MINOR    | 12    |

## Review 05 closure

| Review 05 item                                              | State in L06 / L07                                                                                                                                                            | Finding |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| core5#3 (kill-switch invariant, expired "Did this happen?") | closed: rows 12c, 13, 19a, 19b, 20, 22, 37, the invariant, §6.1 step 7, §6.2 and criterion 65 agree with L09 §4.1 and §5.16. Two wording leftovers, not a regression          | 5, 16   |
| core5#5 (external-instruction file root), L06 / L07 parts   | closed for native runs (L06 §5.3 rule 8, L07 §5.1, §5.2, criterion 33). Not closed for agents on a CLI runtime: L07 §5.11 and L05 say nothing about external-instruction runs | 3       |
| core5#10 (name drift), L06 part                             | closed: `runtime.full_access_capped` is in L06 §3.4 as a session event                                                                                                        | —       |

## Findings

### 1. [MAJOR] A steer cancels a pending "Did this happen?" approval, and the unknown call can never be answered afterwards

**Where:** L06 §4.1 row 16 ("`running` (open requests closed as `superseded` = deny) or row 10"),
row 6a, §5.3 rule 3 ("Only a steer supersedes the head's pending approvals and inputs"), rule 7
(`runs.promote` turns a queued run into a steer), §6.2 ("Unknown calls are never answered
automatically"), §7 ("Unknown-outcome confirmations cannot be bypassed by any mode"), criterion 7;
L09 §4.1 (`pending` + "new user message in the conversation (steer, L06) — blocking kinds only" →
`cancelled (superseded)`; call denied; "local-desktop, device") and §5.8.1 (`outcome_unknown`:
"Blocks the run: yes", `answerable_by` `local-desktop`); L08 §4.1 (`unknown` has only the three
answer rows).

**Problem:** `outcome_unknown` is a blocking kind, and neither row 16 nor L09's supersede row
excepts it; row 19 and the kill-switch row of L09 do, which shows the exception was written for one
event and missed for the other. Scenario: a `send_email` call hits its timeout, row 6a puts the run
in `waiting_approval` with the "Did this happen?" card. The user (or a paired device, which may not
answer this approval at all) presses ⌘↵ with a new message. As written the approval becomes
`cancelled (superseded)`, the run goes to `running`, and the model is called with a call that is
still `unknown`. L08 has no `unknown` + superseded transition, so the call stays `unknown`; L09 has
Retry only from `expired`, so no approval can ever be raised for it again. The model has no result
for the call and may issue the send again as a new call. That is the bypass §7 rules out, and a
device can trigger it.

**Fix:** (L06 owns it; L09 §4.1 follows.)

1. Row 16: a steer supersedes every pending approval and input of the head **except
   `outcome_unknown`**. While any step of the run is `unknown`, the steer message is persisted at
   once (as today) and the run stays `waiting_approval`; the message is injected when row 9 next
   returns the run to `running`. Same sentence in §5.3 rule 3 and §5.5 "Steer".
2. L09 §4.1: the supersede row reads "blocking kinds except `outcome_unknown`".
3. Criterion 7 gains: a steer during `waiting_approval` on an `outcome_unknown` approval leaves the
   approval `pending`, the call `unknown` and the run `waiting_approval`; no model call is made
   until it is answered.

### 2. [MAJOR] After one failed run, runs that are not started by `sessions.send` never dispatch again

**Where:** L06 §5.3 rule 4 ("the next runs stay `queued` until `queue.continue` or a new
`sessions.send`, which also continues the queue"), §2.1 `conversations.queue_state` (per
conversation), §4.1 row 2 guard (`queue_state = open`); L18 §5.8 ("Each automation or routine has
one hidden run conversation … each run opens a new session in it"), §5.14 rule 2 (bridge
conversation per sender, `unattended = 1`). No other document mentions `queue_state`,
`paused_after_failure` or calls `queue.continue` except L24b's forwarding of the user command.

**Problem:** `queue_state` is a column of the conversation, not of the session, and the only exits
are a user command and `sessions.send`. Internal callers enqueue through the port, not through
`sessions.send`.

- (a) A scheduled automation's run fails once (provider error, `loop_detected`). Its hidden run
  conversation is now `paused_after_failure`. Every later firing opens a new session in the same
  conversation and its run stays `queued` under row 2. The conversation is `hidden = 1`, so no
  "Continue" banner is ever shown. The automation is dead until someone finds the hidden
  conversation by deep link.
- (b) A bridge thread: one failed reply pauses the sender's conversation. The sender's next
  messages queue up to `sender_queue_limit` and are then dropped; the bound agent never answers
  that sender again, and the owner is not told why.

**Fix:** (L06 §5.3 rule 4 and row 2; no new mechanism.) The pause exists so a person decides
whether queued follow-ups still make sense; an unattended run has no such person. State: "`queue_state`
becomes `paused_after_failure` only when the failed run has `unattended = 0`; the failure of an
unattended run leaves the queue `open` (L18's run record and the inbox item of L25 already report
it)." Row 2's guard is unchanged. Add to criterion 10: after a failed automation run, the next
firing of the same automation dispatches; after a failed bridge run, the sender's next message is
answered.

### 3. [MAJOR] External-instruction rules exist only for the native runtime; on a CLI runtime the run keeps the agent's whole output folder (core5#5 partly open)

**Where:** L07 §1 ("what a model sees on every call of a native run"), §5.1 "External-instruction
runs" (omits sections 6, 8, 9; "only file root is the per-conversation folder"), §5.11 ("CLI
runtimes … assemble and compact their own context. Koda contributes instructions, pinned memory,
skills (materialised into the CLI's working root)"), criterion 33 (asserts "the assembled request",
which a CLI run does not have); L05 §2.3 `runtime_sessions.cwd` ("realpath; worktree or agent output
dir"), §5.9 matrix row "Directory scope" (codex "N for reads"; claude-cli "N for Bash side
effects"; acp "N otherwise"); L09 §5.6.1 ("file roots reduced to a per-thread subfolder"; "With the
defaults this makes 'It never sees your private data' true").

**Problem:** Nothing in L05, L07 §5.11 or L09 §5.18 mentions `instruction_source = 'external'`. An
`anyone` agent on `codex` or `claude-cli` receives a Slack message from a stranger. The CLI session
starts with `cwd` = the agent's output dir, reads `AGENTS.md` / `CLAUDE.md` there by itself (section
6 was to be omitted), gets every enabled skill materialised into that root (section 8 was to be
reduced), and its own read tool and shell work in `cwd`: the owner's earlier reports are readable,
with no approval where the matrix says `N`. This is the leak core5#5 closed for native runs.

**Fix:** (L07 §5.11 owns the CLI behaviour; L05 §2.3 and L09 §5.6.1 follow.)

1. L07 §5.11, new row "External-instruction runs": the CLI session of such a run has `cwd` =
   `<outputDir>/external/<cnv_id>/` (L05 `runtime_sessions.cwd`: "worktree, agent output dir, or the
   per-thread folder of an external-instruction run"); L12 materialises only the skills the reply
   needs into it; no project instruction file is copied there; pinned memory is whatever L11's
   provider returns for the run (already empty by default).
2. L09 §5.6.1: for a CLI-runtime agent, the directory-scope guarantee of that folder is the L05 §5.9
   column of the runtime. Where that row is `A` or `N`, `external` is accepted only when the L05
   §5.15 acknowledgement for that runtime and target covers the row (the mechanism R63 already
   uses for `full-access`); otherwise the event is dropped and recorded as for `only-me`. The
   `audience = anyone` dialog shows the row's label.
3. L07 criterion 33 gains a CLI case (fake ACP adapter): `cwd` is the per-thread folder, no skill
   outside the reply set and no project instruction file is present in it.

### 4. [MAJOR] Rewind with `files: 'restore'` outside git has no algorithm and cannot detect a conflict

**Where:** L06 §5.13 item 3 ("Outside git, every Koda file tool records a preimage of each path
before its first write in the run"), item 4 "Restore" (defined only through `C.tree_sha`,
`end_tree_sha`, `changedPaths` and `restoreCheckpoint`, all L20 git operations), §2.6
(`file_preimages`: `checkpoint_id`, `path`, `blob_id`, `mode`), §7 ("never deletes a path neither
checkpoint knows"), criteria 21–22 (git repositories only).

**Problem:** For `checkpoints.kind = 'preimage'` there is no tree. The affected-path set, the order
in which preimages of several runs are applied, and above all the conflict rule are undefined.
`file_preimages` stores what the file was before the run, not what the run left, so "current
content differs from E" cannot be evaluated. Implemented from the text there are two outcomes: the
restore overwrites a file the user edited after the run without `rewind.conflict` (the loss the git
path guards against), or the restore cannot be built. No criterion exercises the preimage path.

**Fix:** (L06 §5.13 and §2.6.)

1. `file_preimages` gains `after_sha256` (hash of the path's content after the run's last write to
   it through a Koda file tool; null when the run deleted it), written by the same file tool.
2. Item 4 gains the preimage case: affected paths = the union of `file_preimages.path` over the
   start checkpoints of the target run and every later run of the session; each path is set to the
   preimage of the **earliest** such checkpoint (deleted when `blob_id` is null); conflict = the
   path's current hash differs from the `after_sha256` of the **latest** such checkpoint
   (`rewind.conflict` unless `force`).
3. Criteria 21–22 gain a non-git fixture: restore returns two files written by two runs to their
   state before the target run; a user edit after the last run yields `rewind.conflict`.

### 5. [MINOR] Missing (state, event) pairs in L06 §4.1

**Where:** L06 §4.1 rows 12, 13, 18, 20, 23, 35, 36, the sentence "Any other (state, event) pair
returns `run.invalid_transition`", the kill-switch invariant; L09 §5.8.2 item 6; L05 failure table
(`runtime.process_exited`: "yes (once) … else fail the run").

**Problem:**

- (a) A native run paused with `resume_to = waiting_approval` (row 18) whose `tool` approval then
  expires. Row 12 starts only from `waiting_approval`; row 12c covers `paused` only for
  `outcome_unknown`. L09 item 6 says the run goes to `held(approval-expired)`. As written, Resume
  falls to row 21 (the run silently continues with the denial) and `approvals.retry` has no row.
- (b) Row 35 leaves a native run `interrupted` with "pending requests stay answerable", but no row
  says what an answer does to an `interrupted` run (row 23 exists only for `paused`). §6.1 step 6
  describes the outcome in prose.
- (c) Row 36 covers only `running` and only the first exit. A CLI child that exits while its run is
  `waiting_*` (the run keeps its slot, §5.4) and the second exit have no row.
- (d) The invariant lists rows 13 and 14 as ending in `paused` while engaged, but both start from
  `held(approval-expired)`, a state no run can be in while the switch is engaged (row 19a moved it
  to `paused`), and from `paused` they are `run.invalid_transition`. Row 13a is not listed at all.
  L09 §5.16 says "Retry, Continue without it … ends in `paused`".

**Fix:** (L06 §4.1.) (a) Add to row 12: "from `paused` with that `resume_to`: the run stays
`paused` and `resume_to` becomes `held(approval-expired)`". (b) Add row 23a: `interrupted`, request
answered → `interrupted`; the answer is applied at the rebuild of §6.1 step 6. (c) Row 36: From
`running`, `waiting_*` (external); open requests cancelled `core_restart`; add row 36a: second
exit, or not `resumable` → `failed` (`runtime.process_exited`). (d) Choose one reading and state it
in the invariant and in L09 §5.16: while engaged, Retry and Continue without it of a non-
`outcome_unknown` approval are refused with `guardrail.killed` and stay offered after release
(this is what rows 13, 14 and 19a already imply); drop rows 13 and 14 from the invariant's list.

### 6. [MINOR] The model-visible result of a call that is still `unknown` is not defined

**Where:** L06 §5.5 ("An `unknown` call of a cancelled run … does not block the queue … the answer,
when one comes, is recorded and given to the next run of the session as the synthetic result"),
§5.3 rule 5 ("`stop` does not clear the queue: the next run is dispatched"); L07 §5.1 section 12
and "History conversion"; L08 §4.1.

**Problem:** After Stop during a `send`, the next queued run starts at once. Its history holds a
tool call with no result. Providers reject an unpaired tool call, and nothing tells the model not
to repeat the send. Also undefined: whether `run_again` is offered for a call whose run is
terminal (L08 would execute it with no running run).

**Fix:** L07 §5.1 "History conversion": a call in `unknown` is sent with the fixed result "outcome
unknown: the user has not confirmed whether this happened; do not repeat it" (template in
`src/core/engine/prompts/`); once resolved, later runs send the resolution's synthetic result
(L06 §5.5). L06 §6.2 table, `run_again`: "offered only while the call's run is non-terminal". One
criterion in L06 §10.

### 7. [MINOR] A second summary does not say it includes the previous one

**Where:** L07 §5.5 layer 3 ("structured summary of history from the previous boundary to the tail
start"), §5.6 ("receives the range as a transcript"), §5.1 section 11 ("effective compaction
summary", singular), §2 `boundary_seq` ("history at or before this seq is represented by the
summary").

**Problem:** Read literally, the second compaction summarises only the messages after the first
boundary and replaces the first summary in section 11. Everything before the first boundary is
then gone from the model's context, although `boundary_seq` claims the summary represents it.

**Fix:** L07 §5.5 layer 3: "the summariser's input is the previous effective summary (if any)
followed by the history from the previous boundary to the tail start; `compactions.tainted` is 1
when either was tainted". Criterion 11 or 13 gains: a fact present only before the first boundary
is present in the request after the second compaction (fake summariser that concatenates).

### 8. [MINOR] Compaction state machine: `scheduled` can stick, and the kill switch is not handled

**Where:** L07 §4.1 (`scheduled` → "next step boundary of that run"; `running` + "run stopped"),
§3.2; L09 §5.16; L06 §5.8 (handoff summary), §5.10 (title call).

**Problem:** (a) `/compact` during the last step of a run returns `scheduled`; the run ends with
no further step boundary, the session stays `scheduled`, and every later `context.compact` returns
`context.compaction_running`. (b) Only "run stopped" ends a running compaction. A run that is
paused, held or interrupted mid-compaction, and the kill switch, have no row; a manual or
`window_change` compaction between runs makes a model call while the switch is engaged.

**Fix:** L07 §4.1: add "`scheduled`, the run ends or is parked → `running` (between runs)";
"`running`, the run leaves `running` for any reason other than completion, or the kill switch is
engaged → `failed (context.cancelled)` → `idle`"; `context.compact` and `conversations.switchModel`
that needs a summary return `guardrail.killed` while engaged. L06 §5.8 and §5.10: the handoff and
title calls are not made while engaged.

### 9. [MINOR] Truncation and pruning: tool pairs, re-injection and attachments

**Where:** L07 §5.5 layer 4 ("drop the oldest messages after the boundary until under target"),
layer 2 stub (`read_tool_output ref={step}`), §5.7 ("Re-injection after a summary"), §5.12 item 3,
criterion 13.

**Problem:** "A tool call and its result are never split" is stated for the tail only; layer 4 can
cut between them and the provider rejects the request. §5.12 item 3 promises that open decisions,
forms and the plan "survive every compaction", but re-injection is defined only after a summary. A
pruned attachment has no `step`, so the stub's `ref` does not work for it.

**Fix:** L07 §5.5 layer 4: "whole turns are dropped; a tool call and its result are never split;
§5.7 items 1–4 are re-injected after a truncation too". Layer 2: the attachment stub is
`[pruned: {file name}, {n} tokens — read it again with the file tools]`. Criterion 13 also runs
after a forced truncation.

### 10. [MINOR] No rule when compaction cannot reach the target

**Where:** L07 §5.5 ("Layers run in order until the projected input is at or below `target`";
layer 4 "fallback only: layer 3 failed twice"), §5.7 (≤ 10,000 tokens), §6 (`context.prefix_too_large`
at 60 %).

**Problem:** On a 32,000-token window the threshold is 24,000 and the target 20,800. Sections 1–9
may hold up to 19,200, re-injection up to 10,000 and the summary up to 8,000. After a successful
layer 3 the input can still be above the threshold, and the check before the next model call starts
another compaction with nothing left to summarise.

**Fix:** L07 §5.5: "if the input is still above the threshold after layer 3, re-injection items
are dropped lowest priority first (§5.7), then the tail is shortened to the last user turn; if it
still exceeds the window the run fails `context.window_exceeded` (§6). A compaction that would
summarise nothing is not started."

### 11. [MINOR] Fork and rewind details that do not fit the session model

**Where:** L06 §5.6 ("All three require no non-terminal run in the session"; fork copy "its own
events and, for `inherit` sessions, the parents' ranges"; rewind "`parent_session_id` = the closed
session and `parent_seq` = the last seq before that message"), §3.2 (`conversations.fork` errors:
`fork.invalid_point` only); L07 §5.13 (`handoff` seed).

**Problem:** (a) Fork is listed as needing an idle session but the command has no
`conversation.busy` error, and the fork point is already limited to a `complete` message. (b) A
rewind target may lie in an ancestor session (second rewind to an earlier message): it has no seq
in the closed session. A target before a `/clear` is on the "current branch" but not model-visible.
(c) Forking a session with `seed = 'handoff'` copies "its own events" only: the handoff summary and
the predecessor's messages are neither copied nor mentioned.

**Fix:** L06 §5.6: (a) "Rewind and clear require no non-terminal run; fork does not". (b)
"`parent_session_id` = the session that holds the target message (the active one or an ancestor of
its `inherit` chain) and `parent_seq` = the last seq before it in that session; a target outside
that chain returns `rewind.invalid_point`". (c) "For a `handoff` source the predecessor's events
are copied first, and the handoff summary is copied as an applied compaction row (`trigger =
'inherited'`) whose tail starts at the last 6 predecessor messages", with one sentence in L07
§5.13.

### 12. [MINOR] Rows 29 and 30 send a run to the head of the queue that may not be the head

**Where:** L06 §4.1 row 28a (from `running`, `queued`), rows 29, 30 ("`queued` (head)"), §5.3 rule 1.

**Problem:** Row 28a holds every queued run of the agent, including runs behind a head. Rows 29
and 30 return each to "`queued` (head)", which would reorder the session's FIFO.

**Fix:** Rows 29 and 30: "`queued`, keeping its `queue_ord`" (the wording of row 21).

### 13. [MINOR] Dispatch blocks that row 2 and §4.2 do not list

**Where:** L06 §4.1 row 2 guard, §5.6 ("runs enqueued meanwhile are not dispatched until `done`");
L07 §4.1 ("A compaction between runs … holds the session queue head until it ends"); L06 §6.1 step
4 vs §4.2 (the `delegate` call of a `held(home)` run "stays `running`; boot recovery leaves it as
it is").

**Problem:** Two conditions keep a head `queued` without being in row 2's guard or having a hold
reason, so the table-driven test of criterion 5 cannot know them. Step 4 classifies "each
`tool_calls` row in `running`" with no exception for the `held(home)` call that §4.2 excepts.

**Fix:** Row 2 guard adds "∧ `copy_state` is not `copying` ∧ no compaction of the session is
`running` (L07 §4.1)". §6.1 step 4 adds "except the `delegate` call of a `held(home)` run (§4.2)".

### 14. [MINOR] Notice messages and the pure projector

**Where:** L06 §5.9 ("pure function … no ID generation; IDs and times come from the event"), §3.4
(`member.joined`, `context.compacted`, `model.switched`, `model.fallback`, `queue.paused` …:
projection effect "notice message", payloads without `messageId` or `ord`).

**Problem:** A notice row in `messages` needs an id and an `ord`. The listed payloads carry
neither, so the projector cannot create the row and stay pure; criterion 15 (rebuild equals
incremental) cannot hold.

**Fix:** L06 §3.4, one sentence under the table: "a notice is its own `message.created` event
(`author: system`, `notice` set) appended in the same transaction as the event that causes it; the
causing event itself projects nothing into `messages`".

### 15. [MINOR] L06 §5.8 and L07 §5.13 disagree on wrapping the handoff's copied messages

**Where:** L06 §5.8 ("when the source was tainted, the summary and the copied messages are wrapped
as untrusted content (L07 §5.13)"); L07 §5.13 ("the handoff summary … and the summary of an
inherited compaction row are each wrapped … copied messages keep the envelopes they had").

**Fix:** L07 §5.13 is the owner. L06 §5.8: "the summary is wrapped as untrusted content; the last
6 messages keep the envelopes they had (L07 §5.13)". Criterion 53 already tests only the summary.

### 16. [MINOR] Acceptance criteria and wording that assert superseded behaviour

**Where:** L06 criterion 35 ("moves `running`, `waiting_*`, `queued` and `held` runs to `paused`
(`resume_to = queued` …) … and cancels their pending approvals"), criterion 5, the sentence "this
table applies to local runs only" under §4.1.

**Problem:** Criterion 35 contradicts row 19a (a `held(approval-expired)` run keeps that
`resume_to`) and row 19 (`outcome_unknown` approvals stay pending); criteria 64–65 assert the
opposite. Criterion 5 says every pair outside the table "returns `run.invalid_transition`", which
is meaningful only for commands; system events (an expiry, a clear event) on a state with no row
are ignored. "Local runs only" reads as "desktop runs", yet rows 19, 31b and 31c are for a host
Core's own runs.

**Fix:** Criterion 35: add "except `held(approval-expired)`, which keeps its `resume_to`, and
`outcome_unknown` approvals, which stay pending (criteria 64–65)". Criterion 5 and the sentence
under the table: "a command for a pair not in the table returns `run.invalid_transition`; a system
event for such a pair changes nothing". Replace "local runs only" with "the runs a Core executes
itself (a host Core applies it to its own runs); a mirrored run's row on the desktop is not driven
by it".
