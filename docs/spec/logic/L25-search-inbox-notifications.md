# L25 — Search, inbox and notifications

Milestones M1 (search over agents and conversations, inbox shell), M3 (the `needs_you` table,
`needsYou.list`/`count` and its `run:` and `apr:` producers, R106) and M7 (full index, inbox from
events, `push:` and `home:` needs-you keys, notifications, the badge). Modules `core/search`,
`core/inbox`, `core/notifications` (R4113); OS delivery in main. Depends on L01 (main bridge, deep
links), L02 (FTS5, read workers), L06 (messages, read markers, runs), L09 (approvals), L18 (`events`
and the event catalogue), L24 (paired devices, escalation push), L26 (settings).

## 1. Purpose and scope

Covers quick search (one FTS5 index over agents, conversations, messages, tasks, artifacts,
automations, repos and pull requests; ranking; scopes; in-conversation search; removal of deleted
things), the inbox as a projection of domain events (every `InboxItem` kind, read and snooze state,
coalescing, deep links, item actions, decisions answered from the inbox), the **needs-you
projection** (everything blocked on the user, one definition for the status bar, badge, inbox
filter, search home and escalation), OS notifications (preferences, suppression while the user is
active, do-not-disturb, sound, app badge), and the inbox unread counts.

Not covered: what produces events (L18 catalogue and their owners), approval semantics (L09),
conversation read markers and unread counts (L06 §5.10), the escalation push to devices (L24
§5.10), task counts (L17 §3.1), command palette commands (they stay in the renderer, §5.3).

Screens: quick search dialog (08), `/inbox` (14), status bar bell and needs-you item (03), sidebar
Inbox badge (02), Settings → Notifications (13), OS notification centre, dock/taskbar badge.

## 2. Data model

### 2.1 Search index

`search_fts` is an FTS5 table with external content kept by triggers from `search_docs`:

| `search_docs` column | Type    | Null | Notes                                                                                                                  |
| -------------------- | ------- | ---- | ---------------------------------------------------------------------------------------------------------------------- |
| `rowid`              | INTEGER | no   | integer primary key: a declared column named `rowid` (the rowid alias L02 §2.1 requires), the FTS external-content key |
| `kind`               | TEXT    | no   | `agent·conversation·message·task·artifact·automation·repo·pull_request`                                                |
| `entity_id`          | TEXT    | no   | id of the entity (`msg_` for messages)                                                                                 |
| `parent_id`          | TEXT    | yes  | conversation of a message, repo of a PR                                                                                |
| `title`              | TEXT    | no   | normalised display title (≤ 300 chars)                                                                                 |
| `body`               | TEXT    | no   | searchable text (≤ 32 KB per row; longer text is cut)                                                                  |
| `keywords`           | TEXT    | no   | key, labels, role, branch, member names, `#number`                                                                     |
| `updated_at`         | INTEGER | no   | for recency                                                                                                            |
| `hidden`             | INTEGER | no   | 1 for hidden conversations, archived agents                                                                            |

UNIQUE `(kind, entity_id)`; index `(kind, updated_at DESC)`, `(parent_id)`. FTS5 options:
`tokenize = 'unicode61 remove_diacritics 2'`, `prefix = '2 3'`, columns `title, body, keywords`.
A second FTS5 table `search_titles_tri` (`tokenize = 'trigram remove_diacritics 1'`, so infixes fold
accents like words do; migration `20261214000800_search_trigram_fold`) over `title` only serves
infix matches of 3+ characters. Both are derived and can be rebuilt (`search.rebuild`). Both also index
`kind` (R4508, migration `20261229000200_search_kind`), so a search within one kind reads only the
documents of that kind. The word of the kind never matches a query and has no weight in the rank.

What feeds each kind: the `search` consumer reads the stored L18 events below and fetches the
text through the owner's read port `SearchSource.document(kind, entityId) → { title, body,
keywords, parentId?, hidden, updatedAt } | null` (`null` = the entity is gone: remove the row).
Owners implement it in `core/api/compose.ts`: L06 (conversation, message), L10 (agent, L10 §3.5),
L14 (artifact, L14 §3.3), L17 (task), L18 (automation), L20 (repo, pull_request). Indexing never
reads another module's tables. A document that reads another kind's entity (a conversation's keywords
hold its lead agent's name) is re-read when that entity changes: the source lists such entities
through `SearchSource.dependents(topic, entityId)`. Of an agent they hold only its name, so a row of
the `agents` topic re-reads them only when the name is not the indexed one (R5515).

| Kind         | Title                         | Body                                                    | Keywords                         | Source events (L18 §2.6)                            | Removed on                                     |
| ------------ | ----------------------------- | ------------------------------------------------------- | -------------------------------- | --------------------------------------------------- | ---------------------------------------------- |
| agent        | name                          | description, instructions first 2 KB                    | role, translated role key        | `agent.created`/`updated`/`archived`/`unarchived`   | `agent.deleted`                                |
| conversation | title (`#title` for channels) | —                                                       | tag, member names                | `conversation.created`, L06 change feed             | `conversation.deleted` (with its messages)     |
| message      | conversation title            | text blocks, code blocks, table cells, attachment names | author name                      | L06 final snapshot (L06 §11), topic `conversations` | `message.deleted`; its conversation's deletion |
| task         | title                         | description, comments                                   | `KODA-n`, labels, assignee name  | `task.*`                                            | never (tasks are not deleted, L17 §5.9)        |
| artifact     | title                         | summary, extracted text first 32 KB                     | extension, agent name            | `artifact.created`/`updated`/`moved`/`restored`     | `artifact.deleted`                             |
| automation   | name                          | description, prompt                                     | trigger label, agent name        | `automation.created`/`updated`                      | `automation.deleted`                           |
| repo         | `owner/name`                  | —                                                       | worktree branches                | `repo.added`, `git.branch_created`                  | `repo.removed` (with its pull requests)        |
| pull_request | title                         | body first 4 KB                                         | `#number`, author, source branch | `pr.*`                                              | its repo's removal                             |

Removal deletes by `(kind, entity_id)` and, for a conversation or repo, every row whose `parent_id`
is that entity, in the consumer's transaction, so a deleted transcript stops matching at once.

**M1 (before the L18 event consumer exists).** The indexer follows the change feed instead: each
`SearchSource` also names the feed topic its entities are written under and lists its live ids
(`entityIds()`). The indexer keeps its feed position in `kernel_meta` (`search.cursor`) with the
sorted list of registered kinds (`search.kinds`). Each feed row whose topic belongs to a source
calls `document()` and upserts or removes the row. A missing cursor, a changed kind or projection
version, or a feed position older than the pruned feed triggers a rebuild from `entityIds()`.
A rebuild and a change of many documents take several short writes (R5505). A search waits for the
changes that were committed before it, but not for a rebuild. A cut rebuild starts again.
Tasks and automations use the same way: their sources follow the topics `tasks` and `automations`,
so a comment, a label and a rename reach the index with the row they changed. There is no `search`
event consumer (R4264). Two new kinds change `search.kinds`, so the index is rebuilt once.
Queries run in a reader thread (L02 §5.3, R5495). The index follows the feed in the call that wrote,
so a search finds every write that came before it. Sources register before startup.

A source that changes how it produces indexed text without a change to its entities marks the
new projection version in that list. For example, `agent,artifact` becomes `agent,artifact@2`
when the artifact body stops repeating the automatic summary (L14 §3.3). This upgrades the
derived index once from all registered sources. Subsequent starts reuse it and follow the feed.

**Mirrored sessions** (remote-Core hosts, L24b §5.16) are indexed exactly like local ones: their
conversations and messages enter `search_docs` through the same events and the same L06
`SearchSource.document`, and results open the desktop's mirror. Host-origin content is searchable
text only; search never executes or follows anything in it, and its snippets are plain text with
match ranges, like every other snippet (§3).

### 2.2 `inbox_items`

| Column                                                                | Type    | Null | Default | Notes                                                                               |
| --------------------------------------------------------------------- | ------- | ---- | ------- | ----------------------------------------------------------------------------------- |
| `id`                                                                  | TEXT    | no   |         | PK, `inb_`                                                                          |
| `kind`                                                                | TEXT    | no   |         | `decision·mention·finished·failed·automation·review·notice`                         |
| `variant`                                                             | TEXT    | yes  |         | selects the item's actions (§5.2.1)                                                 |
| `title_key`                                                           | TEXT    | no   |         | message key (L00 §4.5)                                                              |
| `title_params`                                                        | TEXT    | no   | `'{}'`  | JSON                                                                                |
| `body_key`                                                            | TEXT    | yes  |         | key, or null when `body_text` is used                                               |
| `body_params`                                                         | TEXT    | no   | `'{}'`  |                                                                                     |
| `body_text`                                                           | TEXT    | yes  |         | model output, ≤ 280 chars                                                           |
| `detail`                                                              | TEXT    | yes  |         | ≤ 4,000 chars: decision details, summary, error log                                 |
| `agent_id`                                                            | TEXT    | yes  |         | FK ON DELETE SET NULL                                                               |
| `href`                                                                | TEXT    | no   |         | in-app route (§5.6)                                                                 |
| `source`                                                              | TEXT    | yes  |         | `#launch`, `acme/web #412`, `KODA-41`, automation name                              |
| `approval_id`                                                         | TEXT    | yes  |         | for approval-backed `decision` items                                                |
| `resolved_option_id`                                                  | TEXT    | yes  |         | set when answered anywhere                                                          |
| `needs_you_key`                                                       | TEXT    | yes  |         | the `needs_you.key` this item represents while it is pending (§5.13)                |
| `coalesce_key`                                                        | TEXT    | yes  |         | §5.5                                                                                |
| `count`                                                               | INTEGER | no   | 1       | occurrences coalesced                                                               |
| `event_seq`                                                           | INTEGER | no   |         | latest `events.seq` (L18)                                                           |
| `conversation_id`, `message_id`, `task_id`, `automation_id`, `run_id` | TEXT    | yes  |         | refs (`message_id` is the run's last agent message, for Retry)                      |
| `at`                                                                  | INTEGER | no   |         | latest occurrence                                                                   |
| `read_at`                                                             | INTEGER | yes  |         | null = unread                                                                       |
| `snoozed_until`                                                       | INTEGER | yes  |         |                                                                                     |
| `created_at`                                                          | INTEGER | no   |         |                                                                                     |
| `settled_at`                                                          | INTEGER | yes  |         | its subject is over, or the person cleared it: it is in no list and no count (§4.1) |

Indexes: `(read_at, at DESC)`, `(kind, read_at)`, partial UNIQUE `(coalesce_key)` where
`read_at IS NULL AND snoozed_until IS NULL`, `(approval_id)`, `(needs_you_key)`, partial
`(settled_at)` where it is set. Retention (ADR 0213): settled items one day, so their notification can
still be withdrawn; read items 7 days after they were read, and the newest 50 of them; unread 90 days;
at most 5,000 rows (oldest read first); an item
whose `needs_you_key` is still pending, or that is still snoozed, is never pruned (R4742). A key
without a row (§4.1) is pending while its item is unread. The daily
`storage.retention` job (L02 §5.7) applies it.

### 2.3 `notification_log`

| Column          | Type    | Notes                                              |
| --------------- | ------- | -------------------------------------------------- |
| `inbox_item_id` | TEXT    | FK CASCADE                                         |
| `target`        | TEXT    | `os`·`device:<dev_id>`                             |
| `state`         | TEXT    | `shown·suppressed·escalated·failed`                |
| `reason`        | TEXT    | null, or `active·dnd·visible·os-denied·preference` |
| `at`            | INTEGER |                                                    |

PK `(inbox_item_id, target)`. Conversation read markers are L06's (`conversations.last_read_ord`,
`unread_count`); this document keeps none.

