# Adversarial review 06 — automations, routines and events (L18)

Coverage: L18-automations-routines-events.md read in full, every line of §1–§11, the §2.6 catalogue
and all 65 acceptance criteria included. Seams read in full: L09 §5.6.1–§5.6.4 and §5.14, L24b §4.8.
Seams checked by grep only: L06 (§2.1 `external_thread_key`, §5.3 rule 8), L08 §5.10 routine tools,
L16 (bridge rows, privacy mode), L17 §5.13, L20 §3.6 (forge payload and dedup keys), L24b §5.33.4
and its ACs, L25 §5.2 inbox rows, RECONCILIATION rounds 6 and 7 (rows naming L18: R77, R78, R80,
R82, R83, R86–R88). Not read: L24b §5.33 beyond those greps, L16 §5.13, L25 beyond the inbox rows.
Vendor facts tagged `m5-verify` were not treated as findings.

## Verdict

The review-05 fixes are in the text and four of the five hold. The fifth, the cross-receiver dedup
(work5#1, R88), fixed the key format but kept the step that copies the host's handled keys into the
desktop's shared `event_keys`: that table gates the event for every desktop trigger and task link on
the resource, so a hand-back can silently drop events other consumers never saw. The same hand-over
still double-fires for two source classes and for webhook triggers. Outside the hand-over there are
four real defects: a third-party payload run with owner rights through "Test", a self-trigger loop
through the vendor, a late or replayed subscription delivery that fires false events, and a
catch-up policy that contradicts the overlap rule. Two local-only rules are stated in prose but
missing from the command table. Every fix below removes or aligns text; none adds a capability
(R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 1     |
| MAJOR    | 7     |
| MINOR    | 11    |

## Review 05 closure

Checked against the current text (work5 findings that land in L18, and the edge restatements):

- **work5#4** (diff with no stored row) — closed: §5.7.3 step 3.0, AC64.
- **work5#5** (take-over watermark) — closed: §5.13.3 sets `last_scheduled_at = now`, AC40; L24b
  §4.8 note ³ agrees and no "fires at once" wording remains.
- **work5#6** (bridge group context) — closed: §5.14 rule 3, `bridge_chat_buffer`, AC59.
- **work5#10** (agent edit of a paused inbound routine) — closed: §4.1 row, AC65.
- **edge5#1 / edge5#6** as restated in L18 (runs of a removed install still sync; host-side stops
  are observed, not adopted) — closed: §5.13.4 item 3, §5.13.5, AC42, AC44.
- **work5#1** (field-change keys across receivers) — **not fully closed**. The key no longer uses
  `change_seq` for sources with a per-change record, but: the merge into the shared `event_keys`
  remains and now loses events for other consumers (finding 1); item-level modification timestamps
  are used as if they were per-change versions, and the value-form comparison rests on an undefined
  `occurredAt` (finding 2).

## Findings

### 1. [BLOCKER] Merging the host's handled keys into the desktop's `event_keys` drops those events for every other desktop trigger and task link

**Where:** L18 §5.13.3 `AutomationIntakeV1` bullet: "every `handled` entry into
`automation_handled_keys` (`through = firedThrough`), and the shared keys into its `event_keys`
(`via = 'host'`) so its own intake drops those events too"; §2.3 (`event_keys` is "the single
deduplication point of the integration intake", the desktop row is "shared by every desktop trigger
and task link (L17) on the resource"); §5.7.3 step 4 ("only when the row is new are the payload blob
and `integration.event_received` written"); L24b §5.33.4 and its AC ("the host's `event_keys` are
merged").

**Problem:** `handled` lists what the host "ran or filtered for this automation". `event_keys` is
not per automation: a key present there stops `integration.event_received` for the whole resource.
The merge is safe only if the desktop's own intake already observed every merged occurrence. It
often has not:

1. Automation A (`issue.created`, Linear team T) is installed on a host. Automation B and a two-way
   task link on T stay on the desktop.
2. The user uninstalls A while the host is unreachable (`uninstall_owed`), then the laptop is off
   for two days. The host handles ten new issues and their comments for A, some only as `filtered`.
3. The laptop boots. Reconnect step 3 hands the intake back and merges the ten keys before the
   desktop's catch-up poll has paged through two days of items (the same happens with a poll in
   backoff, an expired desktop credential, or a `reconcile`-mode poll that is not yet due).
