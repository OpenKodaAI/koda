# Adversarial review 05 — work cluster (L04, L10–L14, L17–L19, L21, L22, L25)

Coverage: read in full or near-full L18 §2, §4, §5.1–5.6, §5.7.1–5.16, §6, §7, §10; L17 §2.1–2.2.1,
§3.4, §4, §5.1–5.4, §5.10–5.13; L19 §4–7; L11 §2, §4–7; L12 §3–7; L10 §4, §5.9–5.12, §7. In part:
L13 §5.6, §5.10, §7; L14 §3.4, §5.6, §5.11, §7; L21 §5.3–5.4, §5.12; L22 §4–5.5; L04 §5.9; L25 §2.4,
§4. Not read beyond greps: L04 §2–5.8 and §5.10–5.12, L21 §2 and §5.5–5.11, L22 §5.6 onward, L25 §5,
L13 §5.1–5.5, L14 §5.1–5.10, and the acceptance criteria of every document except L18. A clean
result in the unread sections is not established.

## Verdict

The review-04 fixes are present in the text and mostly hold. One of them, the host/desktop event
hand-over (R82), rests on a deduplication key that cannot be equal on both sides, so the "nothing
re-fires, nothing is skipped" guarantee is false as written. Five further defects need a decision:
two taint-laundering paths (task provenance overwritten by a later agent write; knowledge indexing
of files a tainted run wrote), two undefined points in the event intake and take-over, and a bridge
rule that the Telegram and WhatsApp APIs cannot serve. The rest are state-machine gaps and wording.
Every fix below keeps the capability and adds none (R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 1     |
| MAJOR    | 5     |
| MINOR    | 7     |

## Review 04 closure

Checked against the current text: work4#1–#14 and #16–#20 are closed. Not fully closed:

- **work4#15 (b)** — the forced take-over and hand-back. The merge of the host's handled keys exists
  (L18 §5.13.3, `automation_handled_keys`), but the keys it merges are not comparable across
  receivers (finding 1), and the schedule side of a take-over has no watermark rule (finding 5).
- **work4#6 / #7** — closed as to session separation, attachments and limits. The new rule 3 added
  by that fix (group-chat context) is not implementable on two of the three bridges (finding 6).

## Findings

### 1. [BLOCKER] Field-change dedup key is built from a receiver-local counter, so desktop and host keys for the same change differ (and different changes collide)

**Where:** L18 §5.7.3 step 2 table (row "change of a field":
`<item kind>:<vendor id>:<field>:<change_seq>`) and step 3.3; §2.3 `event_items.change_seq`,
`event_keys`, `automation_handled_keys`; §5.13.2 intake seed; §5.13.3 `AutomationIntakeV1` and "Take
over now"; L24b §5.33.4 "so nothing re-fires and nothing is skipped"; R82.

**Problem:** §5.7.3 says the key is "identical for the same occurrence whether it came from a poll,
a webhook or a host on its own". `change_seq` is a counter in each receiver's own `event_items` row,
incremented once per change that receiver observed. The same section says the two paths observe
different numbers of changes ("Rapid A → B → A changes seen only by a poll yield no event; the
webhook path sees each").

Scenario, the main use of R62:

1. An automation on `issue.status_changed` is installed on a host. The seed copies `event_items`
   with `change_seq = 4` for issue X.
2. The desktop is off for a day. The host, on webhooks, sees three changes and records keys
   `…:state:5`, `:6`, `:7`.
3. The desktop returns. Its own intake (kept for another trigger on the same team) polls, sees one
   net change, and records `:5`.
4. The user uninstalls. The hand-back puts the host's `:5`–`:7` into the desktop's `event_keys`
   (`via = 'host'`) and into `automation_handled_keys`.
5. The next two real status changes of X on the desktop get `:6` and `:7`. `INSERT OR IGNORE` drops
   them, so no `integration.event_received` is written for any desktop trigger on that resource, for
   up to 30 days. Silent missed runs.

The opposite also happens. After "Take over now" the desktop creates a fresh intake (`event_items`
empty, counters restart), so its keys never equal the host's for the same change. A change both
sides saw is fired twice, and later changes collide with the host's low-numbered keys once merged.

**Fix:** In §5.7.3 step 2, replace `change_seq` in the key with the vendor's own version of the
change.

- Key becomes `<item kind>:<vendor id>:<field>:<vendor_version>`. §5.7.1 already names the version
  per source (Linear history entry id, Jira changelog id, ClickUp `date_updated`, PagerDuty
  `last_status_change_at`, the others' modification time). It is equal on every receiver.
- For sources with `vendor_version` null (Sentry and "the remaining sources"), the key is
  receiver-scoped: `…:<field>:<receiver>:<change_seq>`. It is never merged into another receiver's
  `event_keys`.
- For those sources `AutomationIntakeV1.handled` carries `{ itemId, field, toValue, at }` instead.
  After hand-back the automation skips a desktop event with the same item, field and `toValue`
  observed at or before `firedThrough`.
- `change_seq` stays as a local column only.
- Add an AC: host on webhook sees A→B→A→B while the desktop poll sees A→B; after uninstall the next
  change on the desktop fires exactly once.

### 2. [MAJOR] An agent's later task write overwrites `origin_tainted`, `origin_mode_cap` and `chain_depth` downward

**Where:** L17 §5.13 provenance table, row "agent run R (`task_create`, `task_update`)":
`origin_tainted` = "R's taint", `origin_mode_cap` = "R's effective mode", `chain_depth` = "depth(R)

- 1". Also §2.1 `origin_tainted` note and L09 §5.6.3 rules 2 and 4.

**Problem:** Work4#13 made inbound sync monotonic ("never lowers `chain_depth` or widens
`origin_mode_cap`"), but the agent row still replaces the values.

Scenario:

1. An imported Linear issue has `origin_tainted = 1`, cap `auto-edit`, and a description holding
   third-party text.
2. A clean run in `full-access` (a DM where the user says "rename ENG-12", or a clean schedule
   routine) calls `task_update { title }`. It never reads the description.
3. The task becomes `origin_tainted = 0`, `origin_mode_cap = full-access`.
4. The next run on the task — user Start or routing — starts clean and uncapped with the injected
   issue body in its input. L09 §5.6.3 rule 4 taints it only "when `origin_tainted = 1`".

The same applies to a task a tainted run wrote that a clean run later reassigns: assignee is a
provenance write. Depth resets the same way, defeating `maxChainDepth`.

**Fix:** In the §5.13 table make the agent row monotonic, like the sync row:

- `origin_tainted` = max(current, R's taint)
- `origin_mode_cap` = min(current when set, R's effective mode)
- `chain_depth` = max(current, depth(R) + 1)

Add the sentence "no write by an agent or by sync ever clears taint, widens the cap or lowers the
depth of a task". Add an AC: a clean full-access run edits the title of an imported task; the next
task run still starts tainted and capped at `auto-edit`.

### 3. [MAJOR] Knowledge indexing ignores `tainted_files`, so a tainted run can plant text that later runs receive as non-tainting knowledge

**Where:** L13 §7 taint table (`upload`, `local-folder`: "no, unless `force_taint = 1`"), §5.3/§5.4
re-index and daily sync, §5.6 auto-injection; L09 §5.15 effect 5 and "Not sources"; L08 §5.5
(`read_file` is the only consumer of the mark); R11.

**Problem:** L09 marks files written by a tainted run in `tainted_files`, and `/clear` does not
remove the mark "so re-reading a file a tainted run wrote re-taints the session". Only `read_file`
checks it.

A folder the agent can write — its output folder, or a docs folder that is one of its extra folders
— is often also a `local-folder` knowledge item of that agent or another. Then:

1. A run that read an injected page writes `notes.md` there. A plain write in `auto-edit` asks
   nothing.
2. The daily sync indexes it.
3. Every later run gets its chunks auto-injected as `exposed` only. `send`, `network` and the other
   sensitive classes do not ask.

R11's reason ("the user vouched for it when adding it") does not cover a file Koda itself recorded
as written by a tainted run. `tainted_files` appears nowhere in L13, L14 or L07.

**Fix:** R11 stays as it is.

- L13 §5.2/§5.3: at ingest and re-index, a file whose path and sha256 match a `tainted_files` mark
  is stored with a per-file `tainted = 1` (re-evaluated at each re-index; cleared when the mark is
  gone).
- L13 §7 table: add a row "any item: chunks of a file carrying a matching `tainted_files` mark →
  taints, as with `force_taint`".
- L09 §5.15 taint sources: add "knowledge chunks of marked files".
- The item row shows "contains files written after untrusted content", with
  `guardrails.clearFileTaint` as the existing way to clear it.
- Add an AC in L13: a tainted run writes a file into a local-folder item; after sync a run that
  receives its chunk is `tainted`.

### 4. [MAJOR] The item diff is undefined when the item has no stored row

**Where:** L18 §5.7.3 step 3 ("comparing the observed fields … with the last stored ones in
`event_items`"); §5.7.2 "The first poll after a trigger or link is enabled stores the cursor and
fires nothing"; §2.3 ("rows unseen for 90 days pruned").

**Problem:** The first poll stores a cursor, not a row per existing issue, so nearly every issue is
first observed with no `event_items` row. The same holds for a new host intake, a take-over intake,
and any item pruned after 90 days. Step 3 does not say what a diff against nothing yields. Both
readings are wrong:

- **Emit:** a comment-only or title-only update of a never-seen issue fires `issue.status_changed`
  and `issue.assigned` for every automation on the team.
- **Do not emit:** the first real status change of every pre-existing issue is silently lost.

AC45 and AC57 only test items already stored.

**Fix:** Add a step before the diff in §5.7.3 step 3, "No stored row":

- The previous value comes from the vendor's change record carried with the observation: Linear
  webhook `updatedFrom` or issue history, Jira `changelog`. §5.7.1 already fetches both.
- A change event is emitted only for fields that record shows changing in this observation.
- A source with no change record stores the row and emits nothing, and the trigger card states
  "changes are detected from the second observation of an item".
- Add an AC for both cases.

### 5. [MAJOR] "Take over now" leaves the desktop's schedule watermark undefined

**Where:** L18 §5.13.3 "Take over now" (defines only the event side); §5.2; §5.13.4 item 2; L24b
§4.8 table column `hosts.takeOverAutomation` and §3.1 ("the desktop fires at once"); L18 AC40 ("the
desktop fires the next occurrence") against L24b AC58 ("lets the desktop fire at once").

**Problem:** For events the take-over starts "from the take-over time on" with one `takeover:<at>`
summary row. For schedules nothing sets `last_scheduled_at`: it still holds the value of the last
reconcile, possibly days old. The next boot, resume or clock check runs §5.2 over that interval.
`run-once` re-runs the latest occurrence and `catch-up(n)` re-runs up to ten — occurrences the host
very likely already ran, each free to send or write again.

The dialog discloses only "both may fire until the host reconnects". The two ACs describe different
behaviours.

**Fix:**

- L18 §5.13.3: the take-over transaction sets `last_scheduled_at = now` and recomputes
  `next_run_at`, as "toggle on" does in §4.1. The `takeover:<at>` summary row also stands for the
  schedule occurrences between the last reconcile and the take-over (`missed_from`, `missed_to`,
  `missed_count`). No missed-run policy applies to that interval.
- L24b §3.1 and its AC58: replace "fires at once" with "may fire from now on".
- L18 AC40: add "and no catch-up run for occurrences before the take-over".

### 6. [MAJOR] Bridge group context "read through the vendor API" cannot be done on Telegram or WhatsApp and contradicts the unpaired-sender rule

**Where:** L18 §5.14 rule 3 ("the chat's visible messages since this sender's previous message (at
most 20 …), read through the vendor API at the time of the message") and the closing paragraph
("Unpaired senders' messages are dropped and counted"); AC59, which names a Telegram group; L16 §5
Telegram row (`getUpdates` long polling).

**Problem:** The Telegram Bot API and the WhatsApp Cloud API have no call that reads a chat's
history; a bot only receives updates as they arrive. Only Discord has a history read. The section
says "the rules below are the same for the three", yet the only way to have other participants'
messages on Telegram is to keep the updates the bot received — which §5.14 says are dropped for
unpaired senders. AC59 cannot pass against the real Telegram contract. Nothing tags this
`m5-verify`.

**Fix:** State the source per vendor in rule 3:

- Discord: REST history, as written.
- Telegram and WhatsApp: a per-chat buffer of the updates the bridge itself received — the last 20
  messages or 8,000 characters, kept at most 24 h, deleted with the account.
- Buffered messages of unpaired participants are context only: untrusted, never a turn, never a
  trigger. They are still counted as `unpaired` drops.
- §7 states that the bridge keeps that short buffer of group messages; L16's Telegram row notes
  that group context needs the bot's privacy mode off.
- AC59 runs against a fake that offers no history call.

### 7. [MINOR] L17 §4.6 has no transition for `awaiting-user` when the upstream field changes

**Where:** L17 §4.6 table; §5.10.4 step 2 ("Both changed → the field's non-final outbox row decides
by §4.6").

**Problem:** Every "upstream changed" row starts from `pending`. A held description
(`awaiting-user`) whose upstream text changes has no row.

**Fix:** Add rows for `awaiting-user` + upstream changed:

- Auto-resolvable fields and labels: as the `pending` rows, staying `awaiting-user`.
- Title or description: `conflict` with the hold kept, upstream value applied in Koda, held text
  kept in history.

### 8. [MINOR] A field push whose answer was lost comes back as a false conflict

**Where:** L17 §4.6 rows "`sending` | the vendor's answer is lost — field write → `pending`" and
"`pending` | upstream changed …"; the definition "upstream changed means the upstream field's hash
differs from the row's `base_hash`".

**Problem:** After the vendor applied the write, the pre-push re-read shows upstream equal to the
row's own value, which differs from `base_hash`. Title and description then go to `conflict` with a
`task.sync_conflict` notice offering two identical texts. Auto-resolvable fields are `dropped` with
a `::external:conflict` history entry.

**Fix:** Add a first row: "`pending` or `sending`, upstream hash equals the row's `value_hash` →
`sent`; hashes advanced; no conflict."

### 9. [MINOR] "Comments never conflict" against the vendor-error rows

**Where:** L17 §4.6 closing sentence and §5.10.6 against the rows "`pending` | permanent vendor
error → `conflict`" and "10 attempts then `conflict`".

**Problem:** A comment refused 403 enters `conflict`, where `tasks.resolveConflict keep
koda/upstream` has no meaning for a comment.

**Fix:** For comments, a vendor error ends in `awaiting-user` with `last_error` ("Not sent — Retry /
Discard" through `tasks.resolvePush`). State that `conflict` is never a comment state.

### 10. [MINOR] An agent edit of an inbound routine that is already paused

**Where:** L18 §4.1 row "enabled | an agent edits the prompt, the trigger or the filter …" against
§5.15 "Inbound triggers written by an agent" (unconditional).

**Problem:** A webhook routine paused `user` or `failures` and then edited by an agent keeps its
reason under §4.1. "Toggle on" from a device then enables it without the desktop review and the
`confirm_inbound_risk` statement. Its runs are still `agent`, tainted and capped.

**Fix:** Change the §4.1 row to start from "enabled, or paused for any reason other than
`agent-archived`/`agent-missing`", ending in paused (`needs-confirmation`).

### 11. [MINOR] The near-duplicate update can rewrite a pinned entry without the pin ask

**Where:** L11 §5.2 step 4 against step 3a and §5.3 (R67).

**Problem:** A clean `remember` with cosine ≥ 0.92 to an agent-authored entry "updates that entry".
If the user approved that entry as pinned, its text changes while `pinned = 1` stays, with no ask.

**Fix:** In step 4, a match that is pinned is not updated; a new unpinned entry is created, as for a
user-authored match.

### 12. [MINOR] "Run it now" names the wrong agent

**Where:** L19 §5.4 replay table, last row: "starts it as a detached worker … in the caller's
agent".

**Problem:** A deferred `delegate { agent_id }` targets another agent; the first two rows run the
target.

**Fix:** Change to "as the worker the call asked for (the target agent, or the caller's agent for an
anonymous worker)".

### 13. [MINOR] Host task tools are decided "with the root run's agent"

**Where:** L17 §3.4 "Host runs": "the desktop applies this section with the root run's agent".

**Problem:** For a worker of agent B under root A, `task_update(assignee)` ("only on a task assigned
to the caller") and `task_comment` authorship are evaluated as A. Local runs use the calling run's
agent.

**Fix:** Change to "with the calling run's agent (`runId`); `rootRunId` is used only for the
fan-out count".