### 2.4 `needs_you` (projection)

One row per thing blocked on the user, rebuilt by `needs-you.rebuild` at boot when the consumer's
cursor is missing, from runs, pending approvals, L17's held pushes (`HeldPushSource`, L17 §3.5) and
L24b's failed deferred home writes (`DeferredWriteSource`, L24b §5.19; it includes waiting deferred
`delegate` calls, L24b §3.1). A rebuilt row takes `pending_since` from the run's last state change
(for `push:` rows the source's `oldestAt`, for `home:` rows its `recordedAt`) and `inbox_item_id`
from the unread or snoozed inbox item that carries the same `needs_you_key` (null when none).

| Column                                   | Type    | Null | Notes                                                                                                                                                                                  |
| ---------------------------------------- | ------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`                                    | TEXT    | no   | PK: `run:<run_id>`; `apr:<approval_id>` for an approval that does not block a run; `push:<tsk_id>` for a task's held pushes; `home:<call_id>` for a failed deferred home write (§5.13) |
| `reason`                                 | TEXT    | no   | `approval·input·expired·budget·credentials·runtime·storage·usage·unknown·interrupted·push·deferred` (§5.13)                                                                            |
| `run_id`                                 | TEXT    | yes  |                                                                                                                                                                                        |
| `approval_id`                            | TEXT    | yes  | the open approval, when `reason = approval`                                                                                                                                            |
| `agent_id`, `conversation_id`, `task_id` | TEXT    | yes  |                                                                                                                                                                                        |
| `inbox_item_id`                          | TEXT    | yes  | the item that shows it                                                                                                                                                                 |
| `title_key`                              | TEXT    | no   | as the inbox item                                                                                                                                                                      |
| `title_params`                           | TEXT    | no   | JSON                                                                                                                                                                                   |
| `href`                                   | TEXT    | no   |                                                                                                                                                                                        |
| `pending_since`                          | INTEGER | no   | when the run first became blocked on the user in this episode                                                                                                                          |
| `expires_at`                             | INTEGER | yes  | approval expiry (L09 §5.8), when known                                                                                                                                                 |

Index `(pending_since)`.

## 3. Contract

Principal rules: R = `remote-allowed`, L = `local-only`.

### 3.1 Queries

| Name                    | Input                                                                                                             | Output                                                           | Rule |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---- |
| `search.query`          | `{ q (1–200 chars), scope?: GroupId·'channels'·'messages', limit? (per group, 1–50; default 5 without a scope) }` | `{ groups: { id, total, items: SearchHit[] }[] }`                | R    |
| `search.inConversation` | `{ conversationId, q, cursor?, limit? (≤ 100) }`                                                                  | page of `{ messageId, snippet, ranges, at }`, newest first       | R    |
| `search.home`           | `{}`                                                                                                              | `{ needsYou: SearchHit[] (≤ 4, from the needs-you projection) }` | R    |
| `inbox.list`            | `{ filter: all·needs-you·mentions·finished·failed, showRead?, cursor?, limit? (≤ 100, default 50) }`              | page of `InboxItem` sorted as §5.4                               | R    |
| `inbox.counts`          | `{}`                                                                                                              | `{ all, needsYou, mentions, finished, failed }` (§5.7)           | R    |
| `inbox.latest`          | `{ count? (≤ 10, default 5) }`                                                                                    | `InboxItem[]` for the status bar bell                            | R    |
| `needsYou.list`         | `{ cursor?, limit? (≤ 100, default 50) }`                                                                         | page of `NeedsYouItem`, oldest `pendingSince` first              | R    |
| `needsYou.count`        | `{}`                                                                                                              | `{ count, oldestPendingSince? }`                                 | R    |

`SearchHit` = `{ id, kind, entityId, title, subtitle?, ranges: [start, end][], snippet?, snippetRanges?, at?,
href, score }`. The renderer maps `kind` to its existing `Leading` and `Meta`. `title` is a plain
string (the indexed title, ≤ 300 chars, data rather than prose) and `ranges` index into it;
`subtitle` is `Text` (L00 §4.5). At M1 a hit is an agent or a conversation; other kinds join at
their milestones. M4 adds artifact results, plain-text `snippet` and half-open UTF-16
`snippetRanges` measured from its start. Message hits keep the conversation deep link. `search.query`
scopes are the Core's groups (`GroupId`: agents, conversations, tasks, automations, artifacts,
projects), `channels` and `messages`; `commands` and `settings` are renderer-side only (§5.3) and
never sent. A scope whose kind is not indexed yet returns no groups.
`NeedsYouItem` = `{ key, reason, runId?, approvalId?, agentId?, conversationId?, taskId?,
inboxItemId?, title: Text, href, pendingSince, expiresAt? }`.

### 3.2 Commands

| Name                        | Input                                                                                                                                                                                                                                                                     | Rule | Errors                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------- |
| `inbox.markRead`            | `{ ids (1–500), read: boolean }` → `{ ok: true }`                                                                                                                                                                                                                         | R    |                                       |
| `inbox.markAllRead`         | `{ filter }` → `{ ok: true }`                                                                                                                                                                                                                                             | R    |                                       |
| `inbox.clear`               | `{ filter }` → `{ ok: true }`. The read items of the filter leave the inbox; one whose needs-you row is still there stays (R5895)                                                                                                                                         | R    |                                       |
| `inbox.snooze`              | `{ id, until? }` (default now + 3 h; 15 min–7 days) → `{ until }`                                                                                                                                                                                                         | R    | `inbox.snooze_range`, `rpc.not_found` |
| `inbox.unsnooze`            | `{ id }` → `{ ok: true }`                                                                                                                                                                                                                                                 | R    | `rpc.not_found`                       |
| `notifications.test`        | `{ kind }` (the Settings "Preview")                                                                                                                                                                                                                                       | L    |                                       |
| `notifications.status`      | `{}` → `{ blocked }`: the system refused the last notification that it got (R5664). A query with the topic `inbox`                                                                                                                                                        | R    |                                       |
| `notifications.setPresence` | `{ windowId, focused, visibleRoute, lastInputAt }` → `{ ok: true }`. On the desktop main sends the bridge message `presence` (L01 §3.6) to the same handler. The procedure serves dev attach and tests, where main is absent. A `windowId` is bound to its client (R4102) | L    |                                       |
| `search.rebuild`            | `{}`                                                                                                                                                                                                                                                                      | L    |                                       |

The inbox read, clear and snooze commands change only the user's own read state and need device scope
`read` (L24 §5.6), like the queries. `InboxItem.decision` is there while the approval waits, never for a
form or for an item of several requests (§5.5). An answered approval has no item (§4.1), so
`resolvedOptionId` is not set any more. The ids of §9 are what the commands of `actions` (§5.2.1) take (R4512).

There is no inbox-specific answer command. A `decision` item backed by an approval is answered with
`approvals.answer` (L09 §3.2) using its `approval_id`; one backed by an agent input (form, choice)
is answered with the L08 input command for that request; item actions (§5.2.1) call the owner's
command named there. Conversation read state uses L06 `conversations.markRead`.

### 3.3 Streams

None: clients follow the change feed (`inbox`, `conversations`, `conversation:<id>`); main
subscribes to the internal `notifications` channel (§5.9).

### 3.4 Events

Consumes the L18 catalogue through durable consumers `inbox` and `needs-you`. Notifications follow the
inbox's own rows, because items come from several writers and not all of them have an event (R4260).
Search follows the change feed (§2.1). Emits bus-only (L18 §2.6): `inbox.item_created { itemId, kind }`, `inbox.changed
{ unread }` on any inbox mutation, `needs_you.changed { count }` on any projection change. Also
consumes, in process, `app.started` (L29 §3): with `previousVersion` set, the renderer shows the
"What's new" toast of L29 (§5.10 suppression does not apply; no inbox item, no OS notification).

At M3 the `inbox` and `needs-you` consumers read the stored `events` rows after their own cursor
(`kernel_meta` keys `consumer.inbox`, `consumer.needs-you`, rows of `event_cursors` from M7 on, L18
§2.5, R4104), woken by the change feed's `feed.appended` and at boot. A batch commits with its
cursor; the `inbox` consumer runs first so a row finds the item that stands for it. A row is derived
from the current state of its run or approval (not from the event alone), so a replay changes
nothing. A missing `needs-you` cursor runs the rebuild of §2.4 and takes the events head as its
cursor. A handler that throws stops its batch at that event without moving the cursor past it; the
batch is tried again at the next wake-up or after 1 s, at most 3 times in all, after which the event
is passed over with a warning and the rebuild of §2.4 runs. Boot runs that rebuild once after
catching up, so the rows match the stores whatever an earlier process passed over (adv-m3 #14).

## 4. State machines

### 4.1 Inbox item

| State                                                                                             | Event                                                                                                | Next                                                                                            | Who               |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------- |
| —                                                                                                 | mapped event (§5.2), no unread unsnoozed item with the same `coalesce_key`                           | unread                                                                                          | system            |
| unread                                                                                            | mapped event with the same `coalesce_key`                                                            | unread, `count + 1`, `at`/body updated                                                          | system            |
| unread. The target conversation counts as opened when it is on screen in a focused window (R5894) | mark read, open the item, open its target conversation                                               | read. The target conversation counts as opened when it is on screen in a focused window (R5894) | user (any device) |
| read                                                                                              | mark unread                                                                                          | unread                                                                                          | user              |
| unread·read                                                                                       | snooze                                                                                               | snoozed (hidden from lists and inbox counts)                                                    | user              |
| snoozed                                                                                           | `snoozed_until` passes, or unsnooze                                                                  | unread (no new notification)                                                                    | system, user      |
| unread (`decision`)                                                                               | approval resolved anywhere, or the input answered (`run.resumed`)                                    | settled, `resolved_option_id` set when known                                                    | user, system      |
| unread (`decision`, form)                                                                         | the run ends (`run.completed`·`failed`·`cancelled`)                                                  | settled                                                                                         | system            |
| unread (`decision`)                                                                               | approval expired (L09)                                                                               | settled; a `failed` item variant `approval-expired` is created for the held run                 | system            |
| unread (`failed`, held)                                                                           | the run leaves the hold                                                                              | settled                                                                                         | system            |
| unread (`decision` with `needs_you_key`)                                                          | its needs-you row is removed (§5.13; for example "Send all", "Discard", "Run it now")                | settled                                                                                         | system            |
| unread (`decision`, `rule_pending`)                                                               | the rule is confirmed or rejected (`rule.updated` leaving `pending_confirmation`, or `rule.deleted`) | settled                                                                                         | system            |
| unread (`failed`, `interrupted`)                                                                  | the run leaves `interrupted` (resumed) or ends                                                       | settled                                                                                         | system            |
| read                                                                                              | `inbox.clear`                                                                                        | settled                                                                                         | user              |
| read                                                                                              | a new item with the same `coalesce_key`                                                              | settled: the new item says what there is to say                                                 | system            |
| any                                                                                               | retention passes                                                                                     | deleted                                                                                         | system            |

**Settled** (ADR 0213) is the end of an item whose subject is over, read or not. It leaves every list,
count and filter at once, and does not become history: "Earlier" has the news that the person read, and
nothing that they decided. What was decided stays where it belongs: the card in the chat, the run and the
audit log (L09 §5.17). The rows of §5.2 that say an item "ends", is "closed" or is "marked read" by
something other than the person settle it.

A pending `decision` cannot be marked read: `markRead` keeps it unread while its `needs_you_key` is
pending (reason: "needs you" must stay visible until answered). Snoozing a pending `decision` is
clamped to its approval's `expires_at` (the command returns the clamped `until`), and the item stays
in the needs-you projection and count while snoozed.

The needs-you consumer settles the item of a removed row in the transaction that removes the row
(it holds `inbox_item_id`), so a `decision` never outlives the thing it asks about (tasks-usage
#16). A run can go from one block to the next at once: the unread `failed` items of its key that say
something else than its present state are settled as well (R4717). `needs-you.rebuild` ends with
the live items whose row is gone, because a restore and an import end work without an event (R4718).
Only keys of the families that have rows count (`run:`, `apr:`, `push:`, `home:`): the review of changed MCP
tools carries a key without a row, and only its owner settles it (R4741).
`run.held` and `run.interrupted` create an item only while the run is still in that state when the
event is read.

### 4.2 Notification

| State            | Event                                                 | Next                                                  |
| ---------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| —                | item created or coalesced, preference on for its kind | pending                                               |
| pending          | user active in Koda (§5.10)                           | suppressed (`active`); in-app toast by the renderer   |
| pending          | do-not-disturb window                                 | suppressed (`dnd`)                                    |
| pending          | target route visible in a focused window              | suppressed (`visible`)                                |
| pending          | otherwise                                             | shown (main `Notification`)                           |
| shown·suppressed | escalation conditions of §5.11 met                    | escalated (L24 pushes; logged with `device:<id>`)     |
| any              | item read or resolved                                 | closed: OS notification withdrawn where the OS allows |

The Core decides in the transaction that writes the item and calls main after the commit. `shown` is
logged only after main answered. An item that happens again within 10 minutes of a notification that
was shown raises no second one; its row in the inbox still counts it (R4261).

## 5. Rules and limits

### 5.1 Search ranking

Register all shipped document kinds before the index catches up at startup (R373).
Artifact hits require a present file record and a visible owner at query time, including
the interval before an outstanding index deletion is consumed. Artifact feed changes
invalidate cached search queries along with agent and conversation changes.

Project hits (R2371) use one group for repository names and cached pulls.
Index at most the first 4,096 bytes of each pull body at a UTF-8 boundary.
Recheck the current account and document before returning text or a snippet.
The compound key `repoId#number` keeps equal numbers from different repositories
distinct. Treat an unscoped exact `#number` as a pull lookup. Other hash
prefixes keep the channel shortcut. Explicit scopes take precedence.

The palette leaves a single hash in the input while the next keystroke selects
a channel or a pull number (R3260). It reads local project pages and cache-only
pull summaries for recents. Typed results replace local hits, including after a
profile changes or a cached pull becomes unavailable. Opening the palette never
polls the forge.

1. Normalise the query (NFD, strip marks, lowercase) and read a scope prefix (`@ # > /`) as the UI
   does; `>` and `/` are answered by the renderer only.
2. Exact key hits first: `KODA-\d+` and `#\d+` resolve to the task or PR directly (score 1,000).
   Without a scope, a query that is only a task key searches
   the tasks, and one that is only a pull number searches the pulls (R4265).
3. Title tier: FTS5 prefix match on all tokens (`tok*` AND); for queries of 3+ characters, union
   the trigram infix matches. Each candidate is re-scored with the shared fuzzy scorer (moved from
   `features/search/lib/fuzzy.ts` to `contracts/lib/fuzzy.ts`), which also returns highlight
   `ranges`. Candidates whose fuzzy score is below the query length are dropped, as today. A query of
   several words also finds a title that has every word in another order: each word has to be one
   unbroken match, and the sum of their scores counts for three quarters (R4720).
   Each kind and tier reads at most 500 candidates, the last indexed first (R4508). A kind without
   documents is not asked.
4. Body tier: FTS5 `bm25(search_fts, 10.0, 1.0, 4.0)` on body and keywords; message hits fold
   into their conversation (best message per conversation, `snippet` of 120 chars around the match).
5. Final score = tier score × kind weight (agent 1.2, task 1.1, conversation 1.0, automation 1.0,
   pull_request 0.9, repo 0.9, artifact 0.9, message 0.7) × recency (1.0 for the last 7 days,
   decaying linearly to 0.6 at 365 days). Ties keep `updated_at` order.
6. Groups follow the UI order: Agents · Conversations (with message hits) · Tasks · Automations ·
   Artifacts (new group) · Projects & pull requests · Commands · Settings. Without a scope, at most
   `limit` per group (default 5); a scope returns up to `limit` (default 50, at most 50).

Hidden rows (archived agents, hidden run and worker conversations) are excluded unless scoped by
id.

`search.home` lists at most four things that wait for the user, one per subject. The one that expires
first comes first, then the one that waits longest.

M3 details (S2): message hits are a `conversation` hit (the contract's `SearchHit` has no
`message` kind) with `href` `/chat/<cnv>?message=<msg>` and the snippet as a raw `subtitle`; a
message counts only while its conversation's document exists and is not hidden, read at query
time. When the conversation itself also matches, the higher score wins. Scope `messages` returns
only message hits, in the conversations group. `messages.search` (L06 §3.1) reads the same index
(token prefixes on `body`, best bm25 first) for one conversation and pages by `ord`.

M4 projects the artifact ids from durable events because each artifact feed row identifies its
agent. The event position advances with the document changes, including removal on a missing or
deleted file. A rebuild advances both cursors together. Search filters current access before
counting or paging. Only returned message and artifact hits read excerpt text. A message also
keeps the original raw subtitle. Excerpt bounds preserve complete UTF-16 code points.

M1 details: the body-tier score is `qlen × s / (1 + s)` with `s = −bm25` (so a body hit never
outranks a full title hit) and has no highlight ranges; the `#` (channels) scope returns
conversations whose title starts with `#`; result hrefs are `/agents/<id>` and `/chat/<id>`.

### 5.2 Event → inbox mapping

**Account and MCP delivery (R1860).** Process account failures from the durable account
events, including scope changes. Keep the latest account failure title when grouping
consecutive errors and expirations. Require the recorded actor to match the principal.
Skip unreachable accounts and superseded failures. A managed grant rejection expires
only the account still bound to that generation in the grant writer. Its account event
owns the item. Standalone MCP failures use the system principal. A server link targets
`?mcp=<id>` and an account link targets `?integration=<id>&account=<id>` on
`/integrations`. Retain display names only, never handles, URLs, challenge text or error
details. The separate `inbox.token_expiring` notice uses `token-expiring:<acc>` in the
account transaction (event sequence zero, no durable failure event). Tool review and
sign-in requests remain with the writers that already create their items. A sign-in
decision supersedes an earlier authorization failure only for the exact same destination,
including when the consumer catches up after that decision is answered. See ADR 0113.

| Event (L18 §2.6)                                                                                                                                                                                       | Kind / variant                 | Title key                                                                                                                     | Coalesce key                                                    | Deep link                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------- |
| `approval.requested` (every L09 kind)                                                                                                                                                                  | `decision`                     | §5.2.2; `inbox.decision.many` `{ agent, count }` for several                                                                  | `ask:<cnv>:<agt>`, or `ask:<apr>` without a conversation        | `/chat/<cnv>?message=<msg>` of the first one that waits |
| `run.waiting` with `wait = input` (form, choice, sign-in, elicitation)                                                                                                                                 | `decision`                     | `inbox.form` `{ agent, title }`                                                                                               | `input:<run>:<waitSeq>`                                         | `/chat/<cnv>?message=<msg>`                             |
| `rule.pending_confirmation` (an "Always allow" from a device, L09 §5.8.3)                                                                                                                              | `decision`                     | `inbox.rule_pending` `{ agent }`                                                                                              | `rule:<rul>`                                                    | `/settings/safety`                                      |
| `run.completed` of a run whose agent named the user in a message (R5678)                                                                                                                               | `mention`                      | `inbox.mention` `{ agent, place }`                                                                                            | `mention:<cnv>`                                                 | `/chat/<cnv>?message=<msg>`                             |
| `task.commented` by an agent that named the user (R5678)                                                                                                                                               | `mention`                      | `inbox.task_mention` `{ agent, key }`                                                                                         | `mention:<tsk>`                                                 | `/tasks/<tsk>`                                          |
| `run.completed`, task-linked or background run not viewed                                                                                                                                              | `finished`                     | `inbox.run_finished` `{ agent }`                                                                                              | `finished:<cnv>`                                                | `/chat/<cnv>` or `/tasks/<tsk>`                         |
| `pr.merged` of an agent-authored PR                                                                                                                                                                    | `finished`                     | `inbox.pr_merged` `{ number }`                                                                                                | `pr:<rep>#<n>`                                                  | `/code/<rep>/pulls/<n>`                                 |
| `run.failed` of a run that is neither a worker run nor an automation's (its own row is below)                                                                                                          | `failed` / `run-failed`        | `inbox.run_failed` `{ agent }`, body: the error with its parameters (R5730)                                                   | `failed:<cnv>`                                                  | `/chat/<cnv>`                                           |
| `worker.failed` at depth 1 (the worker run's own `run.failed` creates no item)                                                                                                                         | `failed` / `run-failed`        | `inbox.run_failed` `{ agent }`, body as above                                                                                 | `failed:<parent cnv>`                                           | `/chat/<parent cnv>`                                    |
| `run.held` with reason `credentials`, `runtime-unavailable`, `storage` or `budget`, or `usage-limit` with `hold_until` null (§5.13 row 8)                                                              | `failed` / `held`              | `inbox.run_held.<reason>` `{ agent }`                                                                                         | `failed:<run>`                                                  | `/chat/<cnv>`                                           |
| `run.interrupted` with `autoResume = false` (L06 §6.1)                                                                                                                                                 | `failed` / `interrupted`       | `inbox.run_interrupted` `{ agent }`                                                                                           | `failed:<run>`                                                  | `/chat/<cnv>`                                           |
| `approval.expired`                                                                                                                                                                                     | `failed` / `approval-expired`  | `inbox.approval_expired` `{ agent }`                                                                                          | `failed:<run>`                                                  | `/chat/<cnv>`                                           |
| `budget.exceeded` with scope `agent-day` or `workspace-month`                                                                                                                                          | `failed` / `budget`            | `inbox.budget_reached.<scope>` `{ scope, agent? }`                                                                            | `budget:<scope>` (`budget:agent-day:<agt>`)                     | `/reports`                                              |
| `budget.warned`                                                                                                                                                                                        | `notice`                       | `inbox.budget_warned.<scope>` `{ scope, agent? }`                                                                             | `budget:<scope>` (`budget:agent-day:<agt>`, `budget:run:<run>`) | `/reports`                                              |
| `usage_alert.triggered`                                                                                                                                                                                | `notice`                       | `inbox.usage_alert` `{ provider, percent }`                                                                                   | `usage:<prv>:<window>`                                          | `/providers`                                            |
| `provider.credential_failed`                                                                                                                                                                           | `failed`                       | `inbox.provider_auth` `{ provider }`                                                                                          | `provider:<prv>`                                                | `/providers`                                            |
| `provider.defaults_changed`                                                                                                                                                                            | `notice`                       | `inbox.defaults_changed.<role>` `{ role, from, to }`, or `inbox.defaults_cleared.<role>` `{ role, from }` without a new model | `providers:defaults:<role>`                                     | `/providers`                                            |
| `automation.run_failed`, `automation.paused` with reason `failures`, `integration`, `secret` or `agent-missing` (another reason creates no item, and enabling the automation again resolves it, R4114) | `failed`                       | `inbox.automation_failed` / `inbox.automation_paused` `{ automation }`                                                        | `automation:<aut>`                                              | `/automations/<aut>`                                    |
| `automation.listener_failed`                                                                                                                                                                           | `failed`                       | `inbox.listener_failed` `{ port }`                                                                                            | `automation-listener`                                           | `/automations`                                          |
| `bridge.message_dropped` or `automation.run_skipped` with reason `audience` and `runtime` set (an external event not run for want of an external-runtime acknowledgement, L09 §5.6.1, L10 §5.5.1)      | `failed` / `external-runtime`  | `inbox.external_runtime_unacknowledged` `{ agent, runtime, target }`                                                          | `external-runtime:<agt>:<runtime>:<target>`                     | `/agents/<id>?dialog=audience`                          |
| `automation.run_finished` of a workspace automation with destination inbox (a routine of an agent that succeeded makes none, R5896)                                                                    | `automation`                   | `inbox.automation_result` `{ automation }`                                                                                    | `automation-result:<aut>`                                       | `/automations/<aut>?run=<arn>`                          |
| `integration.account_expired`, `integration.account_error`                                                                                                                                             | `failed`                       | `inbox.account_expired` / `inbox.account_error` `{ integration, account }`                                                    | `account:<acc>`                                                 | `/integrations`                                         |
| `mcp.server_failed`                                                                                                                                                                                    | `failed`                       | `inbox.mcp_failed` `{ server }`                                                                                               | `mcp:<srv>`                                                     | `/integrations`                                         |
| `mcp.tools_changed` with pending review (L15 §4.3)                                                                                                                                                     | `review`                       | `mcp.review_tools` `{ name }`                                                                                                 | `mcp-review:<integration>:<day>` (managed)                      | `/integrations`                                         |
| `mcp.auth_required` (standalone, R1860)                                                                                                                                                                | `failed`                       | `inbox.mcp_auth_required` `{ server }`                                                                                        | `mcp-auth:<srv>`                                                | `/integrations`                                         |
| `mcp.runtime_failed` (L15 §5.17)                                                                                                                                                                       | `failed`                       | `inbox.mcp_runtime_failed` `{ kind }`                                                                                         | `mcp-runtime:<kind>`                                            | `/integrations`                                         |
| `knowledge.index_failed` (not for `integrations.account_expired`: the account has its own item)                                                                                                        | `failed`                       | `inbox.index_failed` `{ agent }`                                                                                              | `knowledge:<item>`                                              | `/agents/<id>`                                          |
| `knowledge.budget_paused`                                                                                                                                                                              | `notice`                       | `inbox.knowledge_paused` `{ agent }`                                                                                          | `knowledge:<item>`                                              | `/agents/<id>`                                          |
| `embedding.space_paused` (L11)                                                                                                                                                                         | `notice`                       | `inbox.embedding_paused.<reason>` `{ reason }`                                                                                | `embedding:<space>`                                             | `/settings/memory`                                      |
| `host.disconnected`, `host.key_mismatch`                                                                                                                                                               | `failed`                       | `inbox.host_offline`, `inbox.host_key_mismatch` `{ host }`                                                                    | `host:<hst>`                                                    | `/settings/hosts`                                       |
| `agent.storage_status_changed` to `near`                                                                                                                                                               | `notice`                       | `inbox.storage_warning` `{ agent }` (once per day)                                                                            | `storage:<agt>`                                                 | `/agents/<id>`                                          |
| `agent.storage_status_changed` to `full`                                                                                                                                                               | `failed`                       | `inbox.storage_exceeded` `{ agent }`                                                                                          | `storage:<agt>`                                                 | `/agents/<id>`                                          |
| `agent.output_dir_unavailable`                                                                                                                                                                         | `failed`                       | `inbox.storage_dir_unavailable` `{ agent }`                                                                                   | `storage-dir:<agt>`                                             | `/agents/<id>`                                          |
| `storage.disk_low`                                                                                                                                                                                     | `notice`                       | `inbox.disk_low` (once per day, L02)                                                                                          | `storage:disk`                                                  | `/settings/privacy`                                     |
| `storage.integrity_failed`                                                                                                                                                                             | `failed`                       | `inbox.storage_integrity`                                                                                                     | `storage:db`                                                    | `/settings/privacy`                                     |
| `storage.backup_failed` (`storage.backup_created` marks it read)                                                                                                                                       | `failed`                       | `inbox.backup_failed`                                                                                                         | `storage:backup`                                                | `/settings/privacy`                                     |
| `storage.imported` with `disabledCount > 0`                                                                                                                                                            | `notice`                       | `inbox.import_report` `{ count }`                                                                                             | `storage:import`                                                | `/settings/privacy`                                     |
| `row_mac.invalid` (L03)                                                                                                                                                                                | `failed`                       | `inbox.integrity_failed`, body `inbox.integrity_review`                                                                       | `integrity`                                                     | `/settings/safety?show=integrity`                       |
| `skill.external_edit_detected`                                                                                                                                                                         | `notice`                       | `inbox.skill_external_edit` `{ skill, agent? }`                                                                               | `skill:<skl>`                                                   | `/agents/skills?skill=<skl>` (R5598)                    |
| `task.routing_failed`                                                                                                                                                                                  | `failed`                       | `inbox.routing_failed` `{ key }`                                                                                              | `routing:<tsk>`                                                 | `/tasks/<tsk>`                                          |
| `task.assigned` by an agent or by `system` (import, link default assignee, assignee map; L17 §5.10.2) with `startsRun = false`                                                                         | `notice`                       | `inbox.task_handoff` `{ agent, key }` (`inbox.task_assigned_on_import` `{ agent, key, source }` for `system`)                 | `handoff:<tsk>`                                                 | `/tasks/<tsk>`                                          |
| `task.push_pending` (L17 §5.10.5; every `reason`, `send_failed` included, L17 §4.6)                                                                                                                    | `decision` / `task-push`       | `inbox.task_push_pending` `{ key, source, count }`                                                                            | `task-push:<tsk>`                                               | `/tasks/<tsk>`                                          |
| `host.deferred_needs_user` (L24b §5.19, L18 §5.13.5)                                                                                                                                                   | `decision` / `deferred-write`  | `inbox.deferred_needs_user` `{ host, service, agent? }`                                                                       | `deferred:<call>`                                               | `/chat/<cnv>`                                           |
| `worker.deferred_waiting` (L19 §5.4)                                                                                                                                                                   | `decision` / `deferred-worker` | `inbox.deferred_worker` `{ host, agent? }`                                                                                    | `deferred:<call>`                                               | `/chat/<cnv>`                                           |
| `worker.finished` with `detached` (L19 §5.4)                                                                                                                                                           | `notice`                       | `inbox.detached_worker_finished` `{ agent }`                                                                                  | `detached:<wrk>`                                                | `/chat/<cnv>`                                           |
| `automation.created`, `automation.updated` with `author = agent` (L18 §5.15)                                                                                                                           | `notice`                       | `inbox.routine_written` `{ agent, routine }`                                                                                  | `routine-written:<rtn>`                                         | `/agents/<id>`                                          |
| `host.mirror_state_changed` with `to = detached` because of what the host sent: `invalid_page`, `foreign_id`, `session_unknown`, `data_dir_changed` (L24b)                                             | `failed`                       | `inbox.mirror_detached` `{ host }`                                                                                            | `mirror:<ses>`                                                  | `/chat/<cnv>`                                           |
| `integration.events_failing` (L18 §5.7.5)                                                                                                                                                              | `failed`                       | `inbox.events_failing` `{ integration, resource, path }`                                                                      | `events:<acc>:<resource>`                                       | `/integrations?integration=<integration>&account=<acc>` |
| `event_subscription.changed` with `to = failing`                                                                                                                                                       | `failed`                       | `inbox.subscription_failing` `{ integration, resource }`                                                                      | `events:<acc>:<resource>`                                       | `/integrations?integration=<integration>&account=<acc>` |
| `task.sync_conflict`                                                                                                                                                                                   | `notice`                       | `inbox.task_sync_conflict` `{ key, source, field }`                                                                           | `task-sync:<tsk>`                                               | `/tasks/<tsk>`                                          |
| `task.push_resolved` with `expired` (the held or conflicting push was dropped after 30 days, L17 §4.6)                                                                                                 | `notice`                       | `inbox.task_push_dropped` `{ key, source }`                                                                                   | `task-sync:<tsk>`                                               | `/tasks/<tsk>`                                          |
| `task_source.changed` with `to = disconnected` or `paused` by the system                                                                                                                               | `failed`                       | `inbox.task_source_stopped` `{ source, scope, reason }`                                                                       | `task-source:<tsl>`                                             | `/settings/tasks`                                       |
| `host.automation_install_changed` in `installing` or `uninstall_owed` for 24 h (L24b §4.8)                                                                                                             | `failed`                       | `inbox.host_install_waiting.<what>` `{ host, automation }`                                                                    | `host-install:<aut>`                                            | `/automations/<aut>`                                    |
| `host.automation_install_changed` with `lost` (L18 §6)                                                                                                                                                 | `notice`                       | `inbox.host_install_lost` `{ host, automation }`                                                                              | `host-install-lost:<aut>`                                       | `/automations/<aut>`                                    |
| `host.archived` with `cleanup = 'pending'` (L24b §5.23)                                                                                                                                                | `notice`                       | `inbox.host_cleanup_owed` `{ host }` (opens the host's `HostOwedView`, `hosts.owed`)                                          | `host-owed:<hst>`                                               | `/settings/hosts`                                       |
| `integration.host_grant_changed` with `status = needs_reauthorize` (L16 §5.11)                                                                                                                         | `failed`                       | `inbox.host_grant_reauthorize` `{ host }`                                                                                     | `host-grant:<grant>`                                            | `/integrations?integration=<id>&account=<acc>`          |
| `automation.host_runs_synced` with `oldCount > 0`                                                                                                                                                      | `notice`                       | `inbox.host_runs_synced` `{ host, count }`                                                                                    | `host-runs:<hst>`                                               | `/automations`                                          |
| `usage.mirror_flagged` (L21 §5.12), reason `model_not_in_bundle` or `cost_mismatch`                                                                                                                    | `failed`                       | `inbox.usage_mirror_flagged.<reason>` `{ host, model }`                                                                       | `usage-flag:<hst>`                                              | `/reports`                                              |
| `host.status_changed` to `online` for an autonomous host that was past its `leaseEndsAt` (L22 §5.8)                                                                                                    | `notice`                       | `inbox.host_autonomy_resumed` `{ host }`                                                                                      | `host-autonomy:<hst>`                                           | `/settings/hosts`                                       |
| `host.vault_orphan_deleted` (L24b §5.33.8: the host deleted its stored credentials after the orphan time)                                                                                              | `notice`                       | `inbox.host_vault_orphan_deleted` `{ host }`                                                                                  | `host-vault:<hst>`                                              | `/settings/hosts`                                       |
| `computer.permission_missing`                                                                                                                                                                          | `failed`                       | `inbox.computer_permission` `{ permission, state }`                                                                           | `computer:permission`                                           | `/settings/computer`                                    |
| `worktree.setup_failed`                                                                                                                                                                                | `failed`                       | `inbox.worktree_setup_failed` `{ repo }`                                                                                      | `worktree:<wt>`                                                 | `/code/<rep>`                                           |
| `worktree.cleanup_scheduled`                                                                                                                                                                           | `notice`                       | `inbox.worktree_cleanup` `{ repo }`                                                                                           | `worktree-cleanup:<rep>`                                        | `/code/<rep>`                                           |
| `pr.review_requested` with the user's forge account as reviewer                                                                                                                                        | `review`                       | `inbox.review_requested` `{ number }`                                                                                         | `pr:<rep>#<n>`                                                  | `/code/<rep>/pulls/<n>`                                 |
| `pr.review_submitted` (`changes_requested`) by somebody else on the user's open PR                                                                                                                     | `review`                       | `inbox.changes_requested` `{ number, reviewer }`                                                                              | `pr:<rep>#<n>`                                                  | `/code/<rep>/pulls/<n>`                                 |

A step whose outcome is unknown creates no item of its own: L09 raises an `outcome_unknown` approval,
which arrives as `approval.requested`. `finished` for a run is created only when the run was started by
the user or a task (not automations, which use their destination) and no focused window showed its
conversation when it ended. Body: first line of the final message (`body_text`) or the error key;
`detail` holds the decision `details` rows, the summary, or the error log (redacted, L03). A
`decision` item whose approval has `answerableBy = 'local-desktop'` (L09 §5.8.3) is listed on paired devices read-only: `options` is empty, so there are no buttons, and the app shows `inbox.answer_on_desktop` (L24 §5.9, R4755).

The two rows of kind `mention` make no item yet: no message and no comment records that it names the
user (R4269).

Some items come from the writer that knows the reason, in its own transaction, and not from an event
of this table:

| Writer                                                                                                                                      | Kind       | Title key                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------ |
| A login of an agent CLI that ended, or a CLI that a rule of its vendor blocks (L05)                                                         | `notice`   | `inbox.cli_signed_out`, `inbox.runtime_blocked` `{ runtime }`                                                |
| A sign-in that the vendor did not take back (L16 §5.7). The body has the page where a person does it                                        | `failed`   | `inbox.revoke_failed` `{ integration }`                                                                      |
| A task source whose account was removed, with the changes that were not sent (L17 §5.10)                                                    | `notice`   | `inbox.task_source_removed` `{ source, scope, count }`                                                       |
| A reply that a chat service refused, that may have arrived, or that needs a template, and a message that was lost on its way in (L18 §5.14) | `failed`   | `bridge.send_refused`, `bridge.send_uncertain`, `inbox.bridge_reply_held`, `bridge.message_lost` `{ agent }` |
| A run whose last call may have been done (L06 §6.1)                                                                                         | `decision` | `inbox.run_unknown` `{ agent }`                                                                              |

`inbox.push_test` is the text of a test notification on a phone. It is in no list.

Every needs-you row has an inbox item (tasks-usage #2): a `run.held` item carries
`needs_you_key = run:<run_id>`, so each held run has its own item, OS notification and escalation.
The per-scope `budget.exceeded` item is a summary of the scope and carries no `needs_you_key`; it is not counted in the needs-you filter. The same holds for the item of a connection whose sign-in failed (`provider.credential_failed`): it is about every agent that uses the connection, has a notification of its own, and never escalates (R4759). A worker failure is reported once, in the parent's
conversation, where the user acts on it.

Details of the notices (R4664):

- `budget.warned` names the agent of the budget, of its day or of its run. An item is not made when
  that agent is gone. `usage_alert.triggered` names the connection and the percentage in use.
- `provider.defaults_changed` creates an item only when the model that had the role cannot be used
  any more. A default the user chose, or the first one of a workspace, is no news. A model that went
  with its connection is named by the vendor's own identifier.
- They follow §5.8: a `notice` raises neither an OS notification nor a toast.

Details of what Koda keeps in order (R4721–R4724):

- `storage.disk_recovered` closes the notice of `storage.disk_low`, read or not (R5401).
- A budget of one agent, or of one run, has its own item, so two agents near the same limit do not
  share one. `budget.exceeded` of a run creates no item: that run is on hold and has its own.
- `agent.storage_status_changed` warns on the way up only. A lower state marks the item read, and
  `near` is not told again within a day.
- A knowledge source or a rebuild of the vectors creates an item only while it is still failed or
  paused when the event is read. `provider.credential_failed` creates none while the Providers page is
  on screen, where the test shows its own result.
- `guardrails.integrity_failed` creates no item of its own. The same reset writes `row_mac.invalid`.
- All that was changed outside Koda is one item, whatever its tables, because it is one review. It opens
  the group "Changes made outside Koda" of the safety settings, which lists each of them, and it is
  settled by that review (`guardrails.reviewIntegrity`, L09 §5.19), or at boot when nothing is left to
  review (R5897).
- An agent works on the forge with the account of the user, so no forge can say that a reviewer is an
  agent. Changes requested by any other login on a pull request of that account create the item. A
  review by the account itself, a merge and a close mark the unread item of that pull request read;
  a merged pull request of an agent then has its `finished` item. On its own pull request the account
  can only comment, and a comment leaves the item (R4748).
- The item of an install that waits ends with the next change of its state, and a new wait of a day
  makes it unread again. `inbox.host_autonomy_resumed` needs an automation that is installed there:
  without one nothing had stopped. A conversation that was cut because the user removed the host or
  changed its mode makes no item (R5126).
- `computer.permission_missing` came with L23 at M9. No event says that a permission was granted: the
  item ends when a check of the permissions reads it `granted`. A `stale` one ends only when a self-test
  passed, because the flag of a stale permission reads granted all the time (R4829).

Details at M7 (R4266–R4269):

- A run counts as started by the user or a task when it has no parent run, no `automationRunId` and
  the trigger `user`, `retry` or `task`.
- `task_source.changed` creates an item only when the source stops for a reason other than the
  user's own.
- An assignment by `system` on a task without a source uses `inbox.task_handoff`. No import
  assigned it.
- An agent names the user with `@you`, `@você`, or `@` and the whole or the first name of the profile,
  in any case and outside code; a name that an agent has is that agent. When a run completes, its last
  message that does this makes the `mention` item, in place of `finished`, whatever started the run:
  a member of a channel and a worker that posts in the chat of its caller count too. A message that an
  automation posted counts when the automation ends. The body is the line with the name. Nothing is
  made for a conversation or a task that a focused window shows (R5678).
- `host.disconnected` creates an item only when the link was lost and the host is still in use. A link
  that a person or an idle host ended is no failure. The item closes at `host.connected`, and the item
  about an owed cleanup closes when the host is reached and nothing is owed any more. `/settings/hosts`
  can be linked since M10 (R4486).
- The title of `inbox.task_push_pending` has no count. The projection reads `HeldPushSource`, and a
  number in a stored title would be wrong after the first change that is sent.

#### 5.2.1 Item actions

An action is offered only while it can still do what it says (R4715, R4716). The variants that wait
for the user (`approval-expired`, `interrupted`, `held`, `task-push` and the deferred ones) offer
their own actions while the needs-you row has the reason of that variant (§5.13), and only Open after
that. `run-failed` offers Retry while the failed run gave the last answer of its conversation, in the
session that is still active: any other retry takes the later turns away (L06 §5.7, R4748). The per-scope `budget` summary is about no
run, so it offers only Open budgets.

| Variant            | Actions (command, owner)                                                                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval-expired` | Retry (`approvals.retry`, L09; shown only when L06 §4.1 offers it — not for a run on an external runtime, core3#3), Continue without it (`approvals.continueWithout`, L09), Stop (`runs.stop`, L06)            |
| `budget`           | Open budgets (route `/reports`), Stop (`runs.stop`, L06); the hold clears per L09 §5.13                                                                                                                        |
| `run-failed`       | Retry (`runs.retry { runId }`, L06 §3; the item's `message_id` is the message that started the run, which no retry takes, R4367), Open                                                                         |
| `interrupted`      | Resume (`runs.resume`, L06), Stop (`runs.stop`)                                                                                                                                                                |
| `held`             | Open (the conversation, where the hold's own fix is offered: sign in, install the runtime, free storage, raise the budget), Stop (`runs.stop`, L06); for `usage-limit` also Retry (`runs.resume`, L06 row 30a) |
| `external-runtime` | Review (opens the agent's `audience = anyone` dialog at its runtime rows, L10 §5.5.1; writing the acknowledgement is local-only, so on a paired device the action only opens the agent), Open                  |
| `task-push`        | Send all (`tasks.resolvePush { push }`, L17), Discard all (`tasks.resolvePush { discard }`), Open (drawer with each held value and its taint sources)                                                          |
| `deferred-write`   | Apply now (`hosts.resolveDeferred { hostId, callId, action: 'apply' }`, L24b; decided attended, the user as principal, and may ask), Discard (`… 'discard'`), Open (the payload)                               |
| `deferred-worker`  | Run it now (`hosts.resolveDeferred { hostId, callId, action: 'apply' }`, L24b, which starts the worker per L19 §5.4), Discard                                                                                  |
| none               | Open                                                                                                                                                                                                           |

#### 5.2.2 What a request says

The title of a request says in words what the agent wants to do, and never the name that a tool or a CLI
has for the call (R5404, R5891). The Core reads it from the approval, whose `details` were redacted when
they were stored (L09 §5.8). The first that holds decides:

| The approval has                                                         | Title key, and `title`                                                                                                                                           |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a saved sign-in to fill in                                               | `fill`, the site or the entry, never the value                                                                                                                   |
| a session of the screen                                                  | `screen`                                                                                                                                                         |
| an agent, a channel or members to add (L19 §3.5)                         | `agents`, `channel`, `invite`                                                                                                                                    |
| a command                                                                | `run`, its first line, at most 120 characters, without a shell that only hands it on (L09 §5.7.2, as Codex writes it). The body names the folder (`decision_in`) |
| an address                                                               | `open`, its host                                                                                                                                                 |
| a recipient                                                              | `send`, the recipient                                                                                                                                            |
| files, and one class: write, delete or read                              | `change`, `delete`, `read`, the name of the only file. The body names its folder                                                                                 |
| a tool with a name of its own (`linear_create_issue`, `mcp__linear__…`)  | `tool`, the name in words ("linear · create issue", as in the conversation, L08 §9.2)                                                                            |
| only the kind that a CLI gives its calls (`commandExecution`, `Bash`, …) | `run`, `change`, `delete`, `read`, `open` or `send` after its class, else `tool`                                                                                 |

The other kinds of L09 §5.8.1 have the key of their kind: `egress` with the host, `skill.write` and
`instructions.write` with the name of the skill or the file, and `limit`, `budget`, `memory.write`,
`memory.delete`, `remote_call` and `outcome_unknown` without a name. The text of a memory and the call of a
device are for the card, not for a title that a lock screen shows.

Each key is `inbox.decision.<what>`. Without a name to give it is `inbox.decision.<what>_any` ("Iris wants
to run a command"). A push to a phone carries the agent alone (L24 §5.10), so its worker takes the `_any`
text of the same key. The list of what needs the person, the tray, the notifications and the phone all
read this title.

### 5.3 Commands and settings in search

Palette commands and settings sections are code in the renderer bundle (feature manifests); the
renderer ranks them locally with the same fuzzy scorer and merges them under their groups (reason:
indexing code-defined commands in the Core would duplicate the bundle and lag behind it). Recent
items stay a device preference (`koda.search` in localStorage). "Ask Nova instead" opens the
workspace lead's DM (L10 §5.11) with the query as a draft; with no lead it opens New chat.

### 5.4 Inbox order and filters

Unread first, by urgency `decision 0, failed 1, review 2, mention 3, finished 4, automation 5,
notice 6`, then newest; read items after, newest first (as `sortItems`). Filters: needs-you =
items whose `needs_you_key` is in the projection (§5.13) plus unread `review` items; mentions =
mention; finished = finished + automation; failed = failed; `notice` items appear under all only.
Snoozed items are excluded from lists until they wake.

Until the needs-you projection is attached (M3, `InboxService.attachNeedsYou`: the `run:` and
`apr:` rows; `push:` and `home:` follow at M7), needs-you = unread `decision` and `review` items,
and a decision counts as pending while it has a `needs_you_key` and no resolved option. An item that
wakes (or is unsnoozed) keeps its past `snoozed_until`; awake means `snoozed_until` is null or not
after now. When the earliest snooze ends, a Core timer appends an `inbox` invalidation to the
change feed and emits `inbox.changed`. In safe mode (L01 §5.3) the timer is not armed: lists and
counts still filter by time, so a woken item appears at the next read; search indexing runs.

A stored question that cannot be read costs its own item the buttons and nothing else (R5407).

### 5.5 Coalescing

A new item whose `coalesce_key` matches an unread, unsnoozed item updates that item (`count`, `at`,
`event_seq`) instead of inserting. The item is then about the newest occurrence: kind, variant,
title, body, detail, link and references are all replaced (R4714), so an automation that failed five
times and was then paused reads "paused", and a result item opens the newest run. A read or snoozed
match does not block a new item (the partial UNIQUE index excludes both), and a new item settles the
read ones of its key, so a subject has one row under "Earlier". An item whose `needs_you_key` is still pending coalesces
while snoozed as well (it stays snoozed; `count`, `at`, body and `event_seq` update), so one needs-you
row never has two items; the partial UNIQUE index is therefore checked in code for these items, and
the snoozed match is found through the `(needs_you_key)` index. Coalescing produces at most one new
notification per item per 10 minutes.

**Requests** of one agent in one conversation are one item (R5892). It is written from the approvals that
are pending at that moment, never by counting events:

- one request: its words (§5.2.2), its `decision` with the buttons, and its approval, run and message;
- several: "Iris has 3 requests for you", `count`, the words of the first as the body, and no `decision`.
  It opens the message of the first one, where all of them are answered;
- an answer, an expiry or the end of a run writes the item again with what is left. That is no news: its
  time stays and nothing is announced. With none left the item is settled.

`needs_you_key` is the key of the first one. Every other row of the projection keeps its own
(§5.13), and finds this item by its coalesce key. At boot the producers write the item of each group
once more, so a request that an earlier Koda worded otherwise, or that ended without an event, is right
before the first screen.

### 5.6 Deep links

`href` is always an in-app route: `/chat/<cnv>[?message=<msg>|?session=<ses>]`, `/tasks/<tsk>`,
`/code/<rep>/pulls/<n>`, `/code/<rep>/pipelines/<id>`, `/automations/<aut>[?run=<arn>]`,
`/agents/<id>[?dialog=audience]` (the `audience = anyone` dialog, L10 §5.5.1),
`/agents/skills[?skill=<skl>]`,
`/integrations[?integration=<key>&account=<acc>]`, `/providers`, `/reports`, `/settings/<section>`, `/settings/safety?show=integrity`
(`/settings/tasks` ships in M7, and no row links to `/settings/hosts` before M10). A test checks
every href the inbox can write against the route table (R4103). OS notification clicks reach main,
which focuses or opens a window and navigates to the route (L01 deep links); devices open the same
route in the PWA. Opening an item marks it read (except pending decisions).

An item is about the page it opens. When the page is deleted (`conversation.deleted`,
`agent.deleted`, `automation.deleted`, `repo.removed`), the items that open it, or something on
it, are settled; for an automation also its failures, results and written-routine items, which can
open the agent. An item whose needs-you row is still there stays (R4719).

### 5.7 Counts

- `inbox.counts`: for each filter, the unread rows that `inbox.list` shows under it, and nothing else
  (R5893). A question that was put off, that is in front of the person (§5.10) or that shares its row
  with others counts in `needsYou.count`, which is about work that waits and not about rows.
- Sidebar Inbox badge shows `all`; the status bar bell shows a dot when `all > 0`; the status bar
  needs-you item (L22) and the app badge use `needsYou.count`.
- Conversations: `Conversation.unread` is L06's `unread_count`; read position is reported with L06
  `conversations.markRead`.
- Tasks: the sidebar Tasks dot uses `tasks.counts.needsYou` (L17 §3.1), a separate, named count.
- Counts change through the feed topics `inbox`, `conversations`, `tasks` and the bus-only
  `inbox.changed` and `needs_you.changed`.

### 5.8 Preferences

The keys are L26's (R26, R42): `notifications.needsYou` (decision, review),
`notifications.finished` (finished, automation), `notifications.failed`, `notifications.mentions`,
`notifications.sounds`, `notifications.doNotDisturb` (`{ enabled, from, to }`, evaluated in
`timezone`; the window may cross midnight; `from = to` means all day), `notifications.badge`,
`notifications.escalateAfterMinutes` (§5.11) and `notifications.idleSeconds` (§5.10). A kind whose
preference is off still creates inbox items; it only skips OS notifications. `notice` items never
raise an OS notification.

### 5.9 OS notifications

The Core decides; main shows. The Core sends main `{ itemId, titleKey, titleParams, bodyKey?,
bodyParams?, bodyText?, href, silent }`; main translates with its i18n bundles in the user's
locale and shows an Electron `Notification` (title ≤ 64 chars, body ≤ 140 chars). `silent = !sounds`.
At most 5 notifications per minute; beyond that one summary notification `notify.many { count }`.
Main shows an unknown key as "Koda" without a body, never as the key itself.
Notifications for one coalesced item replace the previous one (same tag).

### 5.10 Presence and suppression

Main reports presence to the Core: window focus, visible route, and `powerMonitor.getSystemIdleTime`
every 15 s while focused. The user is **active** when a Koda window is focused and system idle time
< setting `notifications.idleSeconds`; the same definition drives escalation
(§5.11). While active, OS notifications are suppressed and the renderer shows the same item as a
toast (L00 key, tone by kind). The window reads new items from the `inbox` topic (`inbox.latest`)
and applies the rules of the Core: a kind that is switched off, a `notice`, an item whose route is in
view and any item while the inbox is open get no toast, nor does an item that was there when the
window opened (R4368). An item whose `href` route is visible in a focused window is
suppressed and, for non-decision kinds, created read.

What the person has in front of them does not also wait in the inbox (R5894). While a focused window
shows the page of an item, or its conversation:

- a `decision` is left out of `inbox.list`, `inbox.counts` and `inbox.latest` of the desktop, and is back
  the moment the window shows something else. It stays in `needsYou.count`, in the badge and for the
  paired devices, which are not at that screen;
- every other unread item is marked read.

The Core looks at this when the presence changes, so nothing is asked from the renderer.

Main also reports at every focus, blur, show, hide and change of route, and when a window closes. A
minimized or hidden window has no visible route.

### 5.11 Escalation to paired devices

This document decides when a needs-you item escalates; L24 §5.10 delivers the push (devices,
encryption, at most one push per device per 2 min). A needs-you row (§5.13) escalates once, by
calling `RemotePush.push({ itemId, titleKey, titleParams, href })` (`titleParams` holds at most the
agent name, L24 §5.10), when all hold:

- setting `notifications.escalateAfterMinutes` is not `null` (`null` = never; R41);
- the row has been pending for at least that many minutes (`0` = immediately, R41);
- the user is not active (§5.10) on the desktop;
- `notifications.doNotDisturb` is not in its window (§5.8);
- the row's inbox item is unread and not answered (every row has one, §5.2: a held run's item is
  the `run.held` row). Rows that share an item (§5.5) escalate once, as old as the oldest of them.

An `escalated` row says that a push service took the message for that device; one that did not is
logged `failed`. Without a device that can be told no row is written, because a row for a push
nobody sent would be false (R4133). An item whose push was replaced by a newer one within the two
minutes of L24 §5.10 counts as told (R4758).

The check runs on every needs-you change and once a minute while rows are pending. Each escalation
is logged in `notification_log` with target `device:<id>` and state `escalated`; a row that leaves the projection and returns starts a new episode (`pending_since`, §5.13) and may escalate again. The log also tells the next Core what was told, so a restart repeats nothing.

### 5.12 Badge

`notifications.badge` on: count = `needsYou.count.count`, updated on every `needs_you.changed`.
macOS and Linux (Unity) use `app.setBadgeCount`; Windows uses a taskbar overlay icon with the
number up to 9 and `9+`. `notifications.badge` off: count 0.

### 5.13 Needs-you projection

The `needs-you` consumer keeps exactly one row per run that waits on the user (key `run:<run_id>`),
and one row per pending approval that does not block a run (key `apr:<approval_id>`, reason
`approval`, work3#4): an approval without a run (for example `remote_call`), and an approval whose
kind L09 §5.8.1 marks "Blocks the run: no" (`memory.write`, `memory.delete`, `skill.write`: the
tool returned `pending_approval` and the run went on). An `apr:` row exists from
`approval.requested` until `approval.resolved` or `approval.expired`, whatever the state of its
run, including after the run ended; it counts in `needsYou.count`, the badge, the status bar and
escalation like any row. A paused run with `resume_to = 'waiting_approval'` still waits for
its pending blocking approval (L06 §4.1). Its inbox item stays unresolved, and a rebuild
preserves the original request and expiration times. A pause alone creates no request.

Run-row reason, by priority when several apply to one run (the first wins):

| Priority | `reason`                              | Present while                                                                                                                                                               | Source events                                                   |
| -------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 1        | `approval`                            | the run is `waiting_approval` on an approval that blocks it                                                                                                                 | `approval.requested` / `approval.resolved` / `approval.expired` |
| 2        | `input`                               | the run is `waiting_input` (form, choice, sign-in, elicitation, Secure Form)                                                                                                | `run.waiting` / `run.resumed`                                   |
| 3        | `unknown`                             | the run has a step in `unknown` (L06 §6.2; when a step becomes unknown: R52)                                                                                                | `approval.requested`, `run.*`                                   |
| 4        | `interrupted`                         | the run is `interrupted` and was not auto-resumed (L06 §6.1)                                                                                                                | `run.interrupted` (`autoResume = false`)                        |
| 5        | `expired`                             | the run is `held` with reason `approval-expired`                                                                                                                            | `run.held`, `approval.expired`                                  |
| 6        | `budget`                              | the run is `held` with reason `budget`                                                                                                                                      | `run.held`, `budget.exceeded`                                   |
| 7        | `credentials` / `runtime` / `storage` | the run is `held` with reason `credentials`, `runtime-unavailable` or `storage`                                                                                             | `run.held`                                                      |
| 8        | `usage`                               | the run is `held` with reason `usage-limit` and its `hold_until` is null (no known reset: only Retry or a passing `providers.test` releases it, L06 §4.1 row 30a, L04 §5.9) | `run.held` (the consumer reads `runs.hold_until`), `run.*`      |

An `input` row of a run whose browser session is `taken_over` has the title of `takeover.reasonKey`
with `{ agent }` and the `expires_at` of the take-over (L23 §5.8, R4828). Its inbox item has the same
title and the coalesce key `takeover:<run_id>`, so a form of the same run keeps its own item. The words
of the agent are not in it: only the card shows them.

A third family of rows is keyed `push:<tsk_id>` (reason `push`, R81): one row per task with
two-way pushes held for the user (L17 §5.10.5), however many fields or comments are held, from the
first `task.push_pending` until `task.push_resolved` leaves the task with no `awaiting-user` row:
on each `task.push_resolved` (every outcome) the consumer re-reads `HeldPushSource.forTask(taskId)`
(L17 §3.5) and removes the row when it returns none, so a move to `conflict`, a drop or a send all
clear it (tasks-usage #1);
`pending_since` is the oldest held row. Its inbox item is the `task-push` decision coalesced per
task (§5.2); the deep link is the task's drawer with "Send" / "Discard", answerable from paired
devices (`tasks.resolvePush` is remote-allowed with approval, L17 §3.2).

A fourth family is keyed `home:<call_id>` (reason `deferred`, R77): a deferred home write from a
host that failed or was refused on replay (`host.deferred_needs_user`, L18 §5.13.5), and a
deferred `delegate` older than 24 h (`worker.deferred_waiting`, L19 §5.4); it holds the payload in
its inbox item's `detail` and stays until `host.deferred_resolved` (applied or discarded).
Such a write is never dropped. The host chose the name of the call: one with characters that a key does
not take is keyed by its SHA-256, and when two hosts use one name the older call has the row until it
is settled, and then the other one (R4994). The item carries `deferred { hostId, callId }` for
`hosts.resolveDeferred` while the call waits. A device without the `approve` scope gets neither that
nor the two actions.

A run row is removed when the run reaches a state outside this table or ends; an `apr:` row only
when its approval resolves or expires; a `push:` row only when its task has no held push left; a
`home:` row only on `host.deferred_resolved`. Read, snooze and
notification preferences never affect the projection. `pending_since` is kept while the run moves
between rows of the table and reset when it leaves the table. Holds that clear by themselves
(`agent-busy`, `task-limit`, `channel-limit`, `usage-limit` with a known `hold_until`, `offline`,
`agent-paused`, `worktree-busy`, `computer-busy`, `home`) are not needs-you.

## 6. Failure and recovery

| Failure                                                         | Behaviour                                                                                                                                                                                   | User sees                                                                          |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| FTS index corrupt (a check of the file, or an error of a query) | made again from its rows, for 3 ms at a time (L02 §5.9, R5505)                                                                                                                              | the search says once that the database is damaged, and works again at the next try |
| Index lag after bulk import                                     | indexing batches of 500 rows per transaction, yielding between batches                                                                                                                      | new items appear within 5 s                                                        |
| Inbox or needs-you consumer behind                              | catches up from its cursor at boot; items keep event time `at`                                                                                                                              | items appear in the right order                                                    |
| Needs-you cursor lost or projection corrupt                     | rebuilt from `runs`, pending `approvals`, `HeldPushSource` (L17) and `DeferredWriteSource` (L24b) (§2.4)                                                                                    | nothing                                                                            |
| OS denies notifications (macOS permission)                      | `notification_log.state = failed`, reason `os-denied`; Settings shows a hint (`notifications.status`, R5664). Main answers `notify.show` with `core.no_host` and detail `os-denied` (R4263) | inbox still works                                                                  |
| Main unavailable (Core restart)                                 | pending notifications re-sent once after the bridge reconnects, if still unread and < 10 min old                                                                                            |                                                                                    |
| Approval answered on device while desktop shows it              | item resolved via `approval.resolved`; desktop notification withdrawn                                                                                                                       |                                                                                    |

## 7. Security

- Search runs in read-only worker connections; queries are bound parameters; FTS syntax characters
  in user input are quoted (no raw `MATCH` injection).
- Message bodies are indexed in the local database only; device clients get hits through the same
  principal rules as `messages` reads (L24 `audience`). Deleted conversations, messages, artifacts
  and automations leave the index in the consumer transaction that handles the delete event.
- Notification payloads carry keys and short params, never secrets; `detail` is run through the
  L03 redactor before it is stored. Device pushes are L24's and carry no content.
- Inbox decision answers go through L09 with first-answer-wins; the inbox never acts on its own.
- Hidden conversations (automation runs, workers) are searchable only by id scope.

## 8. Performance

| Operation                                             | Budget                                                |
| ----------------------------------------------------- | ----------------------------------------------------- |
| `search.query` (100k messages, 10k tasks, 500 agents) | ≤ 50 ms p95 end-to-end in a read worker               |
| Keystroke to results on screen                        | ≤ 80 ms (client debounce 40 ms, cancel stale queries) |
| Indexing a final message                              | ≤ 1 ms per message in batches, off the streaming path |
| Deleting a conversation with 10k messages from search | ≤ 200 ms in one consumer transaction                  |
| `inbox.list` page of 50                               | ≤ 15 ms                                               |
| `needsYou.count`                                      | ≤ 2 ms (projection row count)                         |
| Event → OS notification shown                         | ≤ 500 ms                                              |
| Badge update                                          | ≤ 100 ms after `needs_you.changed`                    |

Techniques: external-content FTS with triggers, the kind as an indexed word, `prefix` indexes, trigram only on titles, snippet
generation limited to the returned rows, message indexing from final snapshots (never deltas).

## 9. UI mapping

The palette displays each snippet as plain text with its own UTF-16 offsets, independent of
the title. Message hits preserve the message anchor. Artifact hits open the owning agent's
Artifacts section with the exact artifact selected. The artifacts feed also invalidates
search results. An indexed query failure offers Retry while local commands remain available.

| UI                                                              | Fed by                                                          | Change required                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/search` (`use-search-data`, `build-index`, `results`) | `search.query`, `search.home`; commands/settings ranked locally | stop loading every list; call `search.query`; add the Artifacts group; conversation rows can show a message snippet and link with `?message=`                                                                                                   |
| `features/search/lib/fuzzy.ts`                                  | moved to `contracts/lib/fuzzy.ts`                               | import path only                                                                                                                                                                                                                                |
| `useInboxStore`, `inbox-logic.ts`                               | `inbox.list/counts`, commands, topic `inbox`                    | `snoozed` and `read` live in the Core; `decide` calls `approvals.answer`; the answer is held for the undo window of L06 §5.11.1 and Undo cancels it only while it is held (R4363)                                                               |
| `InboxRow`, `InboxPreview`                                      | `InboxItem`                                                     | translate `title`/`body` from keys; decision preview renders the approval's real options; action buttons from §5.2.1 (Retry calls `runs.retry`); a `notice` row style. An entry that left the list stays in the preview until another is picked |
| Status bar bell and needs-you item                              | `inbox.latest`, `inbox.counts`, `needsYou.list/count`           | needs-you popover lists `needsYou.list`                                                                                                                                                                                                         |
| Conversation unread (sidebar, rail)                             | L06 `unread_count`, `conversations.markRead`                    | renderer reports read position to L06                                                                                                                                                                                                           |
| Settings → Notifications                                        | L26 keys of §5.8                                                | DnD and badge rows bind to `notifications.doNotDisturb` and `notifications.badge`; "Escalate to devices after" binds to `notifications.escalateAfterMinutes` (`null` = never); Preview calls `notifications.test`                               |

Domain changes: `InboxItem.title` and `body` become `Text` (`{ key, params } | { raw }`);
`InboxItem.kind` adds `'notice'`; `InboxItem` gains `count`, `snoozedUntil?`,
`decision?: { approvalId, options, resolvedOptionId? }`, `actions?: { id, labelKey }[]`, `runId?`,
`messageId?`, `approvalId?`, `taskId?`, `deferred? { hostId, callId }` (R4993); new `NeedsYouItem`.

## 10. Acceptance criteria

1. `search.query('KODA-41')` returns task 41 first; `'#412'` returns PR 412 first.
2. A query with accents (`configuracoes`) matches `Configurações`; `'pay saf'` matches
   "Pay button ignores first tap on Safari" with highlight ranges on both words.
3. A term present only in a message body returns its conversation with a snippet and
   `href` `/chat/<cnv>?message=<msg>`.
4. Hidden run and worker conversations never appear in unscoped results.
5. With 100k fixture messages, `search.query` p95 ≤ 50 ms in the benchmark test.
6. FTS special characters (`"`, `*`, `NEAR(`) in the query do not throw and are matched literally.
7. `approval.requested` creates one unread `decision` item and one needs-you row;
   `approval.resolved` from a device settles the item with `resolved_option_id`, removes the row
   and withdraws the OS notification. No filter lists it any more.
8. Three `run.failed` events for one conversation produce one unread item with `count = 3`.
9. Snoozing a `failed` item hides it from `inbox.list` and `inbox.counts` until `until`, then it
   returns unread without a notification; a new event with the same `coalesce_key` while it is
   snoozed creates a second item instead of failing the insert.
10. `inbox.counts` equals the number of unread rows that `inbox.list` returns for each filter.
11. While the user is active, no OS notification is shown; a toast event is emitted instead.
12. During a DnD window crossing midnight (22:00–08:00), no OS notification occurs at 23:30 and
    07:59; notifications resume at 08:00.
13. The needs-you projection has one row per blocked run and one per non-blocking pending approval:
    a run with a pending approval and an open form counts once; a run `held` with `budget` counts; a
    run `held` with `task-limit` does not; reading or snoozing the item changes neither
    `needsYou.count` nor the badge.
14. Snoozing a pending decision for 7 days returns `until` = the approval's `expires_at`; the item
    stays in `needsYou.count`.
15. The badge equals `needsYou.count.count` and becomes 0 when `notifications.badge` is off.
16. Turning off `notifications.finished` still creates `finished` items but no OS notifications for
    them.
17. Inbox items store keys, not sentences: no persisted `title_key` row contains spaces.
18. Rebuilding the index from scratch yields the same results as incremental indexing for the
    fixture workspace.
19. After deleting a conversation, a term that appeared only in its messages returns nothing; the
    same for a deleted message, artifact and automation.
20. A form item (`run.waiting`, `wait = input`) leaves the inbox when the run resumes or ends.
21. Each event row of §5.2 produces an item of the listed kind and key in a table-driven test,
    including `notice` items for `skill.external_edit_detected`, `budget.warned`,
    `usage_alert.triggered`, `provider.defaults_changed` and an agent hand-off, and a `failed` /
    `held` item with `needs_you_key = run:<run_id>` for `run.held` with each of `credentials`,
    `runtime-unavailable`, `storage` and `budget`.
22. An `approval-expired` item offers Retry, Continue without it and Stop; Retry calls
    `approvals.retry` and the run returns to `waiting_approval`; a `run-failed` item's Retry calls
    `runs.retry` with the `run_id` of the item.
23. Deleting the needs-you consumer cursor and restarting rebuilds the same rows from runs and
    approvals.
24. With a paired device and the user idle: `notifications.escalateAfterMinutes = 0` pushes as soon
    as a needs-you row appears, `3` pushes after 3 fake minutes and once only, `null` never pushes;
    inside the do-not-disturb window nothing is pushed.
25. A `local-desktop` approval listed for a `device:` principal carries no options, and
    `approvals.answer` from that device is refused by L09.
26. A message appended to a mirror session by the fake host link is found by `search.query` and
    opens the mirror conversation; deleting that conversation removes its rows.
27. A pending `memory.write` approval of a run that has since ended `completed` counts in
    `needsYou.count` (key `apr:<approval_id>`) and in the badge; approving or expiring it removes
    the row (work3#4).
28. An `approval-expired` item of a run on an external (CLI) runtime offers Continue without it and
    Stop but no Retry; on the native runtime it offers all three (core3#3).
29. Held pushes (R81, work4#3): three `task.push_pending` events for one task create one needs-you
    row `push:<tsk_id>` and one unread `decision` item with `count = 3`; after deleting the
    consumer cursor and running `needs-you.rebuild`, the row is still there; "Send all" resolves
    every held row and removes it.
30. A `system` assignment on import (`task.assigned`, `startsRun = false`, actor `system`) creates one
    `notice` item `inbox.task_assigned_on_import`.
31. Deferred writes (R77): `host.deferred_needs_user` creates one `home:<call_id>` row and one
    `decision` item whose `detail` holds the payload; it survives a rebuild; "Discard" emits
    `host.deferred_resolved` and removes the row. `worker.deferred_waiting` creates the same
    family with "Run it now"; it also survives a rebuild, with `pending_since` and `inbox_item_id`
    taken as §2.4 says.
32. A run held with `credentials` while the user is idle, a paired device present and
    `notifications.escalateAfterMinutes = 0`: one needs-you row, one unread `held` item with its
    `needs_you_key`, one OS notification and one push to the device; two runs held on one budget
    give two rows and two `held` items, plus one `budget` summary item without a `needs_you_key`.
33. A held description whose upstream text changes (L17 §4.6 → `conflict`) emits
    `task.push_resolved`; the consumer finds no held row through `HeldPushSource.forTask` and removes
    `push:<tsk_id>`; the `task-push` item is settled.
34. Item resolution (tasks-usage #16): "Send all" on a `task-push` item, "Discard" on a
    `deferred-write` item, "Run it now" on a `deferred-worker` item each settle the item; so do
    confirming or rejecting a pending rule for its `rule_pending` item and resuming an
    `interrupted` run.
35. A `task-push` decision snoozed for 3 h, then a second `task.push_pending` for the same task:
    still one item (`count = 2`, still snoozed) for the one `push:<tsk_id>` row.
36. A depth-1 worker that fails emits `run.failed` and `worker.failed`: exactly one `failed` item,
    keyed `failed:<parent cnv>` and linking the parent conversation.
37. A run held `usage-limit` with `hold_until` null (fake provider answering `provider.billing`, no
    fallback) has one `run:<run_id>` row with reason `usage` and one `held` item
    `inbox.run_held.usage-limit` with Retry; Retry (`runs.resume`) removes the row and settles the
    item. The same hold with a known `hold_until` creates neither.
38. Unacknowledged external runtime (L18 AC 81): three `audience` drops of one `anyone` agent on a
    fake `codex` adapter at target `local` (two bridge messages, one webhook automation run) create
    one unread `external-runtime` item `inbox.external_runtime_unacknowledged` with `count = 3`;
    "Review" opens the agent at the audience dialog; an `audience` drop without `runtime` (an only-me
    agent) creates no item.
39. The life of a request in a composed Core: it is one unread item that says the command; answered in
    the chat, expired, or ended with its run, it is in no list and no count, and the approval is still
    in `approvals.list`. After a restart of Koda the open one is the same item.
40. Three pending requests of one agent in one conversation are one item with `count = 3` that has no
    buttons and opens the conversation; each answer lowers the count without a notification, and the
    last one left has its own words and buttons again.
41. No title or body of a request contains `commandExecution`, `mcpToolCall`, `runtime.tool` or the like,
    for any kind of approval; without a name the `_any` text stands.
42. A question whose conversation is on screen in a focused window is in no list and no count of the
    desktop, and in both for a paired device. It is back when the window shows something else.
43. A run that ended while its conversation was on screen makes no item. Two that ended unseen are one
    with `count = 2`, and opening the conversation reads it. The next one replaces the read item.
44. A routine that succeeded makes no item, and one that failed does.
45. `inbox.clear` takes the read items of its filter away, and leaves the unread ones and a read one whose
    needs-you row is still there.
46. A database of an earlier Koda with answered requests, one integrity item for each table and read twins
    has none of them after the update, without a step of the person.
47. Changes outside Koda to several tables are one item that opens the review. The review settles it.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L06 and L20 implement `SearchSource.document` (L06 §5.19, L20 §3.2).

Round 6 requests answered by their owners: L24b offers `DeferredWriteSource.list()` (L24b §3.1),
the command `hosts.resolveDeferred` (§3.2 there) and the events `host.deferred_resolved` and
`host.archived { cleanup }` behind the owed-cleanup notice (L24b §3.3, §5.23); L17's
`HeldPushSource` is in L17 §3.5.

Round 8 (tasks-usage #1, #2, #16): §2.4 rebuild provenance, §4.1 resolving rows, §5.2 `run.held`
and the worker split, §5.2.1 `held`, §5.5 snoozed coalescing, §5.11, §5.13 re-read through
`HeldPushSource.forTask`, AC 21, 31 and 32–36. L24b §3.1 already lists waiting deferred `delegate`
calls in `DeferredWriteSource` (the round-8 request is satisfied there). L18 §2.6 lists `inbox` as a consumer of `rule.updated` and `rule.deleted` (for
resolving `rule_pending` items) and of `run.held`.

Closing pass (round 8): §5.2 row and §5.2.1 variant `external-runtime` for an external event not run
for want of an external-runtime acknowledgement (L09 §5.6.1, L10 §5.5.1, L18 §4.2 and §5.14 rule 2,
L18 AC 81), §5.6 `?dialog=audience`; §5.2 row `host.vault_orphan_deleted` (L18 §2.6 names `inbox` as its consumer); §5.13 row 8 `usage` for a `usage-limit` hold with no known
reset, which only the user's Retry or a passing provider test releases (L06 row 30a, L04 §5.9);
AC 37–38.

### Contracts (coordinator, at the owning milestone)

- Round 8: `InboxItem.variant` adds `held` and `external-runtime`; message key
  `inbox.external_runtime_unacknowledged` `{ agent, runtime, target }`; message keys `inbox.run_held.credentials`,
  `inbox.run_held.runtime-unavailable`, `inbox.run_held.storage`, `inbox.run_held.budget`,
  `inbox.run_held.usage-limit`, `inbox.host_vault_orphan_deleted` `{ host }` in both
  languages.
- L00 §4.5: a `Text` type `{ key, params } | { raw }` for DTO fields that mix keys and model output.
- `src/contracts/views/work.ts` (R18; new DTOs go to `entities/`, R4118): `InboxItem` and
  `NeedsYouItem` changes of §9; `NeedsYouItem.reason` adds `push` and `deferred`;
  `InboxItem.variant` adds `task-push`, `deferred-write`, `deferred-worker`.
- Message keys of the rows added in round 6: `inbox.task_push_pending`,
  `inbox.task_assigned_on_import`, `inbox.deferred_needs_user`, `inbox.deferred_worker`, `inbox.host_cleanup_owed`, `inbox.host_grant_reauthorize`,
  `inbox.detached_worker_finished`.
- Message keys of the §5.2 rows added in Round 5 (R69, R62), in both languages:
  `inbox.events_failing`, `inbox.subscription_failing`, `inbox.task_sync_conflict`,
  `inbox.task_push_dropped`, `inbox.task_source_stopped`, `inbox.host_install_waiting.<what>`, `inbox.host_install_lost`,
  `inbox.host_runs_synced`, `inbox.usage_mirror_flagged.<reason>`, `inbox.host_autonomy_resumed`,
  `inbox.mcp_runtime_failed`.