4. The poll then meets the ten issues: `INSERT OR IGNORE` finds the keys, no event is written. B
   never fires, and L17's `task-sync` never sees those `comment.created` events. Nothing is shown.

`automation_handled_keys` already gives the per-automation skip (§5.7.3 step 5), so the merge into
`event_keys` adds no protection for A and removes events from everyone else.

**Fix (L18 owns; L24b restates):** In §5.13.3 delete "and the shared keys into its `event_keys`
(`via = 'host'`) so its own intake drops those events too". The hand-back writes
`automation_handled_keys` only. Remove `host` from `event_keys.via` (§2.3) and from the `via` enum
of `integration.event_received` (§2.6). L24b §5.33.4 and its AC change "merged into `event_keys`" to
"stored in `automation_handled_keys`". Add an AC: with B and a task link on the same resource and
the desktop poll lagging, a hand-back of A's intake leaves B firing once per event and the task link
importing every comment.

### 2. [MAJOR] Hand-over dedup still double-fires for sources keyed by an item-level timestamp, and the value-form rule compares an undefined `occurredAt`

**Where:** L18 §5.7.3 step 2 ("ClickUp `date_updated`, Asana, Notion, Intercom, HubSpot and Shopify
their modification timestamp" as the change version; "the same on every receiver"); §5.7.3 step 5
and §5.13.3 ("the event's `occurredAt` at or before `firedThrough`"); §5.7.4 envelope (`occurredAt`
has no definition); AC63.

**Problem:** Two residual holes of work5#1.

(a) An item's modification timestamp is not the version of one field's change. A ClickUp task
changes status at T1; the host, on webhooks, keys it `task:X:status:T1` and runs. At T2 someone
edits the description. The desktop's poll first observes the task after T2 and keys the same status
change `task:X:status:T2`. After hand-back the handled `key` entry does not match and the automation
fires again. AC63's last sentence ("a change seen by both sides has the same key on both") is false
for these six sources.

(b) For sources with no version (Sentry and the rest) the skip needs "`occurredAt` at or before
`firedThrough`". Those sources give no time for the change — that is why they have no version. If
`occurredAt` is the observation time, a desktop observation after hand-back is always later than
`firedThrough` and the rule never matches; an observation before hand-back was already skipped
because the automation was installed. As written the rule is either vacuous or untestable.

**Fix (L18):**

- §5.7.1 and §5.7.3 step 2: a "change version" is only a vendor record of that one field change
  (Linear history entry id, Jira changelog id, PagerDuty `last_status_change_at`). Sources that
  offer only an item modification timestamp move to the receiver-scoped row and the `value` form.
  The timestamp stays in `vendor_version` for step 3.1's ordering.
- §5.7.4: define `occurredAt` — the vendor's time of the change where it gives one, else the
  observation time.
- §5.7.3 step 5 and §5.13.3: a `value` entry matches when item, field and new value are equal and
  the desktop's previous stored observation of the item (`event_items.updated_at` before this diff)
  is at or before `firedThrough`; the entry is consumed by the match.
- AC63: add the ClickUp case of (a), and state the Sentry case with the previous-observation time.

### 3. [MAJOR] Webhook triggers: delivery ids the host accepted do not come back, so the desktop runs the sender's retries again after a hand-back

**Where:** L18 §5.13.3 "Webhook triggers" ("the desktop listener answers 404 for the desktop token
… moving back needs no change at the sender when the user points the sender at both URLs (the
editor says so)"); `AutomationIntakeV1.handled` (only `key` and `value` forms, both for events);
§4.3 step 7 (checks `webhook_deliveries` only); §2.2 `occurrence_key` (`w:<delivery id>`).

**Problem:** In the set-up the editor recommends, every delivery goes to both URLs. While installed
the host accepts it and the desktop answers 404, which Standard Webhooks and Stripe-style senders
retry for hours or days. After an ordinary uninstall the desktop token is live again and the retry
arrives with the same delivery id. `webhook_deliveries` on the desktop has no row for it, so step 7
passes and the run happens a second time. The duplicate marking by `occurrence_key` applies only at
sync and only after the fact. R78's "both may fire" statement covers the forced take-over, not this
path.

**Fix (L18; L24b carries the field):** Add a third `handled` form
`{ form: 'delivery', deliveryId, outcome, at }` for the host's `accepted` and `filtered` deliveries
within the scheme's retention. The hand-back transaction inserts them into the desktop's
`webhook_deliveries` before the token is served again; the install seed carries the desktop's rows
the same way. Add an AC: a delivery accepted by the host and retried to the desktop URL after
uninstall answers 200 duplicate and starts no run.

### 4. [MAJOR] Subscription deliveries reserve no delivery id, and the re-read rule is too narrow: a late or replayed delivery of a source without versions fires false events

**Where:** L18 §4.3 last paragraph ("step 7 checks `event_keys` (§5.7.3) instead of
`webhook_deliveries`"); §5.5 scheme table (`sentry`, `jira`, `github`, `gitlab`, `google-channel`:
"none (id dedup)"); §5.7.3 step 3.2 ("differs from a row stored by a poll less than one poll
interval ago"); §7 ("a replayed delivery cannot fire twice"; "the relay can read but not forge");
AC57.

**Problem:** `event_keys` holds content-derived keys, not delivery ids, so for `/events/` there is no
id dedup at all. For sources with shared keys a replay maps to an existing key and is dropped. For a
source with no version it is not:

1. Sentry sends "resolved" at t1; the computer is off and the delivery fails.
2. Sentry sends "unresolved" at t2; it is accepted and stored by the webhook path.
3. Sentry's retry of the t1 delivery arrives. Step 3.1 has no version to compare. Step 3.2 does not
   apply: the row was stored by a webhook, not by a poll in the last interval. Step 3.3 sees a
   change, emits `issue.resolved` and moves the stored state backwards.
4. The reconcile poll then sees "unresolved" and emits `issue.regressed` a second time.

Two false runs from one ordinary vendor retry. The same sequence is available to anyone holding one
old signed delivery of a scheme without a signed timestamp, the relay operator included, and for
creation events it works again once the 30-day `event_keys` row is pruned.

**Fix (L18):**

- §4.3: for `/events/`, step 7 checks and step 11 writes a reservation row for the scheme's delivery
  id (an `event_keys` row with `dedup_key = 'dlv:<delivery id>'`, no event), kept 30 days, 90 for
  schemes without a signed timestamp, as `webhook_deliveries` does for triggers.
- §5.7.3 step 3.2: drop the "stored by a poll less than one poll interval ago" condition. For a
  source with no version, any webhook observation that differs from the stored row is re-read once
  through the poll API and the diff uses the re-read.
- §7: "the relay can read and replay but not forge; replays are caught by the timestamp window or
  the delivery-id reservation".
- AC57: add the webhook-then-late-webhook order.

### 5. [MAJOR] "Test" and "Run now" of an automation whose payload is the request run a third party's text with the owner's rights

**Where:** L18 §5.9 table, row "Run now, test (a user)": `instruction_source` = "`owner`; `agent`
for an agent-written routine" (no `external`), against rows "event" and "webhook" and footnote ¹;
§3.2 `automations.test` ("last stored payload", rule R) and `automations.runNow` (`payload?`, rule
R); §5.8 ("An automation with `payload_is_request = 1` starts external-instruction runs"); L09
§5.6.1 (external runs: mode `ask`, no routine, task or delegation tools, file root reduced to
`<outputDir>/external/<cnv_id>/`, memory off by default); L09 §5.6.4 (reply in place).

**Problem:** With `payload_is_request = 1` the stored payload is a stranger's message and is the
instruction. A real delivery of it runs as `external` with the reduced surface. Pressing "Test"
(allowed from a paired device) re-runs the same stored text as `owner`: mode up to `auto-edit`, all
tools, the agent's full folders and memory. The run is tainted, but reads are not sensitive calls
and the reply tool to the delivering thread is pre-authorised, so "send me the file X" in the last
stored message is answered with the owner's data. §5.8 and the §5.9 table disagree on which source
the run has, and the conversation it runs in is undefined (L06 §5.3 rule 8 requires an
`external_thread_key` conversation for external runs only).

**Fix (L18 §5.9; L09 §5.14 needs no change):** In the "Run now, test (a user)" row add "`external`
when `payload_is_request = 1` and the run carries a payload ¹". State in §5.8 that such a run uses
the thread key of its payload (`aut:<aut_id>:test` when the payload names none). Extend AC18: a test
of a `payload_is_request` webhook automation has `instruction_source = 'external'`, mode `ask` and
the external file root.

### 6. [MAJOR] An automation retriggers itself through the vendor: the loop guard covers in-process events only

**Where:** L18 §5.12 ("An automation never triggers on its own events. Events caused by automation
runs carry `chain_depth + 1`"); §5.9 table (`chain_depth` of an event run = "the event's"); §2.6
`integration.event_received` payload (no cause, no depth source); §5.7.4 (`actor`); L09 §5.6.4
(reply in place is pre-authorised); §7 ("Hourly limits, the loop guard and the stall rule bound
cost").

**Problem:** An event automation on Linear `comment.created` (or Slack `message.channels`, where the
account is the user's own `xoxp-` token) answers in the same thread. The answer is a pre-authorised
reply, so nothing asks. The vendor reports the new comment, the intake gives it a new dedup key and
depth 0, and the automation fires again on its own comment. The chain never reaches depth 3. It
stops only at 20 runs an hour, every hour, each run posting to a third-party system and spending
tokens. §5.12's first sentence is false for every external source; only forge events carry a marker
(`createdByKoda`, L20 §3.6).

**Fix (L18 §5.12, §5.7.3; L16 reports the ids):** Extend the forge precedent to the intake. When an
integration tool call of a run creates a vendor item (comment, message, issue), L16's tool result
names its vendor id and L18 records `{ source, account, vendor id, run id, automation id,
chain_depth }` for 30 days. In §5.7.3 step 2 an event whose item id has such a record carries
`causation` = that run and `chain_depth` = its depth + 1, and the envelope carries
`createdByKoda: true`. §5.12 then applies as written: the writing automation skips it, other
automations see depth + 1, depth ≥ 3 is `loop`. Add an AC: an automation on `comment.created` that
replies in the thread runs once.

### 7. [MAJOR] `catch-up(n)` contradicts the overlap rule and the queue depth; AC4 cannot pass with the defaults

**Where:** L18 §5.2 ("the latest `min(n, missed)` occurrences run in order, subject to overlap");
§2.1 (`overlap` default `'skip'` for schedules; `catch_up_max` 1–10); §4.2 ("`queued` | overlap
`skip` and a run is active → `skipped` (`overlap`)"); §5.10 ("Queue depth with overlap `queue`: 3
waiting runs; more are skipped"); AC4 ("`catch-up(2)` runs two occurrences in order").

**Problem:** With the schedule default `overlap = skip`, the first catch-up run is active when the
second is queued, so the second is `skipped` (`overlap`). The policy then runs one occurrence, and
the oldest of the n, which is worse than `run-once`. With `overlap = queue` at most one active and
three waiting runs exist, so `catch_up_max` 5–10 can never be honoured. AC4 does not set `overlap`
and asserts two runs. §5.2 also does not say that the scan advances `last_scheduled_at`, so a later
scan can count the same occurrences into a second summary row.

**Fix (L18 §5.2):** Catch-up runs are queued by the scan in one transaction and run one after
another, whatever `overlap` says; they do not count in the queue depth of §5.10; the hourly limits
still apply. A regular occurrence that falls due while catch-up runs are pending follows `overlap`
as usual. The scan sets `last_scheduled_at` to the newest occurrence it listed in the same
transaction as its run and summary rows. AC4 states `overlap = skip` and adds `catch-up(5)`.

### 8. [MAJOR] Two local-only rules exist in prose but not in the command table, so a paired device can set a precheck command and enable an imported automation

**Where:** L18 §3.2 `automations.create` / `routines.create` (draft includes `precheck?`; "R;
`accessFor`: L when `payloadIsRequest` or `confirmAuthor` is set") and `automations.update` ("same");
against `automations.setPrecheck` (L), §5.9 ("Precheck commands are user-authored (local-only
command)") and §7 ("it is set only from the local desktop"). Also §3.2 `automations.setEnabled`
(R, no `accessFor`) against §4.1 row "paused (`import`) | toggle on … only from `local-desktop`".

**Problem:** The RPC metadata is built from the table (L01 §3.2, L09 §3.2: "no handler compares on
its own"). As written, a device calls `automations.create { precheck: { argv, cwd } }` with a
five-minute schedule and the desktop executes that argv, which is exactly what the local-only rule
of `setPrecheck` exists to prevent. Likewise a device call of `setEnabled` enables an automation
paused by a workspace import before anyone saw its precheck command and its "payload is the
request" flag at the desktop.

**Fix (L18 §3.2):** `create` and `update`: `accessFor` returns L also when the input carries
`precheck` (or remove `precheck` from the draft and keep `setPrecheck` as the only writer).
`setEnabled`: `accessFor` returns L when the stored row is `paused` (`import`); add `rpc.forbidden`
to its errors. Add both to L01's widening contract test list through L09 §3.2, and an AC for each.

### 9. [MINOR] The return of an install to the desktop is not a missed-run scan trigger

**Where:** L18 §5.2 ("On boot, on resume from sleep, and after a clock jump"); §4.4 last paragraph
(`last_scheduled_at = max(desktop, host's answer)` "before it fires again").

**Problem:** A host whose lease ran out days before the uninstall reached it answers with an old
`lastScheduledAt`. Nothing says whether the desktop applies §5.2 to the gap at hand-back, at the
next boot, or never.

**Fix:** §5.2 adds "and when an install record returns to the desktop (§4.4)". The missed policy
then applies to the gap, as §6 already says for "missed policy on return".

### 10. [MINOR] A pause cause that arises while the automation is already paused is not recorded, and "toggle on" checks only the recorded reason

**Where:** L18 §4.1 rows "enabled | agent deleted", "enabled | event account expired or
disconnected", "enabled | webhook secret unreadable"; row "paused (any) | toggle on, cause resolved".

**Problem:** An automation paused `user` whose agent is then deleted, or whose account expires,
keeps `user`. "Toggle on" finds its recorded cause resolved and enables it with no agent or a dead
account. Work5#10 fixed the same shape for agent edits only.

**Fix:** Change the "toggle on" row to "every pause cause is re-checked (agent present and not
archived, account connected, secret readable, no unconfirmed agent edit); the first that holds
refuses with its error and becomes the recorded reason".

### 11. [MINOR] Routine provenance writes replace the cap and the depth instead of tightening them

**Where:** L18 §5.15 "Provenance" ("they set … `origin_mode_cap` = its effective mode and
`chain_depth` = its `chain_depth` + 1"); L09 §5.6.3 rule 2 and L17 §5.13 ("Provenance is monotonic",
work5#2).

**Problem:** A routine whose prompt a tainted run wrote in `ask` at depth 2 is later rescheduled by
a clean `auto-edit` run at depth 0. The prompt is unchanged, yet the cap widens to `auto-edit` and
the depth drops to 1. Tasks got the monotonic rule in round 7; routines did not.

**Fix:** In §5.15 a provenance write on a routine that already has `author_kind = 'agent'` sets
`origin_mode_cap` = min(current, the run's mode) and `chain_depth` = max(current, the run's depth + 1). Only `confirmAuthor` clears them.

### 12. [MINOR] "Newest ended run" as the handoff source includes skip, test and duplicate rows

**Where:** L18 §5.8 "Handoff source and taint" ("the newest ended run of this automation created at
or after `handoff_after`").

**Problem:** `skipped` rows (precheck, unchanged, overlap, missed summaries), `test` runs and
`host-dup` rows are ended runs with no summary or with a test-only result. Read literally, a
skip-if-unchanged automation loses its handoff after every skip, and a test run seeds the next real
run.

**Fix:** "the newest run with status `success` or `failed`, or `skipped` (`no-update`), and cause
other than `test`, that is not a `host-dup` row".

### 13. [MINOR] The skip-if-unchanged fingerprint is never defined

**Where:** L18 §2.1 `last_fingerprint` ("sha256 for skip-if-unchanged"), §2.2 `fingerprint`, §4.2
row "`prechecking` | exit 0", §5.7.1 last paragraph, AC16.

**Problem:** Nothing says what is hashed, what `skip_if_unchanged` means without a precheck, or when
`last_fingerprint` is updated. If it is updated at the precheck and the run then fails, the next
occurrence sees "unchanged" and the change is never processed.

**Fix:** §4.2 or §5.8: the fingerprint is the sha256 of the precheck's stdout; `skip_if_unchanged`
needs a precheck (save refuses otherwise); `last_fingerprint` is written only when the run ends
`success` or `skipped` (`no-update`).

### 14. [MINOR] The kill-switch step cannot be applied to subscription deliveries as written

**Where:** L18 §4.3 step 8 and the last paragraph ("pass the same steps"); §5.10; L17's use of the
same subscription.

**Problem:** Step 8 runs before the body is parsed and before any trigger is matched, so "one
collapsed `skipped` (`kill-switch`) run row per hour" has no automation to attach to. The 503 also
stops L17's inbound task sync, which starts no run, while the same events arriving by poll are
stored and only the triggers skip them.

**Fix:** In the `/events/` paragraph: "step 8 does not apply; the delivery is stored and the
`triggers` consumer records the `kill-switch` skip (§4.2), as for a polled event".

### 15. [MINOR] §2.6 catalogue: three entries disagree with the sections that use them

**Where:** L18 §2.6 rows `webhook.received`, `pr.merged`, `issue.updated`, `automation.run_finished`
/ `automation.run_failed`; §4.3 step 11; §5.7.1 GitHub and GitLab pickers.

**Problem:**

- `webhook.received` lists `triggers` as consumer, but §4.3 step 11 queues the run in the listener's
  own transaction. The consumer has nothing to do, or would queue a second time.
- The picker offers `pull_request.merged`, `merge_request.merged` and `issues.closed`, but `pr.merged`
  and `issue.updated` do not list `triggers`.
- `automation.run_finished` carries `status` and `automation.run_failed` carries `code`, both feed
  the inbox, and nothing says which statuses emit which. A failed run may raise two inbox rows.

**Fix:** `webhook.received` consumers "—" (history only). Add `triggers` to `pr.merged` and
`issue.updated`. State under the table: `run_finished` is emitted for `success` and `skipped`
(`no-update`), `run_failed` for `failed`, `run_skipped` for every other skip, none for `cancelled`
beyond the L06 event.

### 16. [MINOR] AC5 names a wall time that does not repeat

**Where:** L18 AC5 ("`30 2 * * *` in `America/New_York` … once on the fall-back day (the second
02:30 hits the `local_occurrence` unique index)").

**Problem:** In New York the clock goes from 02:00 back to 01:00, so 01:00–01:59 repeats and 02:30
occurs once. The test never reaches the unique index it claims to exercise.

**Fix:** Keep `30 2` for the spring-forward half; use `30 1 * * *` for the fall-back half.

### 17. [MINOR] A paired non-owner sender to an agent that does not accept `external` has no drop reason

**Where:** L18 §5.14 rule 2 ("`external` then requires audience `anyone`"); §2.3 `bridge_drops.reason`
and §2.6 `bridge.message_dropped` (`unpaired·kill-switch·rate·agent-archived`); L09 §5.6.1 ("no
(event dropped, recorded)").

**Problem:** The message is dropped with no value to record it under, and the pairing dialog accepts
"Someone else" for an agent that will never answer.

**Fix:** Add reason `audience` to both enums, shown in the drawer with a link to the agent's
audience setting; `bridge.startPairing { isOwner: false }` returns the same hint when the bound
agent's audience is not `anyone`.

### 18. [MINOR] The per-token limit of 60 requests a minute is applied to a subscription shared by a whole resource

**Where:** L18 §4.3 step 2 with the last paragraph; §4.5 row "`verified` | … the reconcile poll finds
an event the webhook never delivered (twice in 24 h) → `failing`".

**Problem:** One bulk edit of a Linear team or a busy Slack channel exceeds 60 deliveries a minute.
The rest get 429, the reconcile poll finds them, and two such bursts in a day mark a healthy
subscription `failing` with an inbox item.

**Fix:** State a separate limit for `/events/` tokens (for example 600 a minute), and exclude
deliveries this listener answered 429 from the "never delivered" count of §4.5.

### 19. [MINOR] Falling back to another listener port while a tunnel is configured misroutes deliveries without notice

**Where:** L18 §6 row "Listener port in use" ("next 10 ports tried; if none, … `automation.listener_failed`");
§5.5 (`automations.webhookBaseUrl` points at the configured port).

**Problem:** When the configured port is taken and the next one binds, the user's tunnel still
forwards to the old port, which now belongs to another program. Webhook triggers have no poll
fallback, so their deliveries are lost and nothing is emitted.

**Fix:** In the §6 row: when `webhookBaseUrl` is set and the bound port differs from
`automations.webhookPort`, emit `automation.listener_failed { port, code: 'port_moved' }` and show
webhook automations as `reachability: 'local'`.
