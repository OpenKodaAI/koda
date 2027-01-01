# Adversarial review 04 — work cluster (L04, L10–L14, L17–L19, L21, L22, L25)

Scope: the review-03 BLOCKER/MAJOR items (part A lists only those still open or partly fixed; the
others among work3#1–11 were checked against the text and are fixed), then the designs added since
(part B). Numbering is continuous. Every fix keeps the capability (R58). Other documents (L06, L07,
L09, L16, L24b, L26) were read only where a finding needed them.

## A. Review-03 items not fully fixed

1. [MAJOR] (work3#6 — L18 §5.9 table, §5.15, §5.8, §10.34; L09 §5.6.1) Agent-written routines are
   only half carried through. (a) The §5.9 table gives `agent` as instruction source for an
   agent-written routine only on the schedule and Run-now rows; the event and webhook rows say
   "`owner`, or `external`", while §5.15 says every run of an `author_kind = 'agent'` routine is
   `agent`, tainted and mode-capped. (b) `routine_update` pauses a routine (`needs-confirmation`)
   only when the agent changes the trigger or the filter. An agent that rewrites the **prompt** of
   a routine the user already confirmed with an event or webhook trigger (possibly with
   `payload_is_request = 1`, `@Agent` delegate targets, or installed on a host) leaves it enabled
   with the inbound channel open, and by the table its event runs are `owner`. (c) AC34 says that
   after `confirmAuthor` "the next run is `owner` and clean", but §5.8/§5.9 make that run start
   tainted because its handoff source (the last agent-authored run) ended tainted; the two cannot
   both be tested. — Fix (L18 owns): in §5.9 add "`agent` for an agent-written routine" to the
   event and webhook rows (with `payload_is_request` the run is `external` and the agent-written
   prompt is delimited as untrusted); in §5.15 an agent prompt edit of a routine whose trigger is
   event or webhook pauses it `needs-confirmation` like a trigger edit (the URL and secret are
   kept, the listener answers 404 until confirmed) and bumps `rev` so a host copy stops firing the
   old prompt as `owner`; `confirmAuthor` sets `handoff_after = now` (the user has just reviewed
   the prompt, and "Start fresh" is the documented way to break the chain), and AC34 says so.

2. [MAJOR] (work3#5 — L09 §4.3 table, §5.15; L18 §5.8 delivery table, §5.13.2, §5.13.4; L19 §5.2)
   "Taint follows text" still has two holes. (a) Delivery: a run's result is written as an agent
   message into another conversation — the routine's result into the agent's DM, an automation's
   into its destination conversation, a host-fired run's at sync-back. L09 §4.3's seeding table and
   §5.15's source list cover "posts in a channel by a tainted session" only; a DM is not a channel,
   so a nightly routine that read injected mail posts its result into the DM, the DM session stays
   `clean`, and the user's next "ok, do that" runs with the injected text in context and no taint
   gate. (b) "Start fresh" on an automation installed on a host: `handoff_after` is not among the
   copied fields of §5.13.2 that bump `rev`, the host keeps "the §5.8 handoff source and its
   `tainted` flag" it was installed with and its own chain, so the button does nothing where the
   runs happen. — Fix: L09 §4.3 (owner) adds the row "a message delivered into a conversation from
   another run (automation or routine result, host-synced result, worker post): the receiving
   session takes the delivering run's taint state at least, and the message is wrapped as untrusted
   when that run was tainted", applied by L18 §5.8 (store `automation_runs.tainted` on the delivered
   message) and L06; L18 §5.13.2 lists `handoff_after` as a copied field (bumps `rev`; the host
   applies it between runs) and §5.13.6 shows "Start fresh applies on <host> at the next link" while
   it is owed; ACs in L18 and L09.

3. [MAJOR] (work3#4 — L25 §2.4, §5.2, §5.13, §6; L17 §5.10.5, §5.10.2) The `apr:` rows are fixed;
   the new `push:` family is not carried through. §2.4 still defines the key as "`run:<run_id>`, or
   `apr:<approval_id>`", the `reason` list has no `push`, and both §2.4 and §6 rebuild the
   projection "from `runs` and pending `approvals`", so a rebuild drops every held push. §5.2 has
   no row for `task.push_pending`, although L17 says it raises an "inbox and needs-you row" and
   `needs_you.inbox_item_id` is "the item that shows it" — a held push has no inbox item, so the
   needs-you filter and device escalation have nothing to show. The "inbox notice (L25
   `task_handoff`)" that L17 §5.10.2 promises for a `system` assignment on import matches no row
   either (the row is "`task.assigned` by an agent"). — Fix (L25 owns): §2.4 key and reason include
   `push:<outboxId>` / `push`; the rebuild also reads `task_sync_outbox` rows in `awaiting-user`
   through a port L17 offers; §5.2 gains `task.push_pending` → `decision` item coalesced per task
   (`task-push:<tsk>`, "N changes waiting to be sent to <source>") and widens the `task_handoff`
   row to `system` assignments with `startsRun = false`; AC "after `needs-you.rebuild` a held push
   is still counted".

## B. New findings

4. [BLOCKER] (L18 §5.13.2, §5.13.4 step 3, §4.1, §4.4; L24b §3.2, §4.8, §5.33; L10 §4.1, §5.12)
   An automation installed on a host cannot be paused, and L18 and L24b disagree on who owns its
   run state. L18 §5.13.4 says `enabled`, `paused_reason`, `last_scheduled_at`, `next_run_at` and
   `consecutive_failures` "come from the host", but the only host→desktop procedure is
   `hostlink.automations.runsAfter`, which returns run rows; nothing carries that state. In the
   other direction `enabled` is not a copied field (§5.13.2), `host_installs` has no event for it,
   and no `hostlink.*` call pauses an install. So `automations.setEnabled(false)` on the desktop,
   the `needs-confirmation` pause after an agent edit (§5.15), the `failures` auto-pause decided on
   the desktop, and L10's "paused: no new run starts for the agent" either never reach the host or
   are overwritten by the next sync, while the host keeps firing and spending with the desktop off.
   `runNow`/`test` of an installed automation, and what unarchiving the agent does to an install the
   archive uninstalled, are also undefined. — Fix: L24b (owner of the link) adds the desired state
   to the install record — `hostlink.automations.install`/update carries `{ enabled, pausedReason,
agentPaused, handoffAfter }` as a `control` revision separate from `rev`, owed like an update
   (`update_owed`), and `runsAfter` returns `{ rows, state: { automationId, lastScheduledAt,
consecutiveFailures, pausedReason? } }`; L18 §5.13.4 states the merge: a pause wins from either
   side (desktop pause is owed to the host; a host auto-pause is adopted by the desktop),
   re-enabling is only the desktop's, and the UI shows "Pause will reach <host> at the next link"
   with "Take over now" available; L10 §4.1 says agent pause and archive are owed to hosts the same
   way and unarchive re-installs what the archive uninstalled; `runNow`/`test` of an installed
   automation is dispatched to that host while linked and refused `host.offline` otherwise. ACs in
   L18 (pause while unlinked, then link: zero host runs after the ack) and L24b.

5. [BLOCKER] (L24b §5.28 steps 4a and 7, §5.19, §5.33.9; L18 §5.13.5, §5.15; L11 §5.10; L12 §3.3;
   L17 §3.4; L19 §5.4) Deferred home writes of runs a host fired on its own cannot be authorised
   or tainted correctly as specified. §5.19 authorises every `home.*` call on an `accepted`
   `host_runs` row and applies the desktop's rules "with the host run's taint"; the replay is
   reconnect step 4a, but the `host_runs` rows and mirrors of autonomous runs are created only in
   step 7, and `deferred_home_calls` stores no taint, mode or chain depth. At step 4a the desktop
   knows neither the run, its agent, nor whether it was tainted when it called `remember`,
   `create_skill`, `task_update`, `routine_create` or `delegate`. One team will reject every
   deferred write of an autonomous run (the feature L18 AC43 and L17 AC48 promise then works only
   for dispatched runs); another will apply them without the taint and provenance gates, which is
   persistent injection from an unattended run with no approval. — Fix (L24b owns the sequence):
   move the deferred flush after step 7 (still before outbox dispatch) so the run's `host_runs`
   row, mirror and final taint exist; `deferred_home_calls` also records the caller's taint state,
   effective mode, `chain_depth` and `instruction_source` at call time, and the desktop decides
   with the stricter of the recorded and the mirrored values; L18 §5.13.5 and each owner (L11
   §5.10, L12 §3.3, L17 §3.4, L18 §5.15, L19 §5.4) say "decided with the caller's recorded
   provenance"; AC "a tainted autonomous run's deferred `remember` becomes a `memory.write` approval
   with the taint sources shown".

6. [BLOCKER] (L18 §5.14 rules 2–3, §2.3 `bridge_chats`; L06 §2.1 `external_thread_key`, §5.3 rule
   8; L09 §5.6.1) Bridge conversations are keyed per chat, not per sender, so an outside sender
   shares a session with the owner. L18 uses `external_thread_key = '<acc_id>:<chat_id>'` where a
   chat is "a Telegram chat, a Discord channel or DM thread"; L06 says the key is "thread or sender"
   and that an external run's history is "only that thread's own session". In a Telegram group or a
   Discord channel with an owner pairing and a "Someone else" pairing, owner runs
   (`instruction_source = owner`: memory, files, integrations) and external runs land in one
   session: the external run's context holds the owner turns' tool results (never posted to the
   chat), and the owner's later run reads the outsider's messages as earlier user turns. This is
   the cross-sender leak core3#4 closed, reopened for bridges. L09 §5.6.1 also names only "a
   Telegram bridge message" in the principal mapping, and no document says whether `@Agent` in a
   bridge message is parsed by L06 §5.3 rule 6 (it would let a sender reach agents other than the
   bound one). — Fix (L18 owns the bridge, L06 the key): the conversation key is
   `<acc_id>:<chat_id>:<external_user_id>` for every bridge (`bridge_chats` PK gains the sender);
   replies still go to the chat, addressed to that sender; in a chat with more than one participant
   an owner pairing's messages are still `owner` but in the owner's own conversation; mentions in
   bridge messages are plain text; L09 §5.6.1 says "a chat-bridge message (Telegram, Discord,
   WhatsApp)"; ACs: two paired senders in one group get two conversations and the external run's
   request contains no text of the owner's.

7. [MAJOR] (L18 §5.14 rules 2–3, §7, §10.29; L09 §5.6.4; L14 §5.3, §5.5) Bridge attachments and
   limits are specified in one sentence each and contradict their owners. (a) Outbound: "artifacts
   the reply links are sent as files … This is the delivering account's reply in place (L09)", but
   L09 §5.6.4 pre-authorises a reply in place only when it is "text only (no attachments)", at most
   10 per run and 60 per agent-hour; an external-instruction run keeps `outputDir` as a file root,
   so an outside sender can have any artifact of the agent's other work sent to them with no
   approval. (b) Inbound voice notes are "transcribed when a transcription path exists, L14 §5.5",
   but L14 §5.5 defines only composer dictation; nothing states the opt-in, the provider that
   receives a third party's audio, the ledger purpose, the budget check or that the transcript is
   untrusted — unlike L13 §5.2.1, where the same call is a local-only opt-in. L14 does not mention
   bridges at all (quota, MIME checks, retention of inbound files). (c) No per-sender rate or queue
   limit exists (the "hourly limits" of §7 are automation limits), and behaviour while the agent is
   paused or the kill switch is engaged is not stated. (d) Only AC29 (Telegram pairing) tests any of
   it. — Fix: L09 §5.6.4 (owner) decides attachments: the bridge's file send is the account's reply
   tool with class `send`; it is pre-authorised for artifacts created by this same run, and asks for
   any other file (owner pairing: normal approval; external: asks the owner). L14 adds "Bridge
   attachments": limits of §5.3, storage counted on the bound agent, a per-account local-only opt-in
   "Transcribe voice notes (audio is sent to <provider>)" with purpose `transcription` and the
   agent-day budget check, transcript wrapped as untrusted. L18 §5.14 adds per-sender limits
   (default 30 messages/hour, queue of 5, then one "slow down" reply), "agent paused → held
   `agent-paused`", "kill switch → dropped and counted, one notice to the sender", and ACs for
   Discord and WhatsApp inbound, attachments both ways, the split at the vendor limit and the
   WhatsApp 24-hour window.

8. [MAJOR] (L17 §5.10.4 step 1, §5.10.5) After a two-way push, upstream changes made just before it
   are never imported. A push sets `external_updated_at` to the `updatedAt` the vendor returns (T2);
   inbound sync skips anything unless "upstream `updatedAt` > `external_updated_at`". `updatedAt` is
   per issue: when a person changed field B at T1 and Koda pushed field A at T2, the next poll or
   webhook delivers the issue with `updatedAt = T2` (or the T1 event arrives late), the step-1 test
   fails, and B stays stale in Koda until someone touches the issue again; the user then works from,
   and may push over, the old value (the pre-push read only compares the field being pushed). —
   Fix (L17): the pre-push read returns the whole issue; apply §5.10.4 step 2 to every field from
   that snapshot in the same transaction before pushing, and only then advance the watermark;
   step 1 becomes "skip only when `updatedAt` < `external_updated_at`, or equal and every field
   hash matches" (applying an equal snapshot is idempotent); AC "upstream changes priority, Koda
   pushes state before the next poll: both are right on both sides after one poll".

9. [MAJOR] (L17 §4.6, §5.10.6, §2.2 `task_sync_outbox`, §10.42) The outbox state machine and the
   conflict rules contradict each other. §4.6: "the upstream field changed since `base_hash` →
   `conflict`", left only by `tasks.resolveConflict`. §5.10.6: state, priority, due date and
   assignee resolve by themselves ("later change wins"), labels merge, and only title and
   description wait for the user; AC42 expects "with t1 > t2 Koda's is pushed" with no user action.
   §4.6 has no transition for those outcomes, none for a newer Koda write while a row is in
   `conflict` ("one `pending` row per `(task_id, field)`" then yields a second row with the same
   stale `base_hash`, which conflicts again), and no end for a `conflict` row nobody resolves. The
   later-wins rule also needs "upstream `updatedAt` of the field's change", which the issue-level
   `updatedAt` stored in §2.1 is not. — Fix (L17): §4.6 gets explicit rows — `pending` + upstream
   changed, auto-resolvable field: Koda later → re-based and stays `pending`; upstream later →
   `dropped` with `::external:conflict:<field>`; labels → re-based to the merged set; title or
   description → `conflict`; `conflict` + newer Koda write → the new row replaces it and inherits
   the conflict; `conflict` older than 30 days → `dropped` with the inbox notice. §5.10.6 names the
   timestamp source per vendor (Linear issue history, Jira `changelog`, both already fetched by the
   intake) and falls back to "upstream wins" when it is missing.

10. [MAJOR] (L17 §5.10.5, §4.6, §5.10.2, §7; L25 §5.13) The tainted-push gate is tied to the
    writer, not to the text, and is at once bypassable and over-broad. Bypass: a tainted run's
    description edit waits as `awaiting-user`; any later write to the same field by an untainted
    writer (another agent's run, a user's one-word fix from a phone) "replaces" the row with a
    `pending` one whose value still contains the tainted run's text, and it is pushed to Linear or
    Jira as the user without the question. Over-broad: every imported task is `origin_tainted = 1`,
    so every run on a linked issue is tainted and every agent write — a move to In Progress, a
    label — is held; each one is its own `push:<tso>` needs-you row. The opt-in statement ("Koda
    will change issues … including changes agents make") describes something that never happens
    without a click per write, and the needs-you list fills until the user approves blindly. — Fix
    (L17): hold by content. Closed-value fields (state, priority, due date, labels that already
    exist upstream, assignee = the account's user) on the issue the run is working on are pushed
    without asking even from a tainted run — they cannot carry text or reach another issue.
    Free-text fields (title, description, comments, new label names) keep a per-field `held` mark
    that survives replacement: a newer write to a held field is itself held until the user sends
    or discards it at the task. A per-link, local-only switch "Send agents' text without asking"
    with the risk stated lifts that hold knowingly. L25 shows one needs-you row per task. ACs for
    the replacement case and the closed-value case.

11. [MAJOR] (L17 §4.6, §5.10.3 comments row, §5.10.4 step 4) Pushing a comment is not idempotent.
    The row goes `pending → sent` "after the vendor accepts it" and the created comment's
    `external_id` is recorded afterwards; a crash or timeout between the vendor's 200 and that
    commit retries the POST and posts the comment twice in the customer's tracker, and the webhook
    for the first copy can arrive before `external_id` is stored and be imported back as an
    `external` comment. Field writes repeat harmlessly; comments do not. — Fix (L17): each comment
    push carries a marker derived from the outbox id (Linear: the client-supplied comment `id`;
    Jira: a comment property `koda.outbox = <tso>`); before a retry the outbox looks the marker up
    and adopts the existing comment; inbound step 4 ignores a comment carrying a known marker; the
    row has an intermediate `sending` state written before the call. AC with a fake vendor that
    accepts and then drops the response.

12. [MAJOR] (L17 §5.11, §5.10.3, §2.2 `task_events.mentions`) Mentions inside third-party text are
    undefined. §5.11 resolves `@Name` "in a comment or description", starts a run for "each other
    mentioned agent" of a user comment, and exempts only agent comments ("start no runs"). Upstream
    comments (`actor_kind = 'external'`) and imported descriptions are neither; §5.10.3 says only
    that they are "never queued as input to a running agent". An implementer following §5.11 lets a
    Linear or Jira commenter start a run of any agent by writing its name, as `trigger = 'user'`. —
    Fix (L17 §5.11): mentions are resolved and start runs only for comments whose actor is a user
    principal; in `external` comments, imported descriptions and agent comments `@Name` is plain
    text and `mentions` is empty; AC "an upstream comment containing `@Nova` starts no run and
    creates no mention".

13. [MAJOR] (L17 §5.13 table and bullets; L09 §5.6.3 rule 2, §5.1) Provenance of imported tasks has
    undefined and resettable values. (a) An import writes `origin_source = agent`,
    `origin_mode_cap = null`, no origin root run; a "Let Nova decide" start of that task is then
    `instruction_source = agent` with mode `min(assignee's mode, null)` and "`unattended` inherited
    from the origin root run" that does not exist — the two values that bound a run on third-party
    text are left to the implementer. (b) "inbound sync of a link" is itself a provenance write
    with `chain_depth = 0` and cap null, so any upstream edit of an issue erases the depth and mode
    cap an agent's earlier write put on the task. — Fix (L17 §5.13 owns): for a `system` import a
    routing start runs as the user in `routing_principal` (attended as that principal), tainted,
    with the assignee's mode capped at `auto-edit`; inbound sync sets only `origin_tainted = 1` and
    never lowers `chain_depth` or widens `origin_mode_cap` (max and min of old and new); L09 §5.6.3
    rule 2 links it; AC for both.

14. [MAJOR] (L18 §5.7.3 step 3, §2.3 `event_items`, §10.45) The item diff has no ordering, so a
    late delivery produces false events. A change event is "the observed fields differ from the
    stored ones"; only "the same values again" yields nothing. A vendor retry or delayed webhook
    carrying an older state (the issue was `started`, the poll already stored `completed`) differs
    from the stored row, so it increments `change_seq`, emits `issue.status_changed` back to
    `started`, and the next poll emits a third event forward again: two automation runs for changes
    that never happened, each able to send or write. AC45 tests only a late webhook with the same
    value. — Fix (L18): `event_items` stores the vendor's own version of the observation
    (`updatedAt`, history id or sequence, named per source in §5.7.1) and an observation older than
    the stored one is dropped before the diff; where a vendor gives none, a webhook that disagrees
    with a newer poll triggers one re-read instead of an event. AC "webhook with an older state
    after the poll: zero events".

15. [MAJOR] (L18 §5.13.3, §5.7, §2.3 `event_subscriptions`, §5.16; L24b §4.8, §5.33.4) Hand-over
    of event triggers breaks the shared intake and double-fires after a forced take-over. (a) A
    subscription is "one per watched resource, shared by every trigger and task link", yet at
    install "Koda-registered vendor hooks are re-pointed" to the host. Every other trigger on that
    resource and L17's task link stay on the desktop and silently stop receiving webhooks; the
    desktop's poll row is in `reconcile` mode (15 min), finds the "missed" events, and marks the
    subscription `failing` — a false alarm and a latency regression caused by a normal install.
    (b) "Take over now": the host's intake state is returned only by an acknowledged uninstall, so
    the desktop resumes polling from the cursor and `event_keys` it had at install time and fires
    every event the host already handled since then (bounded only by the hourly limit), each run
    free to reply or write again; §5.13.3 speaks only of schedule occurrences. The `host-dup` rule
    also nulls `scheduled_at` but not `local_occurrence`, whose unique index then rejects the row.
    — Fix (L18 owns): a host install gets its own subscription (`event_subscriptions` keyed
    `(source, account, resource, receiver)` with receiver `desktop` or `host:<id>`, its own token
    and secret; vendors accept several hooks; a manual hook shows a second URL), so nothing is
    re-pointed; on a forced take-over the desktop re-seeds its cursor at the take-over time,
    records one `skipped` (`missed`) summary row for the unseen interval, and merges the host's
    `event_keys` at reconnect, storing host runs for events the desktop also ran as `host-dup` with
    `local_occurrence` null; the dialog text states it. ACs for both.

16. [MAJOR] (L19 §5.4 "While the link is down"; L24b §5.32, §4.9; L18 §5.13.5) A deferred
    `delegate` is replayed for a caller that no longer exists, and two rules decide it differently.
    §5.32/L19: at the next link "the desktop decides it as a live `home.workers.start`" and the
    result goes to "the caller's conversation as a worker card" when the run no longer waits.
    §4.9: a desktop worker whose "caller run [is] tombstoned or terminal on the host" is stopped.
    After days offline the caller is always terminal, so the worker is either started and
    immediately stopped, or runs days late with nobody to receive it, under a root budget that is
    closed. — Fix (L19 owns): a deferred `delegate` whose caller is terminal at replay starts as a
    detached worker only within 24 h of `recorded_at`, charged to the caller root's remaining run
    cap, result delivered as a worker card plus an inbox notice; older ones become an inbox item
    "Run it now?" with the instruction, started by the user; L24b §4.9 exempts detached workers
    from the caller-terminal stop; AC for each branch.

17. [MAJOR] (L13 §3.3, §5.6; L09 §5.6.1 table; L07 §10.33) `external_knowledge` has two meanings.
    L13 §3.3, L09 and L07 AC33: with the opt-in on, the tool is "offered and injected as for any
    run". L13 §5.6: "Injection is skipped … for external-instruction runs (L09 §5.6)", with no
    condition. — Fix: L13 §5.6 (owner) reads "skipped for external-instruction runs unless the
    agent's `external_knowledge` is on", and AC25 gains the on case.

18. [MAJOR] (L10 §5.9 clamps and `ImportReview`; L11 §5.5, §2; L09 §5.15 "Not sources"; L18 §4.1)
    Imported memory is trusted without review. `agent.json` may carry `memory`, the review shows
    only a "memory count", and the clamp list (mode, flags, audience, grants, routines, scripts,
    budget) says nothing about entries: their pinned flag, kind and taint are whatever the file
    says. A shared `.koda-agent` package can therefore plant pinned entries that enter every run's
    context as the agent's own notes, and L09 treats memory as "user-reviewed" and not a taint
    source. Imported routines are "disabled" with no `paused_reason`, so the L18 §4.1 rule that an
    `import` pause is lifted only at the desktop after the editor shows the prompt does not
    clearly apply to them. — Fix (L10 §5.9, with L11): imported entries are stored `tainted = 1`,
    unpinned, with `origin = import`, and stay out of pinned context and recall until the user
    accepts them in the review, which lists each entry's text ("Accept all" is one click at
    `local-desktop`; the requested pins are shown and applied only then); imported routines are
    paused with reason `import`; AC19 covers both.

19. [MAJOR] (L21 §5.12 rule 3, §5.3 steps 3–4; L24b §5.17 "Committed spend") Mirrored host rows
    lose their real cost. The desktop recomputes each row's cost "from the token counts with the
    desktop's price rules", which discards a provider-reported billed cost (§5.3 preference (a),
    OpenRouter and any provider that returns one) and cannot reproduce per-image and tool fees,
    which are not token counts. The same call therefore shows a different billed amount when it ran
    on a host, and "cap sent − mirrored spend" compares a cap the host enforced with its own
    figures against sums the desktop recomputed, so committed spend can go negative or strand
    budget. — Fix (L21 owns): `MirroredUsageRow` carries `cost_source`, the reported cost, image
    and tool-fee counts; the desktop keeps a `provider` cost when it is within a stated band of its
    own computation (otherwise stores it with `mirror_flag = 'cost_mismatch'` and the inbox
    notice), recomputes `computed` rows with the price rule id the bundle named, and L24b §5.17
    clamps committed spend at zero; AC with an OpenRouter-style fixture.

20. [MAJOR] (L09 §5.6.1 audience table; L18 §5.15; L17 §5.13; L10 §2 `perm_audience`) Runs whose
    instruction source is `agent` but which are not delegations have no row in the audience table.
    An agent at the default `only-me` "accepts `agent` only from conversations the user placed it
    in; otherwise no". A run of a routine the agent wrote for itself, a `routine_run_now` run, and
    a routing start of an agent-created task are all `agent` and come from no such conversation.
    Read literally, agent-written routines never run for a default agent (the feature is dead until
    the user widens the audience to `workspace`, which also opens the agent to every other agent);
    read loosely, the table is not applied and nothing says so. — Fix (L09 owns): the table gains
    the rows "the agent's own routine or `routine_run_now` → accepted at every audience (the
    protected-write approval or the user's confirmation is the consent)" and "routing start of an
    agent-created task → accepted when the user requested the routing (`routing_principal`)"; L18
    §5.15 and L17 §5.13 link them; AC with an `only-me` agent.
