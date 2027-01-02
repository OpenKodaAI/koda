# L06 — Sessions, runs, queue and recovery

## 1. Purpose and scope

L06 covers how work happens inside a conversation: the entities **conversation → session → run →
step**, the append-only `session_events` log, the `messages` projection the transcript reads, the run
state machine and its hold reasons, the queue and its concurrency limits, the operations a person can
apply to a conversation or a run, crash recovery that never repeats a side effect, mirror sessions of
runs on a remote Core, deep links, stream coalescing, and the facts behind the agent mood that
replaces `app/activity/ActivitySimulator`.

It does **not** cover: how a runtime executes a turn (L05), what goes into the model's context and
compaction (L07), tool definitions, execution and the tool-call lifecycle (L08), the allow/ask/deny
decision, approvals, expiry and budgets (L09), channel routing and workers' delegation rules (L19),
git plumbing and checkpoint mechanics (L20), the usage ledger (L21), inbox, notifications and the
search index (L25), the remote-host link (L24b), transport, change feed and stream plumbing (L01),
and storage mechanics (L02).

Screens served: chat (`docs/spec/04-chat.md`: transcript, work rows, pending requests, composer,
queued messages, Stop, hover actions, reactions, replies, search, header pin and menu), sidebar rows
(02: preview, time, unread, pin, archive, mark read), agent mood and activity everywhere (05, 15),
the status bar's running count (03, via L22).

## 2. Data model

All tables are in `koda.db` (L02). IDs and time follow L00 §4.1. "Projection" means the table is
rebuildable from `session_events` plus the source tables named.

### 2.1 `conversations` (source)

R2391. An optional `notEnforced` in a conversation view projects the active
session's nonempty list of enforcement keys. Compute it with the page of
conversations so the sidebar does not need a separate request per row.
Message views carry the source `sessionId` when known. An inherited
message can have a different session from the page read point, so markers
on individual approvals use that message's actual session.

L06 owns this table; columns other documents need are added here (R21). The column list is the
final shape: `active_session_id`, `external_thread_key` (M3), `worktree_id` (M6), `task_id`,
`automation_id` (M7) and `host_id` (M10) are added by their milestones (R98; L02 §5.4, "Columns
deferred to their owning milestone").

| Column                                | Type           | Null | Default     | FK / index                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | -------------- | ---- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                  | TEXT           | no   | —           | PK, `cnv_`                                                                                                                                                                                                                                                                                                                                                                                                  |
| `kind`                                | TEXT           | no   | —           | `dm` \| `channel` \| `session`                                                                                                                                                                                                                                                                                                                                                                              |
| `title`                               | TEXT           | no   | —           | ≤ 120 chars                                                                                                                                                                                                                                                                                                                                                                                                 |
| `title_source`                        | TEXT           | no   | `'user'`    | `user` \| `auto` \| `derived` (dm = agent name, also after a new name, R5402)                                                                                                                                                                                                                                                                                                                               |
| `tag`                                 | TEXT           | yes  | null        | ≤ 64 chars; null = none                                                                                                                                                                                                                                                                                                                                                                                     |
| `lead_agent_id`                       | TEXT           | yes  | null        | FK `agents.id` ON DELETE SET NULL (L10 §5.4 step 17 deletes an agent that leads a channel), index                                                                                                                                                                                                                                                                                                           |
| `origin`                              | TEXT           | no   | `'user'`    | `user` \| `fork` \| `worker` \| `task` \| `automation` \| `routine` \| `bridge` (L18 §5.14) \| `import` (§3.2, L10 §5.9)                                                                                                                                                                                                                                                                                    |
| `parent_conversation_id`              | TEXT           | yes  | null        | FK `conversations.id` ON DELETE SET NULL, index (forks, workers)                                                                                                                                                                                                                                                                                                                                            |
| `forked_from_message_id`              | TEXT           | yes  | null        | provenance only, not an FK (the source may be purged, §5.6)                                                                                                                                                                                                                                                                                                                                                 |
| `task_id`                             | TEXT           | yes  | null        | FK `tasks.id` (L17) ON DELETE SET NULL, index                                                                                                                                                                                                                                                                                                                                                               |
| `automation_id`                       | TEXT           | yes  | null        | FK `automations.id` (L18) ON DELETE SET NULL, index                                                                                                                                                                                                                                                                                                                                                         |
| `hidden`                              | INTEGER        | no   | 0           | 1 = not listed in the sidebar or `conversations.list` (automation runs, L18; ephemeral sessions, L20)                                                                                                                                                                                                                                                                                                       |
| `external_thread_key`                 | TEXT           | yes  | null        | `<acc_id>:<thread or sender id>` for conversations that hold external-instruction runs (§5.3 rule 8); bridge conversations `<acc_id>:<chat_id>:<external_user_id>`, one per account, chat and sender (L18 §5.14; R80, work4#6); `aut:<aut_id or rtn_id>` with an optional thread for a hidden conversation of an automation whose payload is the request (L18 §5.8), so each automation has its own; unique |
| `worktree_id`                         | TEXT           | yes  | null        | FK `worktrees.id`, index                                                                                                                                                                                                                                                                                                                                                                                    |
| `host_id`                             | TEXT           | yes  | null        | Host (null = local), no foreign key (R4477)                                                                                                                                                                                                                                                                                                                                                                 |
| `model_id` / `provider_connection_id` | TEXT           | yes  | null        | composer model; null = lead agent's                                                                                                                                                                                                                                                                                                                                                                         |
| `effort`                              | TEXT           | yes  | null        | null = lead agent's                                                                                                                                                                                                                                                                                                                                                                                         |
| `permission_mode`                     | TEXT           | yes  | null        | null = lead agent's (L09). Not signed: above an agent's own mode it counts only with a `chat_mode_grants` row (L09 §5.1)                                                                                                                                                                                                                                                                                    |
| `auto_compact`                        | TEXT           | no   | `'inherit'` | `inherit` \| `auto` \| `off` \| `0.50`–`0.95` (semantics L07 §5.4)                                                                                                                                                                                                                                                                                                                                          |
| `status`                              | TEXT           | no   | `'active'`  | `active` \| `finished` \| `archived`                                                                                                                                                                                                                                                                                                                                                                        |
| `archived_at` / `finished_at`         | INTEGER        | yes  | null        |                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pinned`                              | INTEGER        | no   | 0           |                                                                                                                                                                                                                                                                                                                                                                                                             |
| `muted`                               | INTEGER        | no   | 0           | notifications only (L25)                                                                                                                                                                                                                                                                                                                                                                                    |
| `queue_state`                         | TEXT           | no   | `'open'`    | `open` \| `paused_after_failure`                                                                                                                                                                                                                                                                                                                                                                            |
| `active_session_id`                   | TEXT           | yes  | null        | FK `sessions.id`                                                                                                                                                                                                                                                                                                                                                                                            |
| `preview`                             | TEXT           | no   | `''`        | ≤ 140 chars (projection, §5.10)                                                                                                                                                                                                                                                                                                                                                                             |
| `last_message_id` / `last_message_at` | TEXT / INTEGER | yes  | null        | projection                                                                                                                                                                                                                                                                                                                                                                                                  |
| `last_read_ord`                       | INTEGER        | no   | 0           | highest message `ord` read; the only read marker (L25 reads it)                                                                                                                                                                                                                                                                                                                                             |
| `unread_count`                        | INTEGER        | no   | 0           | projection                                                                                                                                                                                                                                                                                                                                                                                                  |
| `rev`                                 | INTEGER        | no   | 1           | version column of L02 §2.1, incremented on every update                                                                                                                                                                                                                                                                                                                                                     |
| `created_at` / `updated_at`           | INTEGER        | no   | —           |                                                                                                                                                                                                                                                                                                                                                                                                             |
| `deleted_at`                          | INTEGER        | yes  | null        | tombstone; purge after 30 days                                                                                                                                                                                                                                                                                                                                                                              |

Index `(status, hidden, pinned DESC, last_message_at DESC)`.

`conversation_members` (who is in a conversation, lead or member) is owned by L19 §2.1; L06 writes
it through L19's port when `member.joined` / `member.left` are appended.

### 2.2 `sessions` (source)

A session is one model-visible history. A conversation has exactly one session with
`status = 'active'`; `/clear`, a runtime handoff and a rewind close it and open the next one.
Opening a session with `seed` `copy`, `inherit` or `handoff` copies the source session's
`session_taint` row in the same transaction (R56; the rule is L09 §4.3's); only `empty` (`/clear`)
starts clean.

| Column                     | Type    | Null     | Default    | FK / index                                                                     |
| -------------------------- | ------- | -------- | ---------- | ------------------------------------------------------------------------------ |
| `id`                       | TEXT    | no       | —          | PK, `ses_`                                                                     |
| `conversation_id`          | TEXT    | no       | —          | FK, index `(conversation_id, created_at)`                                      |
| `opened_reason`            | TEXT    | no       | —          | `new` \| `clear` \| `handoff` \| `rewind` \| `fork` \| `import` (§3.2; R112)   |
| `seed`                     | TEXT    | no       | —          | `empty` \| `inherit` \| `copy` \| `handoff` (L07 §5.13)                        |
| `parent_session_id`        | TEXT    | yes      | null       | FK `sessions.id`, same conversation only: history inherited up to `parent_seq` |
| `parent_seq`               | INTEGER | yes      | null       |                                                                                |
| `predecessor_session_id`   | TEXT    | yes      | null       | previous active session of the same conversation                               |
| `copy_state`               | TEXT    | yes      | null       | `copying` \| `done` for `seed = 'copy'` (§5.6)                                 |
| `status`                   | TEXT    | no       | `'active'` | `active` \| `closed`                                                           |
| `last_seq`                 | INTEGER | no       | 0          | highest `session_events.seq`; in a mirror session also the pull cursor (§5.17) |
| `compaction_boundary_seq`  | INTEGER | yes      | null       | owned by L07                                                                   |
| `handoff_summary_blob`     | TEXT    | yes      | null       | FK blobs (seed `handoff`)                                                      |
| `host_id`                  | TEXT    | yes      | null       | No foreign key (R4477); set on mirror sessions (§5.17)                         |
| `mirror_of`                | TEXT    | yes      | null       | the session id on the host Core this row mirrors (§5.17)                       |
| `sync_state`               | TEXT    | yes      | null       | `live` \| `behind` \| `detached` (mirror sessions only, §4.5)                  |
| `created_at` / `closed_at` | INTEGER | no / yes | —          |                                                                                |

Per-agent runtime state inside a session (runtime, external thread id, `live`/`idle`/`lost`) is
L05's `runtime_sessions`, keyed `(session_id, agent_id)`; L06 has no table of its own for it.
File reservations use the same pair. A channel member must remain active in
the current session with a matching role. A request for that member's scope
uses the member's signed permissions and output directory (R3922).

### 2.3 `runs` and `steps` (source)

R2389, R4136. `runs.purpose` says why the model calls of the run are made (L21 §5.1): `chat`,
`sub-agent`, `automation`, `routing`, `review` or `explain-failure`. The last two exist only for
plan-mode runs created internally for L20. Every model attempt and recovery keeps it. A Retry is
`chat`. The ledger rows of a run also name its task, its automation and the project of its
worktree.

`runs`:

| Column                                                                              | Type        | Null | Default    | FK / index                                                                                                                                             |
| ----------------------------------------------------------------------------------- | ----------- | ---- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                                                                | TEXT        | no   | —          | PK, `run_`                                                                                                                                             |
| `session_id`, `conversation_id`, `agent_id`                                         | TEXT        | no   | —          | FKs; index `(agent_id, status)`                                                                                                                        |
| `status`                                                                            | TEXT        | no   | `'queued'` | §4.1; partial index where non-terminal                                                                                                                 |
| `hold_reason`                                                                       | TEXT        | yes  | null       | L00 §5.1; §4.2                                                                                                                                         |
| `hold_until`                                                                        | INTEGER     | yes  | null       | known clear time (usage reset)                                                                                                                         |
| `resume_to`                                                                         | TEXT        | yes  | null       | state a `paused` run returns to                                                                                                                        |
| `pause_requested`                                                                   | INTEGER     | no   | 0          | pause at next step boundary                                                                                                                            |
| `trigger`                                                                           | TEXT        | no   | —          | `user` \| `retry` \| `task` \| `automation` \| `routine` \| `channel` \| `delegate` \| `recovery`                                                      |
| `initiating_principal`                                                              | TEXT        | no   | —          | L00 §4.2: who started the run                                                                                                                          |
| `instruction_source`                                                                | TEXT        | no   | `'owner'`  | `owner` \| `agent` \| `external`; set at enqueue per L09 §5.6 (and L17 for agent-created tasks)                                                        |
| `unattended`                                                                        | INTEGER     | no   | 0          | set at enqueue by the rule of L09 §5.14; drives L09 expiry and the dispatch order (§5.4)                                                               |
| `input_message_id`                                                                  | TEXT        | yes  | null       | FK `messages.id`                                                                                                                                       |
| `queue_ord`                                                                         | INTEGER     | no   | —          | FIFO position in the session; index `(session_id, queue_ord)`                                                                                          |
| `runtime`, `model_id`, `provider_connection_id`, `effort`, `permission_mode`        | TEXT        | no   | —          | snapshot at dispatch                                                                                                                                   |
| `host_id`                                                                           | TEXT        | yes  | null       | execution target (L00 §4.8); set on mirrored runs (§5.17)                                                                                              |
| `retry_of_run_id` / `parent_run_id`                                                 | TEXT        | yes  | null       | FK `runs.id`                                                                                                                                           |
| `root_run_id`                                                                       | TEXT        | no   | own id     | top of the delegation tree (L19, L21 roll-up); index                                                                                                   |
| `depth`                                                                             | INTEGER     | no   | 0          | 0 for a root run; worker depth per L19                                                                                                                 |
| `chain_depth`                                                                       | INTEGER     | no   | 0          | set at start by L17 §5.13 (task runs), L18 §5.12 (automation runs) and L19 §5.4 (workers inherit the caller's); 0 otherwise                            |
| `task_id` / `automation_run_id`                                                     | TEXT        | yes  | null       | plain references (L17, L18), indexed, cleared by the owner (L02 §5.4, R4115)                                                                           |
| `mode_cap` / `mode_cap_from`                                                        | TEXT        | yes  | null       | the widest mode the starter allowed, and whether it is a `delegation` cap (L19 §5.4) or an `origin` cap (L09 §5.6); both or neither (R4136)            |
| `lender_run_id`                                                                     | TEXT        | yes  | null       | the blocked ancestor whose `taskLimit` slot the run uses (§5.4); partial index                                                                         |
| `start_key`                                                                         | TEXT        | yes  | null       | idempotency key of a start by the Core (§5.3 rule 9); unique where set                                                                                 |
| `steps_count`                                                                       | INTEGER     | no   | 0          |                                                                                                                                                        |
| `recovery_count`                                                                    | INTEGER     | no   | 0          | times boot recovery found this run `running` after a crash (§6.1)                                                                                      |
| `error_code` / `error_params`                                                       | TEXT / JSON | yes  | null       | `KodaError` code + params; also the cancel reason (`run.user_stopped`, §3.5; `data.replaced`, L02; `automation.timeout`, `automation.stalled`, L18; …) |
| `boot_id`                                                                           | TEXT        | yes  | null       | boot id of the Core start that dispatched it (L01 §2)                                                                                                  |
| `queued_at`, `started_at`, `ended_at`, `interrupted_at`, `held_since`, `updated_at` | INTEGER     | —    | —          |                                                                                                                                                        |

`steps` (one per model call or tool call). L08 owns the tool-call lifecycle (`tool_calls`, keyed by
the same `step_id`, L08 §2.2, §4.1); `steps` keeps only what every step has (core#4):

| Column                    | Type    | Null     | Default | FK / index                                                                                                             |
| ------------------------- | ------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`                      | TEXT    | no       | —       | PK, `stp_`; for tool steps also the idempotency key (§5.12)                                                            |
| `run_id`, `session_id`    | TEXT    | no       | —       | FK; index `(run_id, ord)`                                                                                              |
| `ord`                     | INTEGER | no       | —       | order inside the run                                                                                                   |
| `kind`                    | TEXT    | no       | —       | `model` \| `tool`                                                                                                      |
| `status`                  | TEXT    | no       | —       | derived (below)                                                                                                        |
| `message_id`              | TEXT    | yes      | null    | message whose blocks this step feeds                                                                                   |
| `usage_event_id`          | TEXT    | yes      | null    | FK ledger (L21), model steps                                                                                           |
| `effective_effort`        | TEXT    | yes      | null    | model steps: the effort level actually sent after L04's adjustment (L04 §5.6)                                          |
| `error_code`              | TEXT    | yes      | null    | model steps; tool steps read `tool_calls.error_code`                                                                   |
| `blocks_end`              | INTEGER | yes      | null    | model steps count blocks through the step's text and UI cards added by its tools, even if interrupted (L07 §2 history) |
| `created_at` / `ended_at` | INTEGER | no / yes | —       | partial index on `status` where `status IN ('pending','awaiting_approval','running','unknown')`                        |

**Derived status, one enum.** A tool step's row is created at `tool.requested` with
`status = 'pending'`, in the same transaction as its `tool_calls` row; afterwards `steps.status` is a
copy of `tool_calls.status` (`pending`, `awaiting_approval`, `running`, `done`, `failed`, `denied`,
`cancelled`, `unknown`, `skipped`; L08 §4.1) written by L08's pipeline in the same transaction as
every `tool_calls` change. L06 never writes it for tool steps. A model step is created at `step.started`
with `running` and ends `done`, `failed` or `cancelled`. Who executed a tool step (Koda or an external
runtime) is `tool_calls.executor` (L08 §2.2), read through the step id; `steps` has no column of its
own for it (core3#15).

### 2.4 `session_events` (the log)

| Column                            | Type    | Null | Notes                                                               |
| --------------------------------- | ------- | ---- | ------------------------------------------------------------------- |
| `session_id`                      | TEXT    | no   | PK part, FK                                                         |
| `seq`                             | INTEGER | no   | PK part; per-session, monotonic, starts at 1                        |
| `type`                            | TEXT    | no   | §3.4                                                                |
| `v`                               | INTEGER | no   | payload version of that type                                        |
| `at`                              | INTEGER | no   |                                                                     |
| `principal`                       | TEXT    | no   |                                                                     |
| `run_id`, `step_id`, `message_id` | TEXT    | yes  | indexed `(run_id)`, `(message_id)`                                  |
| `payload`                         | JSON    | no   | ≤ 64 KB; larger content goes to a blob and the payload holds `blb_` |

`WITHOUT ROWID`, PK `(session_id, seq)`. `seq` is assigned inside the writer transaction as
`sessions.last_seq + 1`; the same transaction updates the projections (§5.9). `seq` is monotonic but
not gap-free: snapshot pruning (§5.1) removes rows. In a mirror session `seq` equals the host's seq
(§5.17).

A message whose blocks do not fit one 64 KB payload (for example a 100,000-character user message)
is written as `message.created` with the blocks that fit, followed by one `message.block_closed` per
remaining block in the same transaction; text blocks are first split at 15,000 characters (L27). The
projection is the same as a single `message.created` with every block.

### 2.5 Projections

`messages` (projection of `session_events`):

| Column                            | Type    | Null     | Notes                                                                                                                                         |
| --------------------------------- | ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                              | TEXT    | no       | PK `msg_`; generated by the command, carried in the event                                                                                     |
| `conversation_id`, `session_id`   | TEXT    | no       | index `(conversation_id, ord)`, `(session_id, first_seq)`                                                                                     |
| `ord`                             | INTEGER | no       | conversation-wide order, assigned at creation; the first message has ord 1                                                                    |
| `run_id`                          | TEXT    | yes      | index                                                                                                                                         |
| `author_kind` / `author_agent_id` | TEXT    | no / yes | `user` \| `agent` \| `system`                                                                                                                 |
| `status`                          | TEXT    | no       | `streaming` \| `complete` \| `stopped` \| `failed` \| `superseded` \| `deleted`; partial index `messages_streaming` where `streaming` (R5500) |
| `branch`                          | TEXT    | no       | `current` \| `rewound`                                                                                                                        |
| `version_of`                      | TEXT    | yes      | first version's id when this is a retry (§5.7)                                                                                                |
| `copied_from_id`                  | TEXT    | yes      | source message id when copied into a fork (§5.6); not an FK                                                                                   |
| `blocks`                          | JSON    | no       | `MessageBlock[]` as stored (§5.11)                                                                                                            |
| `reply_to_id`                     | TEXT    | yes      | index                                                                                                                                         |
| `notice`                          | JSON    | yes      | `ConversationNotice`                                                                                                                          |
| `text`                            | TEXT    | no       | plain text for preview and the FTS index (L25); updated on block close                                                                        |
| `first_seq`, `last_seq`           | INTEGER | no       |                                                                                                                                               |
| `created_at`, `updated_at`        | INTEGER | no       |                                                                                                                                               |

Attachments are rows of L14's `message_attachments`, linked by `message_id`; the message carries no
attachment JSON of its own.

`message_reactions` (projection): `message_id`, `emoji`, `actor` (`user` or `agt_…`), `created_at`;
PK `(message_id, emoji, actor)`.

`conversations.preview / last_message_* / unread_count` are projected columns of a source table.

### 2.6 Recovery tables (source)

The process supervisor recognises the fixed Windows batch invocation of L15 §5.1.
No caller gets a general option to turn off argument escaping. Process records
contain only the command digest, never the arguments (R753).

`processes` — every child the Core spawns for a run, tool, MCP server, runtime, terminal or browser:
`id` (`prc_`), `owner` (`tool` \| `runtime` \| `mcp` \| `terminal` \| `browser` \| `git` \| `embedder`
\| `lsp`; L22 shows it as the process role), `run_id`, `step_id` (null for long-lived owners),
`host_id`, `pid`, `pgid` (POSIX), `win_job` (Job Object name), `proc_start_time` (OS-reported start
time, guards pid reuse), `command_hash`, `boot_id`, `started_at`, `ended_at`, `exit_code`. Partial
index on `boot_id` where `ended_at IS NULL`. Shell background jobs (L08 `shell_jobs`) register here
with `owner = 'tool'`. A library starts the browser itself (L23 §5.1), so the Core adopts that
child after its start: the row gets the pid, the group and the start time. A child that is gone by
then gets a closed row. The Core signals an adopted child only while its start time is the recorded
one, and never after its end (R4520).

`checkpoints` — rewind points (§5.13): `id` (`chk_`), `session_id`, `run_id`, `kind` (`git` \|
`preimage`), `worktree_id`, `ref` (L20's ref for the start tree), `tree_sha` (tree at run start, 40 or
64 hex chars), `end_tree_sha` (tree at run end, null until the run ends or when it was skipped),
`end_ref` (Git ref keeping that tree reachable for the lifetime of the checkpoint, null for
preimage rows and earlier checkpoints, R2360),
`skipped_paths` (JSON: untracked paths L20 left out, with sizes), `status` (`ok` \| `skipped`),
`created_at`, `pruned_at`. `file_preimages`: `checkpoint_id`, `path`, `blob_id` (null = file did
not exist), `mode`, `after_sha256` (sha256 of the path's content after the run's last write to it
through a Koda file tool; null when the run deleted it; written by that same file tool in the
transaction that records the write); PK `(checkpoint_id, path)`.

An external delivery reserves `(thread_key, delivery_id)` in `engine_external_deliveries`
with its conversation, run, message and instruction source. A replay resolves to the
same ids until the conversation is physically deleted. The receipt stores no message
content. Bridge context has separate retention under L18 §2.3 (R742, ADR 0091).

## 3. Contract

### 3.1 Queries

| Name                 | Input                                                          | Output                                                                                                     | Principal              | Errors                   |
| -------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------ |
| `conversations.list` | `{ status?, kind?, includeHidden?, cursor?, limit≤100 }`       | page of `Conversation`                                                                                     | remote-allowed         | —                        |
| `conversations.get`  | `{ id }`                                                       | `{ conversation: Conversation, runs: RunView[] }` (`runs`: non-terminal; `[]` until runs exist, M3)        | remote-allowed         | `conversation.not_found` |
| `messages.list`      | `{ conversationId, sessionId?, before?: ord, limit≤100 (50) }` | `{ items: Message[], nextCursor, asOf: { sessionId, seq } }`                                               | remote-allowed         | `conversation.not_found` |
| `messages.around`    | `{ conversationId, messageId, before≤50, after≤50 }`           | same shape                                                                                                 | remote-allowed         | `message.not_found`      |
| `messages.search`    | `{ conversationId, q (1–200 chars), cursor? }`                 | page of `{ messageId, ord, author, snippet, ranges }` (FTS, L25)                                           | remote-allowed         | —                        |
| `messages.versions`  | `{ messageId }`                                                | `Message[]` (retry variants)                                                                               | remote-allowed         | `message.not_found`      |
| `sessions.list`      | `{ conversationId }`                                           | `SessionView[]` (reason, created, message count, `syncState`, `parentSessionId?`, `predecessorSessionId?`) | remote-allowed         | —                        |
| `runs.get`           | `{ id }`                                                       | `RunView` (state, hold, steps summary, unknown steps, session taint for L03's image loading)               | remote-allowed         | `run.not_found`          |
| `runs.listActive`    | `{ agentId?, cursor? }`                                        | page of `RunView`                                                                                          | remote-allowed         | —                        |
| `runs.liveFacts`     | `{ agentId }`                                                  | `RunLiveFacts[]` (state, open step kind, streaming flag, title of open request) — the input of L10's mood  | system, remote-allowed | —                        |

`messages.list` without `sessionId` returns the active session (with inherited and predecessor
messages as today); with `sessionId` it returns that session's messages (deep link `?session=`,
§5.18). The messages of a conversation are read with `messages.list` (paged).

Every `RunView` includes the latest 20 steps in execution order. A tool step's `errorCode`
comes from its `tool_calls` row, matching `toolCalls.get` (L08 §3.1). Model steps use their
own stored error (§2.3).

Internal port `RunRegistry` (Core only): `rootsInUse(agentId) → { runId, roots: string[] }[]`, the
working roots of the agent's non-terminal runs, which L10 checks before moving or removing an output
or extra dir; and `pathsHeldOpen(agentId) → string[]`, the realpaths of files that the agent's
non-terminal runs hold open (open file-tool handles, running shell jobs' working files the L08
executor tracks, uploads being read), which L10's "Clear cache" (L10 §5.7) skips.

Internal port `SessionEventsRead` (Core only): `toolFinished(runId) → { stepId, toolName, classes,
at }[]`, the run's `tool.finished` session events in `seq` order, each with the risk classes of its
`tool_calls` row (L08 §2.2). L10's activity projection (L10 §5.6.4) reads it on `run.completed`,
`run.failed` and `run.cancelled`; it reads committed rows only and is idempotent.

### 3.2 Commands

All accept `idempotencyKey` (L00 §4.3); a repeated key within 24 h returns the first result.

| Name                                          | Input                                                                                                                                                                                                                                                                  | Output                                                                                       | Principal                                                                                                                                                                                                                                                                                                                                                                                                                                               | Errors                                                                                                                                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sessions.send`                               | `{ conversationId, text ≤ 100,000 chars, uploadIds ≤ 10, transcriptions?: { uploadId, modelId }[], replyToId?, bringIn?: agentId[], delivery: 'queue' \| 'steer' }`                                                                                                    | `{ messageId, runId, disposition: 'started' \| 'queued' \| 'steered' \| 'queued_no_steer' }` | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `queue.full`, `conversation.not_found`, `message.empty`, `agent.no_model`, `agent.archived`, `agent.no_lead` (L10), `context.message_too_large` (L07)              |
| `runs.stop`                                   | `{ runId }` or `{ conversationId }` (stops the head)                                                                                                                                                                                                                   | `{ ok }`                                                                                     | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `run.invalid_transition`                                                                                                                                           |
| `runs.pause` / `runs.resume`                  | `{ runId }` (`runs.resume` of a `held(usage-limit)` run is its Retry, row 30a)                                                                                                                                                                                         | `RunView`                                                                                    | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `run.invalid_transition`, `run.outcome_unknown`, `guardrail.killed`                                                                                                |
| `runs.promote`                                | `{ runId }` (queued)                                                                                                                                                                                                                                                   | `RunView`                                                                                    | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `run.invalid_transition`                                                                                                                                           |
| `runs.removeQueued`                           | `{ runId }`                                                                                                                                                                                                                                                            | `{ ok }` (run → `cancelled`, input message deleted)                                          | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `run.invalid_transition`                                                                                                                                           |
| `runs.retry`                                  | `{ messageId }` or `{ runId }` (a failed run; used by the inbox, L25)                                                                                                                                                                                                  | `{ runId, rewound: boolean }`                                                                | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `conversation.busy`, `message.not_retryable`                                                                                                                       |
| `queue.continue`                              | `{ conversationId }`                                                                                                                                                                                                                                                   | `{ ok }`                                                                                     | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                                                                                                  |
| `conversations.create`                        | `{ kind, agentIds, leadAgentId?, title?, worktreeId?, hostId? }`                                                                                                                                                                                                       | `Conversation`                                                                               | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `agent.not_found`, `conversation.kind_unsupported` (for `channel` in every milestone: channels are created only by `channels.create`, L19 §3.2, R4108)             |
| `conversations.update`                        | `{ id, title?, tag?, pinned?, muted?, modelId?, providerConnectionId?, effort?, permissionMode?, autoCompact? }`; at least one field; `null` resets `tag`, `modelId`, `providerConnectionId`, `effort` or `permissionMode` to the lead agent's value; `tag` ≤ 64 chars | `Conversation`                                                                               | remote-allowed; `accessFor` (L01 §3.2): `local-only` when `permissionMode` is wider than the stored mode (L09 §3.2); remote-with-approval when the change of `modelId` or `providerConnectionId` is a crossing hop (L04 §5.9, §7) from the model in force (the conversation's, else the lead agent's): the run's credential is the lead agent's on both sides, so this is a change of provider connection, and a side it cannot name counts as crossing | `conversation.not_found`, `model.unavailable`                                                                                                                      |
| `conversations.markRead`                      | `{ id, upToMessageId? }` (absent = up to the latest message; M1 has no messages)                                                                                                                                                                                       | `{ unread }`                                                                                 | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                                                                                                  |
| `conversations.markUnread`                    | `{ id }`                                                                                                                                                                                                                                                               | `{ unread }`                                                                                 | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                                                                                                  |
| `conversations.finish` / `archive` / `reopen` | `{ id, force? }`                                                                                                                                                                                                                                                       | `Conversation`                                                                               | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `conversation.busy`, `conversation.kind_unsupported`                                                                                                               |
| `conversations.delete`                        | `{ id }`                                                                                                                                                                                                                                                               | `{ ok }`                                                                                     | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                              | `conversation.busy`                                                                                                                                                |
| `conversations.fork`                          | `{ fromMessageId, title? }`                                                                                                                                                                                                                                            | `Conversation`                                                                               | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `fork.invalid_point`                                                                                                                                               |
| `conversations.switchModel`                   | `{ id, modelId, providerConnectionId, effort? }`                                                                                                                                                                                                                       | `{ conversation, handoff: boolean }`                                                         | remote-allowed; `remote-with-approval` when the connection changes (a crossing hop, L04 §5.9; `accessFor`, R116)                                                                                                                                                                                                                                                                                                                                        | `model.unavailable`, `handoff.failed`, `guardrail.killed` (a switch that needs a handoff summary or a `window_change` compaction while the kill switch is engaged) |
| `conversations.export`                        | `{ id, format: 'markdown' }`                                                                                                                                                                                                                                           | `{ path }`                                                                                   | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                              | —                                                                                                                                                                  |
| `sessions.clear`                              | `{ conversationId }`                                                                                                                                                                                                                                                   | `{ sessionId }`                                                                              | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `conversation.busy`                                                                                                                                                |
| `sessions.rewind`                             | `{ conversationId, toMessageId, files: 'restore' \| 'keep', force?, expectedConflictDigest? }`                                                                                                                                                                         | `{ sessionId, restoredPaths, skippedPaths, composerText }`                                   | remote-allowed; `accessFor` (L01 §3.2): `remote-with-approval` when `files = 'restore'`                                                                                                                                                                                                                                                                                                                                                                 | `conversation.busy`, `rewind.invalid_point`, `rewind.no_checkpoint`, `rewind.conflict`                                                                             |
| `messages.react`                              | `{ messageId, emoji, on }`                                                                                                                                                                                                                                             | `Reaction[]`                                                                                 | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `message.not_found`                                                                                                                                                |
| `messages.delete`                             | `{ messageId }`                                                                                                                                                                                                                                                        | `{ ok }`                                                                                     | remote-allowed                                                                                                                                                                                                                                                                                                                                                                                                                                          | `message.not_deletable`                                                                                                                                            |
| `sessions.rebuildProjection`                  | `{ sessionId? }`                                                                                                                                                                                                                                                       | `{ rebuilt }`                                                                                | local-only                                                                                                                                                                                                                                                                                                                                                                                                                                              | —                                                                                                                                                                  |

- There is no `blocks.answer`, no `runs.runAnyway`, no `runs.resolveUnknown` and no
  `guardrails.extendRunBudget` (core#32, core#3, R35). Each answerable block is answered by exactly
  one command (§5.11.1). Extending a run budget is answering its `budget` approval with `extend`
  through `approvals.answer` (L09 §3.2); an unknown outcome is answered through the
  `outcome_unknown` approval (§6.2); approval retry and continue-without are L09's
  `approvals.retry` and `approvals.continueWithout`; their effect on the run is §4.1.
- M6 enables `session` creation for one lead (R2355). Only a session can
  supply `worktreeId`. Resolve a ready checkout by id in the creation transaction
  and reject an unavailable checkout with `code.worktree_not_found`. A
  conversation records no caller-supplied directory or new file permission.
  Publish the worktree and conversation changes atomically. Each new session
  conversation has its own identity even when the lead already has a DM.
  An omitted title is a derived empty value. Render the localized placeholder
  until the first reply sets an automatic title or the user chooses one.
- Internal callers (L17, L18, L19, L20) create conversations through the `Conversations.create` port,
  which also takes `origin`, `parentConversationId`, `taskId`, `automationId`, `hidden`,
  `permissionMode` and `instructionSource`. The RPC does not expose these. L20 uses the same port
  for coding sessions started by `assignIssue`, `fixChecks` and `sendNotes`, and for the ephemeral
  read-only session of `explainFailure` (`hidden = 1`; L20 §4.5, §5.9).
- `Conversations.openDm(agentId, tx?, principal?)` opens an agent's DM, creating it when the agent
  has none (idempotent; L10 `onboarding.createTeam`, L26 first run; the `dm` of a task, L17 §5.3, is
  never answered here, R4220), and
  `Conversations.deleteDms(agentId)` deletes every live DM led by the agent (L10 §5.4 step 6; in
  M1 a DM's only member is its lead). Each deleted DM is a tombstone purged after the retention
  (§5.9), like `conversations.delete`. The agent a conversation reads (name, permission mode) comes
  from L10's `AgentDirectory`.
- `Conversations.importHistory(tx, { agentId, conversation, sessions, messages })` (L10 §5.9
  "From an archive", L02 §5.10 "Add agents"): inserts a copied conversation as read-only history
  in the caller's transaction. Every `cnv_`, `ses_` and `msg_` id is new; `replyToId`,
  `forked_from_message_id`, `parent_conversation_id` and each session's parent are remapped
  through the id map of the same import (a reference outside the copied set becomes null). The
  log stays the source: per session the port appends `session.opened { reason: 'import' }`, one
  `message.created` per message (`imported: true`, `copiedFromId` = the archive's id, blocks with blob refs already
  remapped by L10), then `session.closed { reason: 'import' }`, and the projector builds the
  messages. The conversation gets `origin = 'import'`, `status = 'archived'`, `queue_state =
'open'`; no `runs`, `steps`, approvals or agent inputs are written. It stays read-only:
  `sessions.send`, `sessions.rewind`, `runs.retry`, clear, reaction changes, message removal and
  reopen on it fail `conversation.read_only`. A reader takes its cursor from the latest closed
  session. Listing messages and opening the event stream never create a live session.
  A whole copied reply is complete when projected. Rebuilding preserves the attachment metadata
  belonging to messages in the log. A missing owner rolls back the rebuild.
  `conversations.fork` works and gives a normal conversation that starts from the copied text,
  seeded as untrusted (L09 §4.3). The Core sets `imported: true` on every message copied
  from imported history, including through later forks. Ordinary copies retain their existing
  semantics. Never read this flag from the archive or infer it solely from `copiedFromId`.
  It is part of the creation event so deleting an ancestor cannot change it (R311).
  Membership is written
  through L19's port. Fails `rpc.invalid_input` when a message references a blob the import did not
  copy. Each imported attachment holds a new owner reference for its verified digest. Only
  the corresponding uploaded recording owns an audio block in attachment order. A distinct
  speech block retains its own reference even if the bytes are identical. Upload tokens,
  transcription selections and bridge consent never travel with the copy.
  Accept a rendered image only when the source message holds the exact attachment or the
  corresponding `image_block` digest at its original block index (R331). Strip archived card
  actions. Bind copied media to the new message in the same write as its log entries.
  Release attachment, audio and image owners during message deletion and conversation purge.
  A failed release rolls back the tombstone and log scrubbing. Retry releases images from
  the discarded suffix only.
  Allocate the ids for the entire set before linking its conversations. The archive path
  indexes record locations and digests in a disposable database during review. At commit
  it replays one checked message at a time in the caller's transaction. Enqueue live event
  payloads only for conversations with a listener or pending deltas. A subscriber arriving
  after publication can replay the committed log (R460). A conversation
  with no session gets an empty closed read cursor. Excluded branches, deleted content and
  superseded messages stay out of the new transcript. A historical decision or form becomes
  its title. Other controls with live references become inert code blocks. A malformed
  block, repeated id or ordinal, or a reference to an unverified file aborts the import.
  No existing local owner can vouch for an external blob reference.
- The run recorder of L21 receives `run_id`, `root_run_id`, `parent_run_id`, `task_id` and
  `automation_run_id` from the run; title, handoff, compaction and token-count calls pass the run
  that triggered them (L21 §5.1, work#38).
- `sessions.send` in a multi-agent conversation refuses with `agent.archived` a message that would
  start a run only for an archived agent (a message with no mention whose lead is archived, or
  whose only mentions are archived agents; L19 §5.1); a message that also reaches an active agent
  starts that agent's run and the archived one is listed in the notice.
- Commands on a mirror session are forwarded to the host Core through L24b's `HostRuns` port only
  when L24b defines a `hostlink.*` procedure for them; every other command on a mirror fails
  `host.unsupported_operation` (R50, §5.17).

### 3.5 Error and reason codes defined here

| Code                            | Retryable | Meaning                                                                                                                    |
| ------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------- |
| `run.not_found`                 | no        | no run with that id                                                                                                        |
| `run.invalid_transition`        | no        | the (state, event) pair is not in §4.1                                                                                     |
| `run.outcome_unknown`           | no        | resume refused while a step is `unknown` (§6.2); also the error shown on an `unknown` work row                             |
| `run.user_stopped`              | no        | cancel reason of a run a person stopped (row 24), and the reason shown on calls that stop aborted (§5.5)                   |
| `run.interrupted`               | no        | a call running outside both L08 sets when the Core exited (§6.1), or a failed CLI turn unsafe to repeat on fallback (§5.8) |
| `run.step_skipped`              | no        | an `unknown` step resolved `skip` (§5.11)                                                                                  |
| `run.external_session_required` | no        | an external-instruction run was enqueued into a conversation without `external_thread_key` (§5.3 rule 8)                   |
| `queue.full`                    | yes       | 20 queued runs in the session (§5.3)                                                                                       |
| `session.not_found`             | no        | no session with that id                                                                                                    |
| `conversation.not_found`        | no        | no conversation with that id                                                                                               |
| `conversation.kind_unsupported` | no        | the operation is not defined for this conversation kind (`finish` on a dm; at M1, `create` of a `channel` or `session`)    |
| `conversation.busy`             | no        | the operation needs no non-terminal run in the session (not retryable)                                                     |
| `conversation.read_only`        | no        | the conversation is imported history (`origin = 'import'`, §3.2); fork it to continue                                      |

`model.unavailable` (L04 §6) is returned by a model change that cannot be served
(`conversations.update`, `conversations.switchModel`): the chosen model is not in the catalogue or
its provider is not connected, or a `providerConnectionId` named without a model in force is not a
provider connection. It is distinct from `provider.model_unavailable`, the vendor's answer
during a call, which triggers L04's fallback.

Codes of other owners used here (`guardrail.*`, `approval.*`, `limit.reached`, `host.*`,
`automation.*`, and `data.replaced`, the cancel reason L02 §4.4's sealing step writes) keep their
owners' definitions. The message key of each code is
`error.<code>` in both locale files (L00 §4.5).

### 3.3 Streams

| Name              | Input                                            | Items                                                                                                                                                                                                                                                                              | Principal      |
| ----------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `sessions.events` | `{ conversationId, after?: { sessionId, seq } }` | `event` (persisted, with `seq`), `delta`, `tool.output`, `live.snapshot`, `session.switched`, `session.pending` (the messages of a mirror that its host has not taken yet, and those whose deletion is owed: the whole list each time, R4883), plus L01's `lagged` and `heartbeat` | remote-allowed |

`agents.live` (mood, activity, `workingCount`) is owned by L10 §3.3 and computed from L06's run
facts (§5.14).

Delta item: `{ kind: 'delta', messageId, blockIndex, channel: 'text' \| 'reasoning' \| 'tool_args', offset, text, afterSeq }`.

Tool output item (L08 §3.4; added in 0.4.0 by M3 N2): `{ kind: 'tool.output', sessionId, runId,
stepId, offset, text }` — a running call's live output, already redacted and coalesced; `offset` counts
the characters of that call's output sent before it. Live only: it is never persisted, never replayed
and not part of `live.snapshot`; a client that missed some reads the final result from
`tool.finished` / `toolCalls.get`.
`offset` is the character offset in that block where `text` starts. §5.2 defines replay.

### 3.4 Event catalogue (`session_events.type`)

| Type                                                                                                                                                               | v   | Payload                                                                                                                                                                                                                                                                                                                                                                                                  | Projection effect                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `session.opened`                                                                                                                                                   | 1   | `{ reason, seed, parentSessionId?, parentSeq?, predecessorSessionId?, copiedFrom?: { conversationId, sessionId, upToSeq } }`                                                                                                                                                                                                                                                                             | —                                                                            |
| `session.closed`                                                                                                                                                   | 1   | `{ reason }`                                                                                                                                                                                                                                                                                                                                                                                             | —                                                                            |
| `message.created`                                                                                                                                                  | 1   | `{ messageId, ord, author, blocks, replyToId?, notice?, runId?, copiedFromId?, deliveredBy?: { runId, taint } }` (`deliveredBy`: §5.10 delivered messages)                                                                                                                                                                                                                                               | insert message (`streaming` if agent, else `complete`)                       |
| `message.block_snapshot`                                                                                                                                           | 1   | `{ messageId, index, block }`                                                                                                                                                                                                                                                                                                                                                                            | replace block `index` (open block)                                           |
| `message.block_closed`                                                                                                                                             | 1   | `{ messageId, index, block }`                                                                                                                                                                                                                                                                                                                                                                            | replace block; update `text`; superseded snapshots may be pruned             |
| `message.block_updated`                                                                                                                                            | 1   | `{ messageId, index, block, by }`                                                                                                                                                                                                                                                                                                                                                                        | decision resolved, form submitted, worker/plan updates                       |
| `message.work_updated`                                                                                                                                             | 1   | `{ messageId, index, call?, removed?, status, durationSeconds }`: one row of a `work` block was added, changed or removed (R4836). It does not move `messages.last_seq`                                                                                                                                                                                                                                  |
| `message.blocks_discarded`                                                                                                                                         | 1   | `{ messageId, fromIndex, reason: 'retry' }`                                                                                                                                                                                                                                                                                                                                                              | drop blocks at and after the first discarded index, including pending deltas |
| `message.completed`                                                                                                                                                | 1   | `{ messageId, status: 'complete' \| 'stopped' \| 'failed' \| 'steered' }`                                                                                                                                                                                                                                                                                                                                | set status; preview, unread (§5.10)                                          |
| `message.superseded`                                                                                                                                               | 1   | `{ messageId, byMessageId }`                                                                                                                                                                                                                                                                                                                                                                             | status `superseded` (retry)                                                  |
| `message.deleted`                                                                                                                                                  | 1   | `{ messageId }`                                                                                                                                                                                                                                                                                                                                                                                          | status `deleted`, blocks emptied (§5.16: the source events are tombstoned)   |
| `messages.rewound`                                                                                                                                                 | 1   | `{ fromOrd }`                                                                                                                                                                                                                                                                                                                                                                                            | `branch = 'rewound'` for ord ≥ `fromOrd`                                     |
| `reaction.set`                                                                                                                                                     | 1   | `{ messageId, emoji, actor, on }`                                                                                                                                                                                                                                                                                                                                                                        | upsert/delete reaction                                                       |
| `member.joined` / `member.left`                                                                                                                                    | 1   | `{ agentId, via }`                                                                                                                                                                                                                                                                                                                                                                                       | `conversation_members` + system notice message                               |
| `run.queued`                                                                                                                                                       | 1   | `{ runId, trigger, inputMessageId?, queueOrd, directive?, listening? }` (`listening`: the members of the channel read the message first, L19 §5.1.1)                                                                                                                                                                                                                                                     | — (runs is source)                                                           |
| `run.state_changed`                                                                                                                                                | 1   | `{ runId, from, to, holdReason?, holdUntil?, errorCode?, errorParams? }`                                                                                                                                                                                                                                                                                                                                 | message mood, pending row                                                    |
| `run.steered`                                                                                                                                                      | 1   | `{ runId, messageId }`                                                                                                                                                                                                                                                                                                                                                                                   | —                                                                            |
| `step.started` / `step.finished`                                                                                                                                   | 1   | model steps: `{ stepId, kind: 'model', activityKey?, effectiveEffort? }` / `{ stepId, status, usageEventId? }`                                                                                                                                                                                                                                                                                           | `think` row in the work block                                                |
| `turn.context`                                                                                                                                                     | 1   | `{ runId, blobId, sha256, tokens, categories }` (L07 §5.1.1)                                                                                                                                                                                                                                                                                                                                             | —                                                                            |
| `tool.requested`, `tool.decided`, `tool.started`, `tool.finished`, `tool.failed`, `tool.denied`, `tool.cancelled`, `tool.unknown`, `tool.resolved`, `tools.loaded` | 1   | owned by L08 §3.4; `tool.started` carries the idempotency key (= `stepId`) and the view `activityKey`; `tool.resolved` = `{ stepId, resolution: 'happened' \| 'run_again' \| 'skip' }`                                                                                                                                                                                                                   | work block rows (L08 §9.1); `steps.status` copy; decision resolved           |
| `approval.requested` / `approval.resolved`                                                                                                                         | 1   | ids only; semantics L09                                                                                                                                                                                                                                                                                                                                                                                  | decision block                                                               |
| `input.requested` / `input.answered` / `input.expired`                                                                                                             | 1   | `{ requestId, kind: 'ask_user' \| 'request_decision' \| 'elicitation' \| 'sign_in' \| 'secure_form' }`; semantics L08/L15/L16/L03                                                                                                                                                                                                                                                                        | form or decision block                                                       |
| `computer.*`                                                                                                                                                       | 1   | owned by L23 §2.3                                                                                                                                                                                                                                                                                                                                                                                        | L23 §9                                                                       |
| `context.compacted` / `context.compaction_failed` / `context.cleared`                                                                                              | 1   | L07 §3.4                                                                                                                                                                                                                                                                                                                                                                                                 | notice message                                                               |
| `model.switched`                                                                                                                                                   | 1   | `{ from: {modelId, runtime}, to: {…}, handoff: boolean }`                                                                                                                                                                                                                                                                                                                                                | notice message                                                               |
| `model.fallback`                                                                                                                                                   | 1   | `{ from, to, reason, resetsAt? }` (L04); `resetsAt`: when the model that was left has something to give again (R4968)                                                                                                                                                                                                                                                                                    | notice message                                                               |
| `model.effort_adjusted`                                                                                                                                            | 1   | `{ from, to, modelId }` (L04)                                                                                                                                                                                                                                                                                                                                                                            | notice message                                                               |
| `model.fallback_blocked`                                                                                                                                           | 1   | `{ to, reason: 'crossing' \| 'unreachable' }` (L04 §5.9)                                                                                                                                                                                                                                                                                                                                                 | notice message                                                               |
| `queue.paused` / `queue.continued`                                                                                                                                 | 1   | `{ afterRunId? }`                                                                                                                                                                                                                                                                                                                                                                                        | `conversations.queue_state`                                                  |
| `runtime.full_access_capped`                                                                                                                                       | 1   | `{ runId, runtime, targetKey, unenforced, mode }`: a host Core capped a CLI session below `full-access` because the bundle's acknowledgement did not cover what it detected (L05 §5.14.3; core5#10)                                                                                                                                                                                                      | notice message                                                               |
| `checkpoint.created`                                                                                                                                               | 1   | `{ checkpointId, kind, status }`                                                                                                                                                                                                                                                                                                                                                                         | —                                                                            |
| `home.deferred_result`                                                                                                                                             | 1   | `{ callId, service, runId, result }`: the desktop's answer to a home call the host deferred and replayed (L24b §5.19); `result` is the procedure's output or a `KodaError`. Appended by the **host** to its own session log when it records the desktop's ack, and reaches the desktop's mirror by the normal pull (R77, edge4#7); the desktop never writes a `session_events` row into a mirror session | none (host-appended; mirrored by the pull)                                   |
| `usage.recorded`                                                                                                                                                   | 1   | `{ usageEventId }` (L21)                                                                                                                                                                                                                                                                                                                                                                                 | —                                                                            |

**Notice messages.** A row whose projection effect above is "notice message" projects nothing into
`messages` itself: the notice is its own `message.created` event (`author: system`, `notice` set,
with the `messageId` and `ord` the command generated) appended in the same transaction as the event
that causes it, so the projector stays pure (§5.9) and a rebuild yields the same rows (criterion 15).
A notice names a model by its name and not by its id (R5294).

Never persisted: `delta`, `live.snapshot`, `tool.output` (L08), `heartbeat`.

Optional `sessions.send.waveforms` entries bind 64 normalized peaks to distinct upload ids
in the same send. The attachment owner validates the recording and retains the measurements
privately when it consumes the receipt (L14 §5.5, R409).

At enqueue, `directive` binds an explicit user command to `{ kind: 'remember' }` or
`{ kind: 'skill', id, version }`. Arguments stay in the input message. Unmarked events, including
older versions, never acquire a directive at dispatch. Recheck skill visibility, identity and
version before execution, including after approval. A name collision cannot redirect a queued call.

Persisted domain events (L00 §4.6; rows of L18 §2.6, which holds the payloads): `run.queued`,
`run.started`, `run.held`, `run.paused`, `run.waiting` (wait kind and `waitSeq`), `run.resumed` (wait ended:
answered, retried or continued; L17; `waitSeq` counts the waits of the run from 1 in its own log, so
a restart neither repeats nor skips a number, R4221), `run.completed`, `run.failed`, `run.cancelled`,
`run.interrupted` (with `autoResume`: whether §6.1 step 7 re-queues it; L25), `message.deleted`,
`conversation.created`, `conversation.archived`,
`conversation.deleted` (on tombstone; L25 removes search rows). Bus-only domain event (not
persisted): `conversation.updated` `{ conversationId, kind, changed }`, emitted after the commit of
any change to the conversation's title, model (`modelId`, `providerConnectionId`, `effort`, by
`conversations.update` or `conversations.switchModel`), `permissionMode`, `autoCompact`, or
archived state (`archive`, `finish`, `reopen`); `changed` lists the fields that changed among
`title`, `model`, `mode`, `autoCompact`, `archived` (L07 recomputes context limits from it). The session stream records
a pause as `run.state_changed` with `to = 'paused'`. The same transition produces the stored
`run.paused` domain event for consumers such as the inbox (L25 §5.13). Consumed: `approval.requested`,
`approval.resolved`, `approval.expired`, `budget.exceeded`, `budget.changed`,
`guardrails.kill_engaged` (L09); `host.status_changed` (L24b); `usage_window.reset` (L04);
`agent.updated` (`taskLimit`), `agent.paused`, `agent.resumed` (L10); `runtime.process_exited`,
`runtime.auth_changed`, `runtime.detected` (L05); `vault.unlocked` (L03); storage state changes
(L02); `computer.session_ended` (L23); worktree release (L20). L18's catalogue is the single list of
persisted domain events and their payloads (work#23, R44); these names follow it.

## 4. State machines

### 4.1 Run states

Non-terminal: `queued`, `running`, `waiting_approval`, `waiting_input`, `paused`, `held`,
`interrupted` (resumable, never terminal). Terminal: `completed`, `failed`, `cancelled`.

| #   | From                                                             | Event                                                                                                                                                                  | Guard                                                                                                                                                                                                                          | To                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Triggered by                                                                                                   |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | —                                                                | enqueue                                                                                                                                                                | kill switch off (else `guardrail.killed`)                                                                                                                                                                                      | `queued`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | user, device, agent (L19), system                                                                              |
| 2   | `queued`                                                         | dispatch                                                                                                                                                               | head of session queue ∧ `queue_state = open` ∧ kill switch off ∧ every limit has a slot ∧ no hold condition (§4.2) ∧ the session's `copy_state` is not `copying` (§5.6) ∧ no compaction of the session is `running` (L07 §4.1) | `running`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | system (scheduler)                                                                                             |
| 3   | `queued`                                                         | dispatch                                                                                                                                                               | head ∧ a limit or condition of §4.2 blocks                                                                                                                                                                                     | `held(reason)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | system                                                                                                         |
| 4   | `held`                                                           | the reason's clear event (§4.2)                                                                                                                                        | all slots free, no other condition                                                                                                                                                                                             | `running`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | system                                                                                                         |
| 5   | `held`                                                           | the reason's clear event                                                                                                                                               | another condition blocks                                                                                                                                                                                                       | `held(other)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | system                                                                                                         |
| 6   | `running`                                                        | approval requested (L09 `ask`: tool, egress, persistent write)                                                                                                         | —                                                                                                                                                                                                                              | `waiting_approval`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | engine                                                                                                         |
| 6a  | `running`                                                        | a call becomes `unknown` without the run stopping (a remote-effect call hit its timeout, L08 §4.1)                                                                     | —                                                                                                                                                                                                                              | `waiting_approval` (its `outcome_unknown` approval, §6.2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | engine                                                                                                         |
| 7   | `running`                                                        | loop limit reached: steps, wall time or consecutive failures (L09 §5.12)                                                                                               | —                                                                                                                                                                                                                              | `waiting_approval` (a `limit` approval)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | engine                                                                                                         |
| 8   | `running`                                                        | input requested (`ask_user`, `request_decision`, MCP elicitation, sign-in of an MCP server or integration account, Secure Form)                                        | —                                                                                                                                                                                                                              | `waiting_input`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | engine                                                                                                         |
| 9   | `waiting_approval` / `waiting_input`                             | answered (allow, deny, `continue`, `extend`, submitted, an `outcome_unknown` answer that leaves no step `unknown`)                                                     | slot free, or external runtime (it kept its slot, §5.4)                                                                                                                                                                        | `running`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | user, device (first wins)                                                                                      |
| 10  | `waiting_approval` / `waiting_input`                             | answered                                                                                                                                                               | native runtime ∧ no slot                                                                                                                                                                                                       | `held(agent-busy \| task-limit)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | system                                                                                                         |
| 11  | `waiting_approval`                                               | `limit` or `budget` approval answered `stop`                                                                                                                           | —                                                                                                                                                                                                                              | `cancelled` (`limit.reached`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | user, device                                                                                                   |
| 12  | `waiting_approval`; `paused` with `resume_to = waiting_approval` | the approval expires at its `expires_at` (L09 §5.8.1, attended and unattended)                                                                                         | native runtime                                                                                                                                                                                                                 | `held(approval-expired)`; the call is denied and the model is not called. From `paused` with `resume_to = waiting_approval` (row 18) when that approval expires: the run stays `paused` and `resume_to` becomes `held(approval-expired)` (a resume is then row 20 and Retry row 13)                                                                                                                                                                                                                                                                                                                                                                                                | system                                                                                                         |
| 12a | `waiting_approval` / `waiting_input`                             | the approval expires                                                                                                                                                   | external runtime                                                                                                                                                                                                               | `interrupt('approval-expired')` (L05), then `held(approval-expired)`; the CLI's turn ends, its request is gone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | system                                                                                                         |
| 12b | `waiting_input`                                                  | the agent input expires (same expiry table, L08 §5.9)                                                                                                                  | —                                                                                                                                                                                                                              | as row 9 / 10, the tool returning `{ answered: false, reason: 'expired' }` (L08 §4.3); an unanswered question grants nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | system                                                                                                         |
| 12c | `running`, `waiting_*`                                           | an `outcome_unknown` approval of the run expires (unattended runs only, L09 §5.8.1)                                                                                    | —                                                                                                                                                                                                                              | `held(approval-expired)`; the call stays `unknown`. A `paused` or `interrupted` run is not moved: only the approval expires and the inbox offers Retry (core5#3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | system                                                                                                         |
| 13  | `held(approval-expired)`                                         | `approvals.retry` (L09) of an expired `tool`, `instructions.write`, `egress`, `limit` or `budget` approval                                                             | native runtime                                                                                                                                                                                                                 | `decide` runs again for the call (L09 §5.8.2 item 6): `ask` → `waiting_approval` with a new pending approval built from the new reasons; `allow` → the run is `queued` (head) and, on dispatch, runs the call without asking and continues with its result; `deny` → the denial is delivered and the run is `queued` (head). A second Retry while that approval is pending returns it instead of creating another. Retry of an expired `outcome_unknown` approval is not a run transition: L09 raises a new pending approval whatever the run's state and the run stays where it is (core5#3)                                                                                      | user, device (as answering it)                                                                                 |
| 13a | `held(approval-expired)`                                         | `approvals.retry`                                                                                                                                                      | external runtime                                                                                                                                                                                                               | as L09 §5.8.2 item 7 (core4#11, R76): kind `tool`/`instructions.write` → an in-memory, single-use grant bound to the run, tool, input hash and the approval's reason set, run → `queued`, the next turn's `TurnInput.preamble` says the user now allows that call; the identical repeat is allowed only if its `decide` result asks for no reason outside that set, else it asks; the grant lapses at turn end and is lost on restart (run held `approval-expired` again). `limit`/`budget` → `queued` and the same approval is raised again before the turn starts; `egress` → `queued`, re-raised at the next blocked connection; `outcome_unknown` → no run transition (row 13) | as answering the approval with `allow-once`: its `answerable_by`, and for a device scope `approve` (L09 §3.2)  |
| 13b | non-terminal (external runtime)                                  | boot finds a lost one-turn retry                                                                                                                                       | row 13a marker                                                                                                                                                                                                                 | `held(approval-expired)`, or `paused` with `resume_to = held:approval-expired` if paused or the switch is engaged. Forget the marker in the same transaction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | system                                                                                                         |
| 14  | `held(approval-expired)`                                         | `approvals.continueWithout` (L09)                                                                                                                                      | a `tool`, `instructions.write` or `egress` approval (an `outcome_unknown`, `limit` or `budget` approval: `approval.not_continuable`; there is no call to deny, L09 §5.8.2 item 6)                                              | `queued` (head); native: the next model call receives the denial; external: the next turn's `TurnInput.preamble` carries the fixed "denied: approval expired" notice (L05)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | user, device                                                                                                   |
| 15  | `running`                                                        | steer                                                                                                                                                                  | runtime supports steer ∧ the steer may join the head (§5.5 "Steer": not from `device:*` into a head whose effective mode is above `auto-edit`)                                                                                 | `running` (message injected at next step boundary)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | user, device                                                                                                   |
| 16  | `waiting_approval` / `waiting_input`                             | steer                                                                                                                                                                  | no `outcome_unknown` approval of the run is pending ∧ the steer may join the head (as row 15)                                                                                                                                  | `running` (open requests closed as `superseded` = deny) or row 10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | user, device                                                                                                   |
| 16a | `waiting_approval` / `waiting_input`                             | steer                                                                                                                                                                  | an `outcome_unknown` approval of the run is pending                                                                                                                                                                            | `waiting_approval`: the steer message is persisted at once; no approval or input is superseded (the `unknown` call stays `unknown` and its approval `pending`), no model call is made, and the message is injected when row 9 next returns the run to `running` (§5.5)                                                                                                                                                                                                                                                                                                                                                                                                             | user, device                                                                                                   |
| 16b | `running`, `waiting_*`                                           | steer or `runs.promote` from `device:*`                                                                                                                                | the head's effective mode is above `auto-edit` (L09 §5.1)                                                                                                                                                                      | unchanged; the message is queued as its own run (`disposition: 'queued_no_steer'`), device-initiated and capped at `auto-edit`; the head's pending approvals and inputs are not superseded and stay answerable by the device under L09 §5.8.3                                                                                                                                                                                                                                                                                                                                                                                                                                      | device                                                                                                         |
| 17  | `running`                                                        | pause                                                                                                                                                                  | native runtime                                                                                                                                                                                                                 | `running` with `pause_requested = 1`, then `paused` at the next step boundary (`resume_to = queued`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | user, device                                                                                                   |
| 17a | `running`, `waiting_*`                                           | pause                                                                                                                                                                  | external runtime                                                                                                                                                                                                               | `interrupt('user')` (L05; open requests cancelled `run_stopped`), then `paused` (`resume_to = queued`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | user, device                                                                                                   |
| 18  | `waiting_*` (native), `queued`, `held`                           | pause                                                                                                                                                                  | —                                                                                                                                                                                                                              | `paused` (`resume_to` = previous state; an open request stays answerable)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | user, device                                                                                                   |
| 19  | `running`, `waiting_*`                                           | kill switch engaged (L09 §5.16), or on a host Core the offline limit (L24b §5.26; named in `hello`)                                                                    | —                                                                                                                                                                                                                              | `paused` immediately (`resume_to = queued`); in-flight calls aborted (§5.5); pending approvals and inputs cancelled (`kill_switch`) **except `outcome_unknown` approvals**, which stay pending; the cancel pass runs first and the `outcome_unknown` approvals the aborts raise are created after it (core4#19)                                                                                                                                                                                                                                                                                                                                                                    | system                                                                                                         |
| 19b | `paused`, `interrupted`, `held(approval-expired)`                | the last `unknown` call of the run is resolved (`happened`, `skip`, or `run_again` once it has run; answerable while the kill switch is engaged, `run_again` excepted) | —                                                                                                                                                                                                                              | `paused` and `interrupted` stay as they are and resumable (rows 20–21, 37; after release when the pause came from the kill switch), and a `paused` run whose `resume_to = held(approval-expired)` was held by that call gets `resume_to = queued`; `held(approval-expired)` whose hold was that call → `queued` (head)                                                                                                                                                                                                                                                                                                                                                             | user (local-desktop)                                                                                           |
| 19a | `queued`, `held`                                                 | kill switch engaged                                                                                                                                                    | —                                                                                                                                                                                                                              | `paused` (`resume_to = queued`, `queue_ord` kept), so releasing the switch dispatches nothing by itself (core3#11); a run in `held(approval-expired)` keeps `resume_to = held(approval-expired)`, so after release a resume (row 20) returns it to that hold, where Retry, Continue without it and Stop are offered; its expired `outcome_unknown` approval can be retried at any time (row 13) (core5#3)                                                                                                                                                                                                                                                                          | system                                                                                                         |
| 20  | `paused`                                                         | resume                                                                                                                                                                 | kill switch off ∧ (`resume_to` is `waiting_*` and the request is still open, or `resume_to` is `held(approval-expired)`)                                                                                                       | `resume_to`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | user, device                                                                                                   |
| 21  | `paused`                                                         | resume                                                                                                                                                                 | kill switch off ∧ no step `unknown` ∧ otherwise                                                                                                                                                                                | `queued`, keeping its `queue_ord` (a run paused as the head stays the head)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | user, device                                                                                                   |
| 22  | `paused`                                                         | resume                                                                                                                                                                 | a step is `unknown` and row 20 does not apply, or kill switch engaged                                                                                                                                                          | `paused` (refused: `run.outcome_unknown` / `guardrail.killed`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —                                                                                                              |
| 23  | `paused`                                                         | request answered while paused                                                                                                                                          | —                                                                                                                                                                                                                              | `paused` (`resume_to = queued`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | user, device                                                                                                   |
| 23a | `interrupted` (native runtime)                                   | request answered while interrupted (row 35: pending requests stay answerable)                                                                                          | —                                                                                                                                                                                                                              | `interrupted`; the answer is recorded and applied at the rebuild of §6.1 step 6 when the run is resumed (row 37)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | user, device                                                                                                   |
| 24  | any non-terminal                                                 | stop                                                                                                                                                                   | —                                                                                                                                                                                                                              | `cancelled` (`run.user_stopped` when a person stopped it); every non-terminal descendant (`root_run_id`/`parent_run_id` tree, L19) is stopped too                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | user, device, system (conversation deleted, `automation.timeout` L18, parent stopped)                          |
| 25  | `running`                                                        | final answer, no pending tool calls                                                                                                                                    | —                                                                                                                                                                                                                              | `completed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | engine                                                                                                         |
| 26  | `running`                                                        | non-retryable error, `loop_detected` (L09 §5.12), retries exhausted                                                                                                    | —                                                                                                                                                                                                                              | `failed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | engine                                                                                                         |
| 27  | `running`                                                        | usage/rate limit after retries, no fallback (L04)                                                                                                                      | —                                                                                                                                                                                                                              | `held(usage-limit)`, `hold_until` = reset                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | engine                                                                                                         |
| 28  | `running`                                                        | budget projection crosses the run budget (L09 §5.13)                                                                                                                   | —                                                                                                                                                                                                                              | `waiting_approval` (a `budget` approval: `extend` or `stop`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | engine                                                                                                         |
| 28a | `running`, `queued`                                              | budget projection crosses an agent-day or workspace-month budget (L09 §5.13)                                                                                           | —                                                                                                                                                                                                                              | `held(budget)`; no approval                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | engine, system                                                                                                 |
| 29  | `held(budget)`                                                   | the period rolls over, or the limit is raised above spend, or the budget is disabled (`budget.changed`)                                                                | —                                                                                                                                                                                                                              | `queued`, keeping its `queue_ord` (a run held behind the head returns behind it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | system (user raises the budget locally, L09 §3.2)                                                              |
| 30  | `held(usage-limit)`                                              | model switched                                                                                                                                                         | —                                                                                                                                                                                                                              | `queued`, keeping its `queue_ord`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | user, device                                                                                                   |
| 30a | `held(usage-limit)`                                              | `runs.resume` by the user (Retry on the hold), or a `providers.test` that moves the run's credential to `ok` (L04 §5.9)                                                | kill switch off                                                                                                                                                                                                                | `queued`, keeping its `queue_ord`; if the window is still exhausted the next call returns to row 27 (covers a null `hold_until`: an API key out of credit, a CLI that reports no reset)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | user, device, system                                                                                           |
| 31  | `running`                                                        | a condition of §4.2 arises mid-run (offline, credentials, runtime-unavailable, computer-busy, storage)                                                                 | native runtime                                                                                                                                                                                                                 | `held(reason)` at the current step boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | engine                                                                                                         |
| 31a | `running`, `waiting_*`                                           | a condition of §4.2 arises mid-run                                                                                                                                     | external runtime                                                                                                                                                                                                               | `interrupt('budget')` for a budget hold, else `interrupt('hold')` (L05 §3.1; open requests cancelled), then `held(reason)`; the next dispatch resumes the CLI session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | engine                                                                                                         |
| 31b | `running`                                                        | a `delegate { wait: true }` call is deferred because the run is on a host Core whose link to the desktop is down (L19 §5.4, L24b §5.32)                                | —                                                                                                                                                                                                                              | `held(home)`: the `delegate` call stays `running` with its idempotency key; native runtime at once, external runtime after `interrupt('hold')` as row 31a                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | engine (host Core)                                                                                             |
| 31c | `running`                                                        | a deferrable `home.*` write returns `{ status: 'deferred_full' }` (500 pending calls on the host, L24b §5.19; core4#16)                                                | —                                                                                                                                                                                                                              | `held(home)` until the backlog drains at the next link; the call's result `{ status: 'deferred_full' }` says the write was not recorded, and after the hold clears the model sees it and may repeat the call; native at the step boundary, external runtime after `interrupt('hold')` as row 31a                                                                                                                                                                                                                                                                                                                                                                                   | engine (host Core)                                                                                             |
| 32  | `running`                                                        | Core quits gracefully (quit, update)                                                                                                                                   | —                                                                                                                                                                                                                              | `interrupted` (in-flight calls aborted first, §5.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | system                                                                                                         |
| 33  | `running`                                                        | found at boot with a different `boot_id`                                                                                                                               | —                                                                                                                                                                                                                              | `interrupted`, `recovery_count += 1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | system (recovery)                                                                                              |
| 34  | `waiting_*` of an external runtime                               | found at boot                                                                                                                                                          | —                                                                                                                                                                                                                              | `interrupted`; open request cancelled (`core_restart`), inbox item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | system (recovery)                                                                                              |
| 35  | `waiting_*` of the native runtime                                | found at boot                                                                                                                                                          | recovery classified one of its calls (§6.1 step 4)                                                                                                                                                                             | `interrupted`; pending requests stay answerable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | system (recovery)                                                                                              |
| 36  | `running`, `waiting_*` (external runtime)                        | CLI runtime child exits unexpectedly                                                                                                                                   | first exit in this run ∧ the runtime handle is `resumable` (L05)                                                                                                                                                               | `interrupted` (open requests cancelled `core_restart`), then row 37 automatically                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | system                                                                                                         |
| 36a | `running`, `waiting_*` (external runtime)                        | CLI runtime child exits unexpectedly                                                                                                                                   | second exit in this run, or the handle is not `resumable`                                                                                                                                                                      | `failed` (`runtime.process_exited`); open requests cancelled `run_stopped`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | system                                                                                                         |
| 37  | `interrupted`                                                    | resume (user, or auto policy §6.1)                                                                                                                                     | no step `unknown`                                                                                                                                                                                                              | `queued` (head); `paused` (`resume_to = queued`) while the kill switch is engaged (invariant below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | user, device, system                                                                                           |
| 38  | `interrupted`                                                    | resume                                                                                                                                                                 | a step is `unknown`                                                                                                                                                                                                            | `interrupted` (refused: `run.outcome_unknown`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —                                                                                                              |
| 39  | every non-terminal state except `interrupted`                    | a person stops a worker (`workers.stop`, L19 §5.7)                                                                                                                     | —                                                                                                                                                                                                                              | `interrupted`, error `run.user_stopped`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | interrupt the turn as in row 17a and cancel pending requests; the run is never re-queued automatically (R4193) | `run.interrupted` |

**Several answers of one CLI turn (R5859).** A CLI calls tools side by side, so its turn can wait for
an approval, a question and a form of an MCP server at once. The state is that of the first of them.
Rows 9 and 12b move the run only when the last open one is settled, whichever kind it is. Its other
calls start in the meantime (R5851). In `paused` and `held` none does, as for a native run.

**Kill-switch invariant (core5#3).** While the kill switch is engaged no row leads to `queued` or
`running`. Rows 1, 2, 20, 21 and 30a are guarded above; rows 4, 5, 9, 10, 19b, 29, 30 and 37,
when the switch is engaged, end in `paused (resume_to = queued)` instead of their target, and §6.1
step 7 resumes nothing automatically while it is engaged. Rows 13, 13a and 14 (Retry and Continue
without it of an expired approval of any kind except `outcome_unknown`) are refused with
`guardrail.killed` while the switch is engaged: the approval stays `expired`, the run stays where
row 19a put it (`paused` with `resume_to = held(approval-expired)`), and both actions are offered
again after release and resume (L09 §5.16). Retry of an expired `outcome_unknown` approval is not a
run transition and works while engaged (row 13). Only release followed by a resume (rows 20–21)
dispatches such a run.

Native `waiting_*` runs survive a Core restart unchanged (row 35 aside); `paused` and `held` runs
survive unchanged and held conditions are re-evaluated at boot. External-runtime `waiting_*` runs do
not, because the CLI blocked on the callback is gone (row 34). Every transition writes
`run.state_changed` and bumps topics `conversation:<id>` and `agent:<id>`. A **command** for a
(state, event) pair not in the table returns `run.invalid_transition`; a **system event** for such a
pair (an expiry, a hold's clear event, a process exit) changes nothing. This table applies to the
runs a Core executes itself: a host Core applies it to its own runs (rows 19, 31b and 31c are for
them), and the state machine of a mirrored run on the desktop is L24b's (R50): the desktop's row for
it shows the state L24b §4.6 and the mirrored events give it and is not driven by this table
(§5.17).

**External runtimes** (rows 9, 12a, 13a, 14, 17a, 31a; core3#3). A CLI blocked on a permission or
input callback cannot be parked without ending its turn: Koda can only answer the callback or
interrupt the turn. So an external-runtime run keeps its slot while `waiting_*` (§5.4) and an
answer always resumes it; expiry, pause and mid-run holds interrupt the turn
(`InterruptReason` per L05 §3.1) before parking, after which the CLI's request no longer exists and
the next dispatch starts a new turn on the same CLI session with a fixed notice in
`TurnInput.preamble`.

**Who drives a run that returns to `running`** (adv-m3 engine #2, #6). Rows 2 and 4 are the
scheduler's, which starts the driver. Rows 9, 12b and 16 (an answer, an input expiry, a steer) can
reach a native run no driver waits on any more: it was paused and resumed (rows 18, 20), or the
Core restarted while it waited on an approval that has no step (`limit`, `budget`, `egress`). The
transition therefore starts the driver after its commit; starting a run already driven is a no-op.
A driver that starts a run afresh first applies what happened while nobody drove it: a `continue`
answer to the run's last `limit` approval that no model step has used yet grants the next batch,
and a steer newer than a still-open request closes it as `superseded` (row 16; row 16a keeps it);
before its first model step it waits for a `run_again` of the run still executing (§6.2), so the
model sees that result and never a placeholder (adv-m3 r2 N3).
"Superseded = deny" holds for the run's own approvals too: a steer during a `limit` or `budget`
approval grants nothing, and the limit or budget is evaluated again before the next model call.
Row 20's guard "the request is still open" is a pending blocking approval or a pending agent input
of the run. No call of a run that is not `running` starts (adv-m3 engine #7, r2 N1; the turn of a CLI
also starts calls in `waiting_*`, §4.1): before it
starts any call, L08's pipeline waits until the run is `running` again (or terminal, or the call's
signal aborts). An allow that leaves the run `paused` or `held` (rows 10, 23) therefore executes
nothing at once: the call waits, the step's later calls wait behind it (a later call that needs
approval is raised only once the run runs again, so its answer is a row 9 transition), and when the
run is dispatched again (rows 4, 21) the driver, still on that step, runs the approved call first.
Verify that the committed paused state points to the queue and that the next request
belongs to that same run before accepting a second answer (R3278).
A stop or the kill switch cancels the waiting call; a quit leaves it `awaiting_approval` with its
answered approval, and the run's next start after the restart runs it once under its own step id
(the §6.1 step 6 rebuild) before the model is called. `run_again` (row 19b) is the one exception:
it may run on a non-terminal run without a dispatch, for a Koda-executed call only (§6.2).
Every transition to `cancelled` closes pending inputs and cancels pending approvals with
`run_stopped` in that transaction. An `outcome_unknown` approval remains answerable because
the effect may already have happened (AC 70). A failed cleanup rolls the transition back.

### 4.2 Hold reasons

The canonical list is L00 §5.1. Each reason, who owns the condition, when it is set, from which
states, and the event that clears it (core#21):

| Reason                | Owner                  | Set when                                                                                                                                        | From                                                                                                | Clears when                                                                                                                                                                                                                                                                                                                             |
| --------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-busy`          | L06 / L10              | the agent has `taskLimit` runs in `running` (task runs count, L17)                                                                              | `queued`, `waiting_*` (row 10)                                                                      | one of them leaves `running`                                                                                                                                                                                                                                                                                                            |
| `task-limit`          | L06 / L26 / L04 / L24b | a global, provider-connection or host limit is full (§5.4)                                                                                      | `queued`, `waiting_*` (row 10)                                                                      | a slot frees                                                                                                                                                                                                                                                                                                                            |
| `channel-limit`       | L19                    | the conversation's active-worker limit is full (L19 §5.3)                                                                                       | `queued`                                                                                            | a worker of that conversation stops counting as active (L19)                                                                                                                                                                                                                                                                            |
| `usage-limit`         | L04                    | provider or subscription window exhausted and no fallback; `hold_until` = L04 `limitResetAt`                                                    | `running`, `queued`                                                                                 | `hold_until` passes (`usage_window.reset`), or the model is switched (row 30), or `runs.resume` by the user (Retry) or a `providers.test` that moves the run's credential to `ok` (row 30a) — the only exits when `hold_until` is null; such a run is a needs-you row meanwhile (L25 §5.13 row 8, reason `usage`)                       |
| `budget`              | L09                    | an agent-day or workspace-month budget would be exceeded (L09 §5.13); the run budget asks instead (row 28)                                      | `running`, `queued`                                                                                 | row 29: period rollover, limit raised above spend, or budget disabled                                                                                                                                                                                                                                                                   |
| `offline`             | L24b / L04             | execution host offline or provider unreachable after up to three attempts (L04 §5.10)                                                           | `running`, `queued`                                                                                 | `host.status_changed` to online, or a probe succeeds (below)                                                                                                                                                                                                                                                                            |
| `credentials`         | L03 / L04 / L16 / L24b | a credential the run needs is missing, expired, or the vault is locked                                                                          | `running`, `queued`                                                                                 | `vault.unlocked`, or the owner's event that the credential is valid again                                                                                                                                                                                                                                                               |
| `runtime-unavailable` | L05                    | the CLI runtime is missing or not signed in, with no fallback                                                                                   | `running`, `queued`                                                                                 | `runtime.auth_changed { signedIn: true }` or `runtime.detected` for that runtime                                                                                                                                                                                                                                                        |
| `agent-paused`        | L10                    | the agent is `paused` (L10 §4.1); a `running` run of a paused agent finishes                                                                    | `queued`                                                                                            | `agent.resumed`                                                                                                                                                                                                                                                                                                                         |
| `approval-expired`    | L09                    | a pending approval expired (rows 12, 12a, 12c); agent inputs do not hold (row 12b)                                                              | `waiting_approval`, `running` with an `unknown` step (12c), `paused` with that `resume_to` (row 20) | rows 13, 14, 19b, or stop                                                                                                                                                                                                                                                                                                               |
| `worktree-busy`       | L20                    | another run holds the session's worktree (L20)                                                                                                  | `queued`                                                                                            | L20 releases the worktree                                                                                                                                                                                                                                                                                                               |
| `computer-busy`       | L23                    | the run asks for the screen or a browser profile another session controls                                                                       | `running`                                                                                           | `computer.session_ended` for that session                                                                                                                                                                                                                                                                                               |
| `storage`             | L02 / L21              | an event or ledger append fails for lack of space, or L02's disk state is `critical` at dispatch                                                | `running`, `queued`                                                                                 | L02's disk state leaves `critical`                                                                                                                                                                                                                                                                                                      |
| `home`                | L24b / L19             | a host run waits for a deferred home call it asked to wait for (row 31b), or the host's deferred backlog is full (row 31c); only on a host Core | `running`                                                                                           | row 31b: the call's result arrives at replay (L24b §5.19, reconnect step 6, §5.28: the call finishes with it); row 31c: the backlog has drained below the cap, or L09's unattended expiry (§5.8.1) passes: the call finishes `{ status: 'deferred', callId }` and the later result reaches the conversation as a worker card (L19 §5.4) |

**How M3 evaluates the conditions** (adv-m3 engine #5). The scheduler reads a hold probe at
dispatch and on every pass (§5.4): L02's disk state `critical` → `storage`; a missing, rejected or locked
credential with no authorised replacement → `credentials`. The probe uses the same agent pin,
default and rotation consent as the run. A condition the probe observed clears on the first
pass that sees it resolved. A successful user test of the active credential clears its matching
credential dwell and requests an immediate pass, even before the first probe. The scheduler still
checks the live condition and available slots. An offline probe uses the run's current authorised credential.
A condition hold (`offline`, `storage`, `credentials`) whose condition that probe cannot see (a
mid-run `storage.disk_full` before the disk guard reads `critical`, a `vault.locked` of another
credential, an unreachable provider) keeps its run held for a minimum dwell (`offline` 60 s,
`storage` and `credentials` 30 s) that doubles with each hold of the same reason since the run's
last completed model step, up to 30 min; only then does the run try again, so a condition that
persists never loops (adv-m3 r2 N4). An `offline` run past its dwell is not dispatched to find
out: the provider is probed (its model list: no model call, no ledger row, nothing written to the
run) and the hold clears only once the provider answers. A failed or rejected probe waits
the next, longer dwell. When the way out has just come back (the network of this computer, or on a
host the link of its desktop, whose model servers it may use), the provider is asked at the next pass
and then every 5 s for a minute, and these probes do not lengthen the dwell (R5716). The runner discards replies received after it closes. A drive that ends before its first model step writes no agent message: the run's message
opens with its first model step (or a card of the run's own, a `limit` approval), so a retry
that holds again adds no empty message. Mid-run (row 31) a failure `vault.locked` holds `credentials`, `provider.unreachable` and
`provider.local_unreachable` hold `offline`, `host.offline` and `host.unreachable` hold `offline` too
(the run goes on when its host is back), `storage.disk_full` holds `storage`. Row 27 stores as
`hold_until` the provider's own reset hint (`retry-after` of the last attempt), else L04
`limitResetAt` of the latest billed chat credential (the current selection before billing),
else null. A pass at or after a known
`hold_until` clears the hold (row 4 or 5; at most one 5 s pass late), a null one waits for row 30
or 30a. Row 29 runs after a committed change to the run's effective agent-day or workspace-month
budget. Editing a run limit or another agent's budget leaves the hold intact. At boot and on each
scheduler pass, the Core also compares the workspace day of each budget hold with today's day.
This catches a missed midnight even for runs behind the head of a queue. Spend at or above
either enabled period limit keeps the run held. Once clear, the run returns to `queued` in place
before the scheduler checks any other dispatch condition. If the next call's projection still
crosses, row 28a holds it again. `host.status_changed` (L24b) and
`runtime-unavailable` (L05, external runtimes) arrive with their owners (M10, M6).

A `held(home)` run releases its slots like any hold. Its `delegate` call is the only tool call that
stays `running` while its run is held; boot recovery (§6.1) leaves it as it is, because its
result is kept in the host's `deferred_home_calls` row (L24b §2.7) and arrives by replay. When the
hold clears, the run returns through row 4 or 5 and the model's next call sees the `delegate`
result.

When the append that would record `held(storage)` itself fails, the scheduler keeps the run held in
memory and writes the transition with the next successful write; if the Core stops first, boot finds
the run `running` and row 33 applies.

### 4.3 Conversation status

| From                    | Event                                              | To                        | By                                    |
| ----------------------- | -------------------------------------------------- | ------------------------- | ------------------------------------- |
| `active`                | finish (kind `session`, or origin `fork`/`worker`) | `finished`                | user, device, agent (L19 worker done) |
| `active` / `finished`   | archive                                            | `archived`                | user, device                          |
| `finished` / `archived` | reopen, or `sessions.send`                         | `active`                  | user, device                          |
| any                     | delete                                             | tombstoned (`deleted_at`) | user (local-only)                     |

A busy conversation rejects finish, archive and delete with `conversation.busy`. With
`force: true`, finish and archive first stop the head and cancel the queue (row 24).
`finish` on an ordinary dm returns `conversation.kind_unsupported`. A fork can finish even
when it inherits the dm kind. Archiving it preserves `finishedAt`. Reopening explicitly
or by a successful send clears both `finishedAt` and `archivedAt`.

A transition this table does not list (finish from `finished` or `archived`, archive of an
archived conversation, reopen of an active one) is a no-op that returns the conversation
unchanged. Delete tombstones the row and enqueues a durable `conversations.purge` job (dedup key
per conversation) that hard-deletes it 30 days later. Before cascade, the purge transaction
releases attachment and compaction references belonging to that conversation, including native
items, and removes its inspection metadata (R332). A fork has its own references. In M1 a conversation stores only its lead
member (`agentIds` has exactly one id; more is `rpc.invalid_input` until channels, M5), there is
at most one visible live `dm` per agent (creating another returns the existing one), and
`markRead`/`markUnread` change only the read state, not `updatedAt` or the list order.

### 4.4 Message status

`streaming → complete | stopped | failed | steered(→complete)`; `complete → superseded` (retry);
any → `deleted`. Only agent messages stream; user and system messages are created `complete`.

### 4.5 Mirror session sync state (§5.17)

`sessions.sync_state` takes the values `live`, `behind` and `detached`; the machine (events, causes
and what `detached` means) is L24b §4.5's (R50). L06 stores the column and shows it
(`SessionView.syncState`, §9).

## 5. Rules and limits

### 5.1 Streaming persistence

1. Deltas never enter `session_events`. The engine keeps, per streaming message, the current text of
   its open block in memory.
2. The open block is persisted as `message.block_snapshot` every **500 ms** of streaming or every
   **8 KB** of new text, whichever comes first, and as `message.block_closed` when the block ends
   (L27 criterion 12).
3. When a message completes, its `block_snapshot` rows are deleted in the same transaction as
   `message.completed`, retaining closed blocks and any discard boundaries. This and message deletion (§5.16) are
   the only mutations the log allows outside conversation purge. The writer releases the live
   block and its snapshot timer only after completion commits. A rollback during cancellation
   lets the same stream continue from its existing text and offsets.
4. A reload during a run therefore loses at most 500 ms of text from the log, and none in practice:
   the live snapshot (§5.2) comes from memory.
5. When a stream fails and is retried from the start (L04 §5.10), append
   `message.blocks_discarded` with the first block index of the failed attempt. Discard the
   suffix in memory, in replay and in the live view, including any buffered deltas. Keep earlier
   steps of the same message. The next attempt starts at that index with offset zero. Emit a
   retry notice and retain the failed attempt's usage separately (L21).

### 5.2 `events({after})` replay

1. The server subscribes the client to the live bus for the conversation's active session and
   buffers items.
2. It reads persisted events with `seq > after.seq` in pages of 500 and sends them.
3. For every message still `streaming`, it sends `live.snapshot { messageId, index, block, offset }`
   from memory.
4. It flushes the buffer, dropping persisted events already sent and deltas whose `offset + length`
   is at or before the snapshot offset.
5. Client rule: apply a delta when `offset == current length`; trim the overlap when
   `offset < length`; on a gap (`offset > length`) drop it and wait for the next snapshot.
6. If `after.sessionId` is not the active session, the server sends the remaining events of that
   session, then `session.switched { sessionId }`, then the new session from seq 0.
7. A slow subscriber is handled by L01 §5.7: it receives `lagged { resumeAfter }` and resubscribes
   with `after: resumeAfter`, which this algorithm serves from storage plus a fresh live snapshot.
   If `resumeAfter` belongs to a purged conversation the Core answers `conversation.not_found`.
8. If `after.seq` is greater than the session's `last_seq` (the data was restored or imported, L02
   `data.epoch`), the Core answers `resync` (L01 §5.8) and the client refetches.
9. Without `after` the stream starts at the head of the active session: it sends the live snapshot
   and later events only (the client reads history with `messages.list`, whose `asOf` it passes
   on its next subscription). The mock and real transports send a snapshot even when idle.
   Replaying a closed session includes its closing events and skips scrubbed message bodies.
10. Credit (L01 §5.7): every item but `heartbeat` counts at a stream position that grows with
    each item sent (a session's `seq` restarts at a clear or rewind, so it is not the position).
    `streams.ack` carries the last `{ sessionId, seq }` the client applied; the Core maps it to the
    position of the last item that brought the stream to that session at or below that seq.
    Deltas move no cursor, so they are freed only by a later acknowledged cursor; a well-formed
    cursor the stream never reached frees nothing, any other cursor is `rpc.invalid_input`.
    Both transports release the stream on cancellation. Later acknowledgements for that id
    return `rpc.not_found` until it is used for a new subscription.

### 5.3 Queue

1. Each session has one FIFO queue ordered by `queue_ord`. Only the head may be `running` or
   `waiting_*`; runs behind it wait in `queued` whatever the head's state (paused, held, waiting,
   interrupted), or in `paused`/`held` when the kill switch or a hold parked them (rows 19a, 31;
   they keep their `queue_ord` and return to `queued` in place, row 21).
2. At most **20** runs wait behind the head per session (`queue.full`): `queued` ones and those
   parked in place (`paused` with `resume_to = queued`, `held`, `interrupted`; adv-m3 engine #14).
3. Enter while a run is active queues (`delivery: 'queue'`); ⌘↵ steers (`delivery: 'steer'`). Only a
   steer supersedes the head's pending approvals and inputs (row 16), and never an
   `outcome_unknown` approval: while one is pending the steer is persisted and waits (row 16a). A
   queued message supersedes nothing. Keep pending inputs out of earlier turns until their run
   starts. A person's `/plan <text>` queues a separate run even on steer or promotion (R392).
   Narrow that run's mode to `plan` on enqueue and retry. The conversation and agent retain
   their previous settings. A steer or `runs.promote` from `device:*` joins the head
   only when the head's effective mode is at or below `auto-edit`; otherwise it is queued as its
   own run (row 16b; L09 §5.1).
4. After a run with `unattended = 0` ends `failed`, the conversation's `queue_state` becomes
   `paused_after_failure` (`queue.paused`); the next runs stay `queued` until `queue.continue` or a
   new `sessions.send`, which also continues the queue. `runs.retry` of the last answer of a paused
   queue continues it too, and the new run goes before the ones that wait (R4660). The queue stays
   `open` while the next run answers the same message: one member of a channel that fails does not
   silence the others (L19 §5.1.1). The failure of a run with `unattended = 1`
   (an automation, routine or bridge run, L09 §5.14) leaves the queue `open`: the pause exists so a
   person decides whether queued follow-ups still make sense, and an unattended run has no such
   person; L18's run record and L25's inbox item already report the failure.
5. `stop` does not clear the queue: the next run is dispatched.
6. Channel replies (L19) are runs in the same session queue, so agents in one channel answer one
   after another, in the order of L19 §5.1 and §5.1.1. Parallel work in a channel happens through workers, which are child
   conversations (`origin = 'worker'`) with their own sessions. Mentions in `sessions.send` text are
   parsed with L19's canonical parser (including `@everyone`) before the runs are enqueued.
7. `runs.promote` turns a queued run into a steer of the head when the head is `running` or
   `waiting_*` (rows 15, 16, 16a), its runtime steers and the steer may join it (rule 3, row 16b):
   the head gets `run.steered` with the queued run's input message, the queued run ends
   `cancelled` (no error code: its message now belongs to the head) and the command returns the
   head's view. Otherwise it moves the run to second place.
8. **External-instruction runs** (`instruction_source = 'external'`, L09 §5.6.1; core3#4) are
   enqueued only into a conversation whose `external_thread_key` is the delivering
   `(account, thread or sender)` pair; for a chat bridge the key always includes the sender
   (`<acc_id>:<chat_id>:<external_user_id>`), so in a group chat each paired sender, the owner
   pairing included, has its own conversation and an owner's turns and an outside sender's never
   share a session (R80, work4#6). The first delivery for a key creates that conversation (one per
   key, `origin = 'bridge'`, the delivering agent as its only member) and later deliveries reuse
   it; when the user deleted it, the next delivery creates a new one, and the deleted conversation
   keeps its key with a `:closed:<id>` tail (R4700). Replies still go to the chat, addressed to that sender. Text of a bridge message is never
   parsed for mentions (rule 6 applies only to `sessions.send`): `@Agent` in it is plain text. Enqueuing one anywhere else returns
   `run.external_session_required`. So an external run's history is only that thread's own session,
   never an internal conversation's; memory and knowledge reach it only per the agent's
   `external_memory` and `external_knowledge` opt-ins, and its only file root is
   `<outputDir>/external/<cnv_id>/` (L07 §5.1, L09 §5.6.1). On a CLI runtime that folder is also
   the CLI session's `cwd` and only root (L05 `runtime_sessions.cwd`, L07 §5.11), and the run is
   accepted only under L09 §5.6.1's runtime rule.

   The internal delivery port (R990, ADR 0085) validates the envelope and consults the
   pairing or automation registry inside the writer, including on replay. The registry
   supplies the bound agent, current owner status and permission to accept the delivery.
   The production adapter also checks the effective agent audience. An account must be
   connected and linked to that agent. Missing or expired eligibility starts no work.
   Bridge conversations are hidden DMs, webhook conversations are hidden sessions with
   origin `automation`. A supplied conversation id must already match the resolved key.
   A different agent, owner status or instruction source cannot inherit an existing
   thread. The original receipt wins on a duplicate. Public sends, steering by new
   message and retries cannot inject desktop instructions into a delivery thread.

   An expected refusal is a result, not an exception (R4125). The port returns `dropped` with a
   reason of L18 §2.3 (`bridge_drops`). A paused agent's message is stored and its run is held
   `agent-paused`. The bridge checks pairing and rate first. The engine checks agent status,
   audience and acknowledgement in the transaction that creates the run.

   Delivery never resolves slash commands or attachments from the incoming text. Bridge runs use the
   channel trigger and system principal. Automation runs use the automation trigger with the
   principal, thread key and `aut_` or `rtn_` id that the automation module built from L18 §5.9. The
   engine checks only their form and builds the key `aut:<id>[:<thread>]` from them (R4126). Both are unattended. External instructions start tainted
   with a mode no wider than ask. Group messages taint even a paired owner's run. The current chat
   window is included as untrusted input for this run alone before token checks. Neither the
   transcript nor the frozen context of an earlier run replays the window. On restart the optional
   in-memory copy is omitted.

9. **One way to start work** (R4127). Tasks, automations, bridges, channels and workers create runs
   only through the engine port `startWorkRun`, inside a transaction that the caller opened.
   `sessions.send` and the delivery port of rule 8 use it too. Agent, conversation or thread key,
   trigger, ledger purpose, principal, attended flag, instruction source, start taint and its sources, mode cap,
   chain depth, depth, parent and root run, task, automation run, slot lender, message and
   idempotency key are all required, and a caller without a value passes null. The start taint is
   written with the run, never after it. The port returns `queued`, `duplicate` or a typed refusal.
   Every check comes before the first write, so a refusal leaves the caller's transaction as it was
   and publishes nothing. A failure after the checks is not a refusal: it rolls the caller back
   (R4136). A caller that needs an empty session asks for a `fresh` one, which is refused with
   `conversation.busy` while the active session has a live run. The instruction of a run that Koda
   started may have a `system` author (L18 §5.8). The model reads it as the user turn of that run;
   every other `system` message stays out of the context. Its text never resolves a slash command.
   When the run opens its session, the runtime's policy judges the agent in the conversation, because
   the session has no row yet. The check before dispatch judges the stored session (R4190).
   The first delivery of an outside sender writes its hidden conversation with the run as well, so
   the policy judges the agent alone; from the lease on, the stored conversation decides (R4307).

### 5.4 Concurrency limits

A run may enter `running` only when all four have a slot. Only `running` holds a slot;
`waiting_*`, `paused`, `held` and `interrupted` release it. Exception (external runtimes, §4.1): a
run of an external runtime keeps its slots while `waiting_*`, because its CLI turn is still open;
it releases them when it is interrupted and parked (rows 12a, 17a, 31a). Exception (L19 §5.3, slot lending): a
run blocked on a `delegate` result lends its global and per-conversation slots to that child, and
lending of the `taskLimit` slot follows the chain of blocked callers: a child is dispatched against
the `taskLimit` slot of the nearest ancestor run of the same agent that is blocked on this child's
branch (`runs.lender_run_id` names that ancestor for the agent slot; with none, the child needs a
free slot of its own agent). So `B → A → B` with B's `taskLimit = 1` completes: the depth-2 B worker
uses the root B run's slot. The dispatcher counts the child against the lender and the slots return
when the child is final.

| Limit                   | Default                                  | Range | Hold reason  | Owner of the setting                             |
| ----------------------- | ---------------------------------------- | ----- | ------------ | ------------------------------------------------ |
| Per agent (`taskLimit`) | 2                                        | 1–8   | `agent-busy` | L10 (agent)                                      |
| Global                  | 6                                        | 1–32  | `task-limit` | L26 (`runs.globalLimit`)                         |
| Per provider connection | 4 (API key, local), 2 (CLI subscription) | 1–16  | `task-limit` | L04 (`provider_connections.max_concurrent_runs`) |
| Per host                | host's task limit                        | 1–16  | `task-limit` | L24b                                             |

The worktree writer reservation is separate from these slots (L20 §5.15,
R2354). It applies to a coding session whose effective run mode permits
writes. Projects that share files share one writer: a folder without Git
with any project inside it or around it (L20 §5.15, R5885). Include reservations made earlier in the same dispatch pass.
An open approval, pause or transient hold of the writer cannot admit a
second writer. Recheck `worktree-busy` on a new pass and recheck the
reservation when returning from a wait. A waiting native turn releases
its model slot while retaining its checkout. An interrupted turn releases
its checkout after the end snapshot. Retain `interrupted_at` while the run
is requeued or held. Only successful admission to `running` clears that
marker. The immutable state changes retain the interruption history.

Dispatch order across sessions: runs with `unattended = 0` before unattended ones, then `queued_at`.
An unattended run waiting more than 10 min is ordered as attended. The scheduler runs on every run
state change and every 5 s; one pass with 1,000 queued runs takes ≤ 1 ms. It dispatches nothing
while the kill switch is engaged. A pass reads first and opens a write transaction only when some
run can move, so an idle Core does no write every 5 s.

### 5.5 Steer, stop, pause and aborts

- **Steer**: the steer message is persisted at once as a user message. The in-flight agent message
  completes with status `steered`. If the model is streaming text, the stream is cut and a new model
  call starts with the steer message appended. If a tool is executing, it finishes, its result is
  recorded, then the steer message is appended before the next model call. A new agent message
  continues the same run. Runtimes that cannot steer (L05 capability) queue it instead
  (`disposition: 'queued_no_steer'`). A steer supersedes the head's pending approvals and inputs
  except an `outcome_unknown` approval: while any step of the run is `unknown` the steer message is
  persisted at once, the run stays `waiting_approval` and the message is injected when the answer
  returns the run to `running` (rows 16, 16a; §6.2). A steer (or `runs.promote`) from `device:*`
  joins the head only when the head's effective mode is at or below `auto-edit`; otherwise it is
  `queued_no_steer`: queued as its own device-initiated run, capped at `auto-edit` (L09 §5.1), and
  the head's pending approvals are not superseded (row 16b). An accepted steer closes pending
  requests immediately even when no slot is available and row 16 sends the run to `held`. Only
  the next model call waits for the slot. The previous message still ends with the `steered`
  event (§4.4).
- **Stop** (Stop button, Esc): aborts the model call now, sends SIGTERM to the running tool's
  process group (SIGKILL after 3 s; Windows: terminate the Job Object), keeps partial text, sets the
  message `stopped`, the run `cancelled` with `error_code = 'run.user_stopped'` (row 24).
  The escalation test keeps the group leader blocked after reaping its child. Otherwise
  a shell can finish its last wait with status zero while the OS signals the rest of the group.
- **Pause**: lets the current step finish (bounded by the tool's timeout, L08), then parks the run.
  Stop during `pause_requested` escalates to stop.
- **Aborted calls** (any reason: stop, kill switch, graceful quit, OS shutdown, timeout; never a
  steer, which lets a running call finish): the outcome is L08 §4.1's (R52). A started call in the
  remote-effect set (send, spend, publish, delete) becomes `unknown`; a shell or computer call that
  Koda terminated becomes `cancelled` with result `terminated` and its output so far
  (`tool.terminated`); other aborted calls become `cancelled` (shown as stopped rows with reason
  `run.user_stopped` when the user stopped the run). An `unknown` call of a cancelled run still gets
  its `outcome_unknown` approval (L09 §5.8.1); it does not block the queue (the run is final), and
  the answer, when one comes, is recorded and given to the next run of the session as the synthetic
  result; if it expires, the call stays `unknown` and nothing else happens. Until it is answered,
  every later run's history sends the call with the fixed result "outcome unknown: the user has not
  confirmed whether this happened; do not repeat it" (L07 §5.1 "History conversion"), so the call
  is never unpaired and the model is told not to repeat it. `run_again` is not offered for a call
  whose run is terminal (§6.2).

### 5.6 Fork, rewind and clear

- **Fork** (`/fork`, "Branch from here"): the fork point is any message with status `complete` on
  the current branch. A new conversation is created with the source's kind, members, composer
  settings, `origin = 'fork'`, `parent_conversation_id` and `forked_from_message_id`; its first
  session has `opened_reason = 'fork'`, `seed = 'copy'` and no parent session. The inherited range is
  **copied** (core#23): the model-visible history of the source session at the fork point (its own
  events and, for `inherit` sessions, the parents' ranges, current branch only) is re-appended to
  the new session from seq 1 with new `msg_` ids (`copiedFromId` kept), reactions included,
  `reply_to_id` remapped, blob references added (L14), and the compaction row effective at the fork
  point copied (L07 §5.13); the source's `session_taint` is copied (L09 §4.3). For a source session
  with `seed = 'handoff'` the predecessor's events (up to the handoff session's `parent_seq`, current
  branch) are copied first, and the handoff summary is copied as an applied compaction row
  (`trigger = 'inherited'`, `summary_blob` = the handoff summary blob) whose tail starts at the last
  6 predecessor messages, so the fork's model sees what the source's saw (L07 §5.13). Copying runs in
  batches of 1,000 events between other writes (`copy_state = 'copying'`); runs enqueued meanwhile
  are not dispatched until `done`. The transcript shows the copied messages above a `forked-from`
  notice. Forking a `session`-kind conversation asks L20 to create a new worktree from the checkpoint
  tree of the run that produced the fork point (or the current tree when none exists).
  Use a retained start for a user's input and a retained end for the agent's
  reply. Bind the independent worktree to the fork after rechecking the
  source and the new checkout (R2361). For a mirror, require the producing run's retained
  checkpoint on the same host. Do not substitute current files. A new mirror starts behind,
  targeting the same host with no inherited host session identifier (R3273). Title: source
  title + " (fork)" (`title_source = 'derived'`). Deleting or purging the source afterwards changes
  nothing in the fork. M3 copies the whole range in the fork's creating transaction (`copy_state`
  goes straight to `done`); the batched copy arrives with the first fork large enough to need it.
- **Previous sessions**: `sessions.list` returns the same-conversation history parent and the
  previously active session as separate optional ids. Omit an absent relation. Follow the parent
  to avoid duplicating inherited messages. The predecessor preserves access to intermediate
  branches skipped by a later rewind and to sessions closed by a clear. On a switch the client
  rereads the active page, open runs and history before resubscribing at its new cursor. It
  keeps the draft, drops the previous session’s reply target and discards late older pages.
  Closed sessions outside the inherited transcript appear as separate dividers, even if the
  new session is empty. Opening a divider reads that session in pages of 50.
- **Restore confirmation**: `rewind.conflict` includes the path count, a bounded path preview and
  a SHA-256 digest of the checkpoint and complete, sorted conflicts with their current contents.
  The UI confirms a restore with `force: true` and `expectedConflictDigest`. A changed set or new
  content requires fresh confirmation. The digest grants no permission by itself. Older clients
  can still explicitly force a preimage restore without sending the optional digest.
  Git conflicts require a matching digest, including on forced restores (R2448).
  While rewind owns maintenance, reject a new active session, a message
  deletion or a conversation close, archive or deletion with `conversation.busy`.
  Only the rewind itself may replace the active session during that interval.
  Release maintenance on both success and failure (R3961).
  The chat defaults to
  keeping files. Selecting restore explains file tool changes, trash and shell limitations.
  Overwriting requires a second, initially unchecked choice. The dialog states the total and
  the preview size if truncated. A failed action leaves the choice open and clears consent.
- **Rewind** (`sessions.rewind`): `toMessageId` must be a user message of the current branch that
  lies in the active session or in an ancestor of its `inherit` chain (its parent sessions up to
  `parent_seq`, recursively); a target outside that chain (for example before a `/clear`, or only in
  a predecessor) returns `rewind.invalid_point`. The active session closes; a new session of the
  same conversation opens with `seed = 'inherit'`, `parent_session_id` = the session that holds the
  target message (the closed one or that ancestor) and `parent_seq` = the last seq before the
  message in that session (L07 §5.13 defines the effective compaction boundary). Messages from it on get `branch = 'rewound'` and
  show as one folded "Rewound · N messages" row (`messages.rewound` is appended once to each
  session of the chain that holds affected messages). The rewound message's text returns as
  `composerText`. The new session copies `session_taint` (R56, L09 §4.3), as does every `inherit`
  session. With `files: 'restore'`, the working tree is restored per §5.13; with `keep`, files
  stay. The mock and real transports both retain the folded messages with `branch: 'rewound'`
  in `messages.list`. The transcript groups consecutive rewound messages behind a collapsed
  disclosure, including across day boundaries. A fold touching the oldest loaded row uses
  “N+” until the previous page establishes its start. Revealing a message opens its fold.
  Historical requests stay out of the pending card and historical images require a click
  even if the current session is clean (L03 §5.10).
- **Clear** (`/clear`, "Clear conversation"): closes the active session and opens one with
  `seed = 'empty'`. The transcript shows only the active session's messages, preceded by a
  "Previous session · N messages" divider that loads the predecessor on demand. Nothing is deleted.
  "The active session's messages" means the active session plus the ranges it inherits (`inherit`
  and `handoff` parents up to `parent_seq`, recursively); `messages.list` without `sessionId` and
  `messages.around` read that range. A conversation with no session yet gets its first one
  (`opened_reason = 'new'`, `seed = 'empty'`) when a read needs a read point (`asOf`).
- Rewind and clear require no non-terminal run in the session (`conversation.busy`). From that
  check until its commit (or failure) a rewind holds the conversation under maintenance: a
  `sessions.send` or any enqueue into it is refused `conversation.busy`, so no run can write the
  files being restored or make the commit refuse after they were (adv-m3 engine #9). Fork does not:
  its point is a `complete` message, which a running run cannot change, and the copy reads the
  committed log.

### 5.7 Retry

When an expired tool approval is retried, the policy reads the original arguments through the
pipeline's verified replay store (L08 §5.6). A locked or unreadable replay fails before granting
anything. A grant can answer one matching request and cannot override a fresh denial. A parked
approval passes its step identity back to the pipeline. Recovery never turns the display copy
of the arguments into an executable request. Expiry preserves the denied tool step. A Retry
that asks again links its pending approval to that step. If it is granted, the next dispatch
records the single execution under a fresh step id. Continue without keeps only the denial.
The same distinction applies when the approval expired while the Core was offline.

Retry on the session's last agent message starts a run with `trigger = 'retry'` and the same input;
the old message becomes `superseded`, the new one has `version_of` set, and the message shows a
version switcher. On both transports every retry points to the original version. Querying
`messages.versions` with any version returns the same ordered group. Superseded messages stay
out of the normal transcript and cannot be retried again. Retry on an earlier agent message
performs a rewind with `files: 'keep'` to the
user message before it, then runs that message again; the client confirms first. The rewind and
the send commit in one transaction, so a refused send (kill switch, size check, agent) leaves the
conversation as it was; a message whose run is not terminal (a `steered` message of a run still
going) is `message.not_retryable` (adv-m3 engine #18). The `error`
block's Retry and the inbox's Retry (L25, `{ runId }`) are the same command on the failed run's
message. The new run keeps the instruction source, mode cap, chain depth and task of the run it
repeats, so a person's Retry never widens what a task or a delegation allowed. It is attended, is
its own root and carries no automation run (R4136).

One Retry of an answer gives one new version (R5760). The old answer stays the last one until the
retry writes its first message, so a second press can still come: a double click, another window, a
phone, or the inbox. While a run with `retry_of_run_id` of that answer's run has not ended,
`runs.retry` answers with that run and writes nothing. The transaction that would queue the run
checks it, and a session on a host has the same rule. A press that comes after the new version has
begun is `message.not_retryable`. `{ runId }` always means the last agent message of the run: when
a retry took its place, a part that ended with a steer does not stand in for it. A retry that ended
before it wrote anything leaves the old answer, which can be retried again. The buttons are off
while their command is on its way.

**Attached sends (R358).** Text may be empty if at least one upload is present. The Core
checks ownership, total size and transcript choices and transfers receipts in the same transaction
as the message and the queued runs or steer. Repeating a receipt fails with `upload.not_found`
and rolls back the entire send. The log carries no upload id. Read metadata from the live
attachment rows for lists, deep links and version history. A recording produces a replayable
audio block after the text, in attachment order. A chip authorizes transcription only for the
selected destination and first addressed run (the current head for a steer). Terminal commit
clears that authorization. Use L14 policy on every context assembly.

### 5.8 Switching model or provider

- Same runtime kind (`native` → `native`): the conversation's model changes; the next run uses it;
  L07 converts history (drops other providers' reasoning, normalises tool calls). If the new window
  is smaller than current usage, L07's `window_change` compaction runs first with the previous model
  and the switch commits only when it is applied (L07 §4.1, §5.5); its failure returns
  `handoff.failed` and keeps the old model.
- Different runtime (native ↔ CLI, or CLI ↔ CLI): a **handoff** session opens with `seed =
'handoff'`, `parent_seq` = current last seq. A summary in L07's structured format (≤ 8,000 chars,
  ledger purpose `handoff`) is generated by the `title`-role model, resolved with
  `resolveRole('title', { forModelId: <session's current model> })` (L04 §3, §5.8 "Boundary for
  one-shot calls"), so limited to models **reachable** from the session's current model (L04 §5.8, §5.9: a role model the user set
  explicitly, or a fall-through model that is reachable; otherwise the session's own model when its
  runtime qualifies for one-shot, else the degraded rule), and stored in
  `handoff_summary_blob`; the new runtime's first context is that summary plus the last 6 messages.
  The handoff session copies `session_taint` (R56, L09 §4.3); when the source was tainted, the
  summary is wrapped as untrusted content and the last 6 messages keep the envelopes they had (L07
  §5.13 owns the rule; work3#5), because a summary written from tainted text carries it.
  When no role model is callable one-shot (only `cli` credentials, L05 §5.13) or none is reachable,
  the handoff uses L04's degraded rule, the last message truncated to 8,000 chars. At dispatch this
  is the last message with text before the one being sent, which the turn delivers itself (R4061).
  The same rule applies when a supported CLI one-shot fails to respond within the
  deadline (L05 §5.13, R3264). If the selected role changes, including during
  summary storage, return `handoff.failed` and preserve the original session
  and model even when using the last message (R3920). While the kill
  switch is engaged no handoff call is made: `conversations.switchModel` across runtimes returns
  `guardrail.killed` (L09 §5.16). The transcript continues without a
  divider; a `model-switched` notice offers "View handoff summary". L17 reuses the same handoff when
  a task is reassigned to an agent on another runtime. The Core of a host opens no handoff session,
  because a desktop follows its log by the name of the session. The next runtime works in the same
  session and reads its history there (L05 §5.14.3, R5109).
- A model switch on one CLI login also opens a handoff when the old process
  cannot resume and must be replaced. Apply the same check at dispatch after
  a busy run has finished. A resumable thread can keep its session (R3921). Other
  settings that retire such a process follow the same rule (L05 §6, R4061).
- A switch while a run is non-terminal applies to the next run. Effort applies to the next run.
  Permission mode (R5845): a lower mode applies at the next step boundary. A higher one applies to
  the next call of a run that the person at this computer started and waits for, because the card in
  front of them is why they changed it; on a CLI its requests are answered with the new mode, and the
  next turn starts the process with it. Full access reaches a running CLI only when its acknowledgement
  covers the session (L05 §5.15). An unattended run, a run from a device, a run on a remote-core host
  and one that was started as a plan keep their mode: for them it applies at the next run.
- Fallback (L04, R2311) preserves `model.fallback` and its notice. A fallback within one runtime
  keeps the session. A permitted crossing to another runtime opens a handoff and continues the run
  there. Check consent before the handoff and again when committing the selected target.
  Queued runs keep their original triggering message. A directive or attachment on that message
  remains eligible only along the same conversation's handoff chain, within each predecessor's
  `parent_seq` cutoff, while the message is complete and on the current branch (R3084).
- Before automatic fallback, check what the CLI did in the failed step (R3501). Leave any
  unresolved outcome with its approval. If a non-read tool started in that step and could have
  taken effect, or the CLI reported a file change, keep the partial answer and fail the run with
  `run.interrupted`. Keep the original error on the step. Avoid a fallback, a summary call or a
  timed replay. A denied action, a read and effects from earlier steps leave the normal L04 §5.9
  path open.
- A CLI may ask more than one question during a turn. Answering one keeps the run waiting until
  its last blocking request closes. A released permission never becomes a Koda retry (R3081).

### 5.9 Writes and projection

Every command writes its events and the projection rows in **one** writer transaction (L02). The
projector is a pure function `(state, event) → state'` with no clock and no ID generation; IDs and
times come from the event. `projections(name, version, rebuilt_at)` holds `messages@1`. On boot, a
version mismatch schedules a rebuild: per session, in batches of 1,000 events, yielding between
batches; a conversation opened before its rebuild is rebuilt first. Rebuild = delete the session's
projection rows, replay its events through upcasters and the projector.

**Versioning.** A payload change that adds an optional field keeps `v`. Any rename, removal or
meaning change bumps `v` and adds an upcaster `(type, v) → (type, v+1)` in
`src/contracts/events/upcasters.ts`. Rows are never rewritten except by the two mutations of §5.1
step 3 and §5.16; upcasting happens on read. A removed type keeps an upcaster to its replacement or
to `legacy.ignored`.

**Retention.** Events live as long as their conversation. Deleted conversations are tombstoned and
purged after 30 days (events, messages, runs, steps, reactions, checkpoints; blob references are
released to L14's GC). Forks hold their own copy (§5.6), so a purge never affects another
conversation.

### 5.10 Conversation side effects

| Field                           | Rule                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preview`                       | on `message.completed` of a user or agent message on the current branch: `text` stripped of Markdown, mentions shown as names, first 140 chars; with no text, the first titled block's title, never the message key of an approval card (R5599) (decision, form, artifact, plan), else attachment names joined by ", ". System notices do not change it. |
| `last_message_at` / `updatedAt` | that message's `created_at`                                                                                                                                                                                                                                                                                                                              |
| `unread_count`                  | count of complete agent messages with `ord > last_read_ord` on the current branch. Clients call `markRead` when the latest message is visible in a focused window (any client). `markUnread` sets `last_read_ord` to just before the latest agent message (count ≥ 1).                                                                                   |
| `pinned`                        | `conversations.update({ pinned })` from the header or the sidebar                                                                                                                                                                                                                                                                                        |
| `muted`                         | suppresses notifications only (L25)                                                                                                                                                                                                                                                                                                                      |
| `hidden`                        | set at creation by internal callers; hidden conversations are reachable by deep link (§5.18) and from their owner's screen (L18 run history, L20)                                                                                                                                                                                                        |
| `status`                        | §4.3; sending to an archived or finished conversation reopens it                                                                                                                                                                                                                                                                                         |

Titles: `dm` = agent name (set at creation; following a later agent rename is not in M1). `channel` = given by the user. `session`, worker and automation
conversations start as "New session" and get an auto title (≤ 60 chars, ledger purpose `title`)
after the first agent reply, unless the user renamed it. The title call uses the `title` role
through `resolveRole('title', { forModelId: <session's current model> })`, limited to models
reachable from the session's model (L04 §5.8 "Boundary for one-shot calls", as for the handoff, §5.8). With no
callable or reachable title model (L05 §5.13), the title is the first 60 characters of the first
user message (L04 degraded rule). While the kill switch is engaged no title call is made; the
title is generated after release, at the next agent reply. Select the first
current, completed user message, ordered by conversation ordinal. Allow a
single pending call per conversation. Write only while the title is still
derived. Count Unicode code points, prefer the last complete word within
60 characters and retain a prefix of a single long word (R2359).

**Delivered messages** (work4#2; the rule is L09 §4.3's). A message written into a conversation
from another run — an automation's or routine's result in its destination conversation or the
agent's DM (L18 §5.8), a host-synced result (L24b), a worker's post (L19) — carries the delivering
run's taint state (`message.created.data.deliveredBy`, set by L18 from
`automation_runs.tainted`). In the same transaction as the append, the receiving session's
`session_taint` is raised to at least that state, with the source `{ kind: 'delivered', ref:
run_… }`, and when it was `tainted` the message's text is wrapped as untrusted content in every
later request (L07). A clean delivery changes nothing.

`EngineRuns.deliveries.post(tx, …)` is the only way to write one (R4160). It takes a finished
message of the run, read in the caller's transaction, or blocks the caller made, and writes only
their `text` and `artifact` blocks. Every other block stays in the run's own conversation: a
decision, a form or a live card belongs to that run and cannot be answered elsewhere. Content with
neither block is refused with `message.not_found`. The delivery starts no run, and its message is an
agent message without a `runId`. In a later request it is a labelled input (`[<agent>]: …`), not a
reply of that session's own agent. An agent that is not a member joins after the message (L19 §5.5,
via `destination`). When membership refuses it (`channel.too_many_members`, `agent.archived`), the
port throws and the caller's transaction rolls back, message included; the caller then records the
failure in a new one. A finished or archived conversation keeps its status, because only a person
reopens one (§4.3). A deleted or imported conversation refuses the delivery, and so does one under
maintenance (`conversation.busy`, which the caller retries). The port keeps no key: the caller sets
its own delivered mark in the same transaction and calls only while that mark is missing.

### 5.11 Messages and the 30 block types

A block produced by a durable side effect joins the owner's write transaction (R293).
Close any open text before assigning the first index. Advance the live cursor and cancel
its timer only after commit. A rollback leaves streaming text available for the next
delta. Late blocks such as speech may extend a completed message. An update targets an
existing block of the same type. A deleted message cannot acquire new content.

One run produces one agent message per agent per segment (a steer starts a new segment). User
messages hold one `text` block plus attachments. The table lists every `MessageBlock` type in
`domain/chat.ts` (28; the plan's "22" predates `link`, `links`, `cards`, `list`, `stats`, `chart`).
`mcp-app` (L15) and `computer` (L23 §9, contract 0.10) came later:

| Block                                      | Produced by                                                                            | Streams           | Notes                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------- |
| `text`                                     | model text                                                                             | yes               | Markdown; mentions resolved at render                                        |
| `code`                                     | `render` tool (L08)                                                                    | no                | fenced code inside text stays in `text`                                      |
| `diff`                                     | file edit tools (L08), git (L20)                                                       | no                | hunks from the actual write                                                  |
| `images`                                   | `render`, image tools, uploads (L14)                                                   | no                | `src` is a blob URL served by the Core (L03 proxy rule)                      |
| `audio`                                    | voice message, TTS (L14)                                                               | no                | hidden where the model lacks `audio` (L04)                                   |
| `link`, `links`                            | `render`, link unfurl by the Core (L03 SSRF guard)                                     | no                |                                                                              |
| `cards`, `list`, `stats`, `table`, `chart` | `render` tool (L08)                                                                    | no                |                                                                              |
| `file`                                     | `create_artifact`, uploads (L14)                                                       | no                |                                                                              |
| `decision`                                 | `approval.requested` (L09, including unknown outcomes, §6.2), `request_decision` (L08) | no                | answered per §5.11.1                                                         |
| `form`                                     | `ask_user` (L08), MCP elicitation (L15), Secure Form (L03)                             | no                | answered per §5.11.1                                                         |
| `task`                                     | task tools (L17)                                                                       | no                |                                                                              |
| `pull-request`, `ci`, `issue`              | forge tools (L20)                                                                      | no                |                                                                              |
| `artifact`                                 | `create_artifact` (L14)                                                                | no                |                                                                              |
| `sources`                                  | knowledge and web citations (L13, L08), appended by the Core at run end                | no                |                                                                              |
| `memory`                                   | `remember` (L11)                                                                       | no                | Undo = `memory.forget`                                                       |
| `error`                                    | run failure or a failed step the run cannot recover from (L06)                         | no                | carries `KodaError` code + key; ends the answer of a failed run (below, §9)  |
| `work`                                     | the run's model reasoning and tool steps between text segments                         | yes (row, status) | one block per contiguous group, changed by `message.work_updated` (L08 §9.1) |
| `worker`                                   | worker lifecycle (L19)                                                                 | no                | `conversationId` = the worker conversation                                   |
| `plan`                                     | `update_plan` (L08)                                                                    | no                | updated in place via `message.block_updated`                                 |

**The reason of a failed run (R5730).** Each way into `failed` (rows 26 and 36a: a model error, the
context window, a limit, a refused key, `db.write_failed`, a CLI runtime, a worker, a run that a start
of Koda could not continue) appends one `error` block to the last answer of the run, behind a partial
text, in the transaction that ends the run. A run without an answer after its last message or steer
gets a new one that holds only the block. `title` and `detail` are `''`: only blocks from before have
them, and the client translates `message { key, params }`. A failure of a vendor (`provider.*`) gives
the name of the connection as `provider`. A run that is stopped, held or interrupted gets no block.
The block is no text of the agent: the prompt of the next run, compaction, search, previews, titles,
bridges and the Markdown export leave it out. An imported history keeps it without a Retry. The Core
of the host writes the block of a mirrored run; a run that no host accepted has none (L22).

Work block: grouping, `ToolCall` fields and status mapping are defined by L08 §9.1. A step in
`unknown` shows as `failed` with the text `tool.state.unknown` until resolved; a step resolved `skip`
(`tool_calls.status = 'skipped'`) shows as `failed` with `error: run.step_skipped`.

#### 5.11.1 Answerable blocks

Each answerable block carries one id, and exactly one command answers it (core#32). The first
answer wins across clients; later answers get that command's single "already answered" code.

| Block                                         | Id carried | Answered by                                            | Already-answered code         |
| --------------------------------------------- | ---------- | ------------------------------------------------------ | ----------------------------- |
| `decision` from an approval                   | `apr_`     | `approvals.answer` (L09)                               | `approval.already_resolved`   |
| `decision` from `request_decision`            | `dec_`     | `toolInputs.answer` (L08)                              | `tool.input_already_answered` |
| `decision` "Did this happen?"                 | `apr_`     | `approvals.answer` (L09, kind `outcome_unknown`, §6.2) | `approval.already_resolved`   |
| `form` from `ask_user`                        | `frm_`     | `toolInputs.answer` (L08)                              | `tool.input_already_answered` |
| `form` or URL `decision` from MCP elicitation | `eli_`     | the L15 elicitation command                            | as L15 defines                |
| `form` Secure Form                            | `sfm_`     | `secrets.submitRequested` (L03, local-only)            | as L03 defines                |

A question that ended without an answer has a `closedReason` of `expired` or `cancelled` in its block:
an MCP question, `ask_user`, `request_decision` and a Secure Form alike, whether its time ended, the
person cancelled it, a new message took its place, the run was stopped or the Core started again after
a crash (R2101, R5676). No client may treat this as a submission. Discard pending URL choices,
retain the question title and remove the request from the pinned row.
MCP form values go directly through the sensitive command without a local undo buffer.

**Undo (client-side, R-c).** Because the first answer is final, the renderer holds the answer of a
`decision`, an approval or an ordinary `form` for the undo window and sends it when the window closes, or at
once when the person navigates away, sends another message or the window unloads. The window is
5 seconds, **clamped to the time the request has left**. For any request with a deadline it is
`min(5 s, expiresAt − now − 2 s)`, and when under 1 s would remain (the request expires within about
3 s, or already has) the answer is sent at once, with no Undo. So the window never outlives the
request, and an answer given while the request is open reaches the Core while it is still open.
Undo (and Edit on a just-sent form) inside the window cancels the send and restores the card. An
answer is never dropped _silently_: if the Core resolves the request meanwhile anyway (another window
answered, the run was stopped, the kill switch fired), the held answer is not sent (the Core would
refuse it), the real state is shown and the person is told with a notice ("this request was closed
before your answer went out"). A missing item on a page of `approvals.list` does not prove the
request closed. The page can predate a live block or cover another session. The current choice
and its Undo remain available until the block resolves or `approvals.get` confirms closure.
If a held answer is sent and the Core refuses it (the approval
expired between send and receipt), the command's own error shows, and so does the same notice (a send
that is refused or throws never vanishes silently; an answer given again while the first is on its
way owns the entry, the first result is ignored). The window clamp applies to every answerable block
that has an expiry: `apr_` approvals and `ask_user` / `request_decision` inputs (`frm_` / `dec_`,
L08 §2.5; attended 24 h, unattended 30 min). The Core includes the stored deadline on each
block so that even a keyboard answer or a click before the list arrives observes this limit.
Older blocks may omit it. An approval detail arriving after the click may shorten the window
and trigger an immediate send. It never restarts the timer. The inbox offers Undo only while
that approval answer is held and restores an unread request on refusal or cancellation of
the current choice.

On closing the last window, delivering an approval can immediately resume its run.
The Core stays alive while that work runs (L01 §5.5). The undo limit applies to delivery
of the answer. The approved operation can take longer. The desktop test holds
the provider response, checks timely delivery and the running state with the window closed,
then checks completion and the approved write before asking the app to quit (R242).

On Electron, main waits for the renderer to finish sending before closing, reloading
or draining the Core (L01 §5.5). This includes commands already in flight and choices
made while waiting. A failed send leaves the notice visible in the original window.
A browser `beforeunload` or `pagehide` is best effort. The handler starts the sends
synchronously. Known answers skip the entity queue (`runCommand` option `immediate`).
An inbox item whose options are still unknown may need to read them first.
Held answers live in memory only. A renderer crash or a Core restart inside the window loses the click and the request is still
pending when the app returns; sent answers are forgotten once the request shows as resolved. A
Secure Form (`sfm_`), a form with a secret field and the kill switch are never held: a secret is not
kept in renderer state, and stopping is a safety control.

### 5.12 Idempotency of side effects

1. L08's pipeline creates the `tool_calls` row and the `steps` row (`status = 'pending'`) at
   `tool.requested`.
2. Before the tool executes, L08 commits the transition to `running` and `tool.started` in one
   transaction. When the call is in L08 §4.1's remote-effect or process set that transaction uses
   L02's `db.writeDurable` (`synchronous = FULL` for that transaction, L02 §5.3); other calls use the
   normal writer. Process crashes are covered by the normal writer; power loss and OS crashes are
   covered only for calls written with `db.writeDurable` (core#8).
3. The idempotency key is the `step_id` (a ULID, unique by construction); L08 passes it to the
   executor, which forwards it to APIs that accept one (HTTP `Idempotency-Key`). "Run it again"
   after an unknown outcome reuses the same `step_id` and key.
4. Idempotency keys are not forwarded to tools an external runtime executes itself
   (`tool_calls.executor = 'runtime'`, L05 §5.6); Koda cannot re-execute them (§6.2).

### 5.13 Checkpoints for rewind

At M6, select the checkpoint mechanism by the conversation's worktree
binding (R2361, ADR 0141). File tools use preimages outside registered
worktrees, including in directories that happen to contain a Git repository.
A project without Git (L20 §5.3.1) has a worktree and no Git. Its runs use preimages too, and a rewind
restores them under the writer reservation of the folder. A run that began without Git keeps
preimages to its end, also when the folder becomes a repository meanwhile (R5884).

1. **When.** At dispatch of every run whose execution target is a git worktree and whose effective
   mode is not `plan`, the engine calls L20's `createCheckpoint(worktreeId, { sessionId, label:
'run-start' })` (L20 §3.2 ports: untracked non-ignored files included through a temporary index;
   HEAD, branches, the user's index and stash untouched). When the run reaches a terminal or
   `interrupted` state, it calls `createCheckpoint` with `label: 'run-end'` and records the returned
   `treeSha` as `end_tree_sha` (core#30). Persist its `end_ref` too.
   Re-entry after waiting or interruption retains the original start.
   Record both sets of excluded paths, deduplicated by path. Reserve
   the checkout until the driver settles and the end write completes.
   If the final snapshot fails, mark the checkpoint skipped.
2. **Budget.** If L20 cannot produce the checkpoint within its deadline (2 s by default, L20 §5.6,
   L27) it throws `code.checkpoint_timeout`: the run proceeds, the row is stored with
   `status = 'skipped'`, and a later `restore` to that run returns `rewind.no_checkpoint`. Untracked
   entries L20 leaves out (its `skipped` list: files over 10 MiB, nested repositories, names the
   platform cannot address and files Git cannot read, R4054, R4058) are stored in `skipped_paths`. A
   restore returns those of its range as `skippedPaths`, and the renderer names them after the rewind
   (R4068). A retry may reuse a user input. If the first checkpoint for
   that input has expired or was pruned, return `rewind.no_checkpoint`
   before touching files. Never substitute a later retry's start (R2361).
3. **Outside git**, the run's start checkpoint has `kind = 'preimage'` and every Koda file tool
   records a preimage of each path before its first write in the run (`file_preimages`), and after
   each write to that path updates the row's `after_sha256`; changes made by shell commands outside
   git cannot be rewound, and the rewind dialog says so. An agent CLI writes with its own tools, so
   nothing of it can be rewound there. The review in which a person trusts a folder without Git says
   both before the first write (R5884).
4. **Restore.** Let C be the start checkpoint of the run the target message triggered and E the
   `end_tree_sha` of the latest run of the session that has one. Affected paths =
   `changedPaths(C.tree_sha, E)` (L20). Conflict = any affected path whose current content differs from E
   (`rewind.conflict` listing them, unless `force`). Restore calls `restoreCheckpoint(C.ref, {
paths, endTreeSha, force, expectedConflictDigest })`, which sets each affected path to its content in C, deleting it when absent
   from C. Paths unknown to both C and E are never touched, so files
   the user created since are kept; ignored files are never touched.
   Git restore binds confirmation to the worktree, both tree ids, ref, selected
   paths and current file content and mode. Compare the current content using
   the same text conversion as the captured Git blob. Keep the raw working
   bytes in the confirmation digest. A path omitted at the start does not
   become run-created just because ignore rules changed. Recheck the
   current exclusions against the user index and report only paths actually
   restored. A change to eligibility during review invalidates that review
   (R3962, R3963). A range may hold links, directories in place of files and
   submodule moves. They never fail the rewind. `force` does not remove
   files outside the range: such a path is listed as a conflict and then
   left as it is (L20 §5.6, R4055). It rechecks the digest under the
   writer reservation and uses a private index loaded from E (R2440).
   The selected worktree also owns file-tool writes across restart. Another writer
   can start only after the final snapshot settles. Plan runs use no writer slot
   or Git checkpoint. A run's Git destinations follow its own checkout and the grant
   ends with the run (R3257).
   Both records must remain available in the same worktree. C's ref must
   still resolve to its recorded start tree. E may come from a later run
   in the rewind range (R2448).
   **Preimage case** (`kind = 'preimage'`): let K be the start checkpoints of the target run and of
   every later run of the session that has one. Affected paths = the union of `file_preimages.path`
   over K. Each path is set to the preimage of the **earliest** checkpoint in K that has a row for it
   (its blob and `mode`; deleted when `blob_id` is null). Conflict = a path whose current sha256 (or
   absence) differs from the `after_sha256` of the **latest** checkpoint in K that has a row for it
   (absent when that value is null) → `rewind.conflict` listing them, unless `force`. Paths in no
   row are never touched. The same path checks as file tools apply (L09 §5.9).
   A run on an SSH host has preimages too. They are kept here and written back through the workspace
   of that host, which has to be connected (R4692).
   M3 (S2): K is ordered by the `ord` of each run's input message (times can tie); busy
   (`conversation.busy`) is checked before any file is touched; each path is written through a
   `LocalWorkspace` whose only root is the path's directory (handle re-checks, the machine
   denylist, nothing inside `.git`); a path to delete is moved to `<data dir>/trash`, not
   unlinked; a preimage blob whose bytes do not hash to its id fails `storage.blob_corrupt` and a
   missing one `storage.blob_missing`, and nothing more is written. A target run whose
   checkpoint row is `skipped` returns `rewind.no_checkpoint` (step 2) in the preimage case too.
   The preimage review covers the target message id and, in full path order, each path, its
   first and last checkpoint ids, preimage blob and mode, expected final hash and observed hash
   (or absence). The conflict preview reports `count` and `shown` and fits up to 20 complete paths
   in the 4,096-character parameter. A digest mismatch refuses the entire plan before the first
   write, including when the user has since resolved every conflict. A directory in place of a
   file is never a valid overwrite target. The workspace rechecks each file at the write or
   trash step. A race detected then stops further writes, without rolling back earlier ones.
   This is not a filesystem transaction or a lock against unrelated processes.
5. **Pruning.** Checkpoints are pruned after 14 days or beyond 200 per session, oldest first, in step
   with L20's ref pruning.

### 5.14 Agent mood

The mood table, activity line and `agents.live` stream are owned by L10 §5.6. L06 supplies the
facts L10 reads, and guarantees they change only through `run.state_changed`, `step.*` and
`tool.*` events:

| Fact (per run)                                                   | Source                                          | L10 mood it drives  |
| ---------------------------------------------------------------- | ----------------------------------------------- | ------------------- |
| state ∈ `waiting_approval`, `waiting_input`, or a step `unknown` | runs, steps                                     | `waiting`           |
| open model step with visible text streaming                      | engine memory (first `delta` of a `text` block) | `speaking`          |
| open tool step                                                   | `steps.kind = 'tool'`, `status = 'running'`     | `working`           |
| `running` with an open model step and no visible text            | engine memory                                   | `thinking`          |
| terminal `failed` / `completed` with `ended_at`                  | runs                                            | `error` / `success` |
| all non-terminal runs `held` or `paused`                         | runs                                            | `sleeping`          |

`workingCount` = runs in `running`, `waiting_approval` or `waiting_input` (same as L10). The chat's
per-message mood (`lib/message-mood.ts`) is unchanged and reads the projected message plus the
`ChatPhase` derived in §9. `ActivitySimulator` is removed from the desktop build; it lives on only
inside the mock Core, which emits the same `sessions.events` and `agents.live` items.

### 5.15 Stream coalescing

For the deterministic four-stream test (R359), freeze virtual time through dispatch until
all four requests reach the scripted provider. Start the delivery clock before the first token
is due. Measure every token against its scheduled delivery time at 50 tokens/s per stream,
including delays from backpressure. Check the exact text and frame count for each stream.
Measure wall time to first reply and process CPU separately.

| Stage                                     | Rule                                                                                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime → engine                          | deltas appended to the in-memory block                                                                                                 |
| Engine → stream                           | adjacent deltas of the same block are merged into one `delta` within L01's 16 ms coalescing window (max 500 items per frame, L01 §5.7) |
| Work block status, `tool.output` previews | ≤ 4 updates/s per step                                                                                                                 |
| Renderer                                  | one store update per animation frame per conversation; text appended to the open block without re-rendering closed blocks              |
| `agents.live`                             | L10: 250 ms per agent                                                                                                                  |

### 5.16 Message features

| Feature                      | Rule                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reactions                    | one per `(message, emoji, actor)`; ≤ 20 distinct emoji per message; `Reaction.count` = actors, `mine` = actor `user`. Agents react only through the `react` tool (L08). |
| Reply-to                     | `replyToId` may point to any message of the conversation (any session); L07 adds a one-line quote to the model input; a deleted original renders "Message deleted".     |
| Pin                          | conversation-level only (header and sidebar). There is no per-message pin in the UI and none is added.                                                                  |
| Mark read / unread           | §5.10                                                                                                                                                                   |
| In-conversation search       | `messages.search` over the FTS index (L25), all sessions and branches, newest first, 20 per page; "jump" uses `messages.around`.                                        |
| Delete                       | §5.16.1                                                                                                                                                                 |
| Copy link                    | `koda://chat/<cnv>?message=<msg>` (§5.18).                                                                                                                              |
| Export (`/export`)           | Markdown of the current branch; the dialog warns that transcripts can contain pasted secrets (L03).                                                                     |
| Bring in (`@` outside agent) | `member.joined` + `agent-joined` notice before the run; routing L19.                                                                                                    |
| Read aloud                   | message `⋯` action: L14's `voice.speak` adds an `audio` block; without a `speech` model a voice of the system reads, and the log keeps nothing.                         |

Until L25 indexes `message` documents, a case-insensitive scan of the text blocks serves
`messages.search` with the same order and paging.

#### 5.16.1 Message deletion

`messages.delete` applies to user and agent messages not `streaming`; deleting a user message whose
run is `queued` cancels it. In one transaction (core#35): the payloads of every event carrying that
`message_id` (`message.created`, `block_*`, `message.blocks_discarded`, `message.block_updated`, `message.work_updated`)
are rewritten to `{ messageId, tombstone: true }`. Structural fields stay for a rebuild
(`ord`, `author`, `runId`, `replyToId`, `copiedFromId` and a block's `index`). A discard marker
retains only the message id and tombstone flag because it has no block of its own.
The message's blob references (attachments through L14, large payloads) are released; the FTS row is removed (L25); `message.deleted` is appended. This is the
second permitted log mutation (§5.1). Deleted messages are excluded from future context (L07). Frozen
turn contexts (L07 §5.1.1) that quoted the message are not rewritten. The confirm dialog states that
backups and exports made earlier keep the content until they rotate (L02).

### 5.17 Mirror sessions (remote-core mode, M10 phase 2)

L24b owns the mirror model, the `hostlink.*` protocol and every state machine of a host run (R50,
R71): mirror sync state L24b §4.5, host run dispatch §4.6, outbox and tombstones §5.25, proxied
approvals §4.7 and §5.18, mirror filling §5.16, ledger §5.17, home services §5.19, commands on a
mirror §5.24, kill switch and offline limit §5.26, namespace checks §5.27, reconnect §5.28,
delegation from host runs §5.32, autonomous hosts §5.33. This section states only what L06's tables
and commands do with them.

1. **Rows.** A mirror session is a local `sessions` row with `host_id`, `mirror_of` and
   `sync_state` (§2.2), in a local conversation with the same `host_id`; L24b §4.5 creates it. A
   mirrored run's local `runs` row is created by L06 with a desktop-generated id and afterwards
   changes state only from mirrored `run.state_changed` events: §4.1 does not apply to it and the
   local scheduler never dispatches it. Mirrored runs keep no local `steps` or `tool_calls` rows;
   their work rows are projected from mirrored events with the same projector as local ones.
2. **Sending.** `sessions.send` on a mirror creates the local `runs` row and calls
   `HostRuns.send(tx, …)` in the same writer transaction; the message is shown from
   `HostRuns.pendingInputs` (`MessageView.pending`: `sending`, `waiting` or `failed`) until it is
   mirrored (L24b §5.25). No
   `session_events` row is written locally, since a mirror's `seq` is the host's.
3. **Commands.** L06 asks `HostRuns.isSupported(command)` and returns
   `host.unsupported_operation` for the others; supported ones go through `HostRuns` (L24b §5.24).
4. **Workers of host runs** (R61). A worker the host run starts on the host is a further mirror
   session in a worker conversation (L19 §5.4) with the same `host_id`, its run row created by the
   desktop when it answers `home.workers.start`; `root_run_id` and `parent_run_id` name the mirrored
   caller, so §5.4's slot lending and stop over a run tree apply to the tree. A worker started on
   the desktop (`on: 'desktop'`) is an ordinary local run whose `parent_run_id` is the mirrored
   caller.
5. **Runs of autonomous hosts** (R62). Runs a host started on its own for an installed automation
   arrive through L24b §5.33 as mirror sessions in the automation's hidden conversation, with
   `runs.initiating_principal = 'system'` and `host_id`; they are read-only history on the desktop
   until the host links, and then follow items 1–3.
6. **Approvals, ledger, kill switch** are L09 §5.20, L21 and L24b's; L06 holds nothing extra.

### 5.18 Deep links

L06 owns these routes (R21); the renderer resolves them through the queries named.

| Link                              | Opens                                                                                                 | Query                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------- |
| `koda://chat/<cnv>`               | the conversation's active session                                                                     | `messages.list`               |
| `koda://chat/<cnv>?session=<ses>` | that session read-only (an earlier session, an automation run's hidden conversation, a worker's view) | `messages.list { sessionId }` |
| `koda://chat/<cnv>?message=<msg>` | the conversation scrolled to that message, highlighted                                                | `messages.around`             |

The desktop link and the in-app search use the same message selector (R213). If the hit is
on the loaded page, the renderer opens any rewound group containing it and highlights it in
place. A hit outside that page opens the centred excerpt returned by `messages.around`. A
session link pages only that session. Both history views are read-only, keep image origin
unknown and offer a return to the live conversation. Reading them leaves the active session,
its event cursor and the draft intact. A session link to a pending decision or form cannot
answer it.

An unknown or purged id opens the conversation (or Home) with a "not found" notice.

### 5.19 Search documents

L06 implements L25's `SearchSource.document(kind, entityId)` for its two kinds, reading only its own
tables: `conversation` → `{ title, body: '' , keywords: agent names and tag, parentId: null,
hidden: conversations.hidden, updatedAt: last_message_at }`; `message` → `{ title: the
conversation title, body: the message's text blocks joined (user and agent text, decision and form
titles; tool output excluded), keywords: author name, parentId: conversation id, hidden: the
conversation's `hidden`or the message is`deleted`, updatedAt }`, and `null` for a purged or
deleted message. Messages of mirror sessions are documents like any other (L25 §2.1).

M3 (S2): the feed has no `messages` collection (L01 §5.8), so the `message` source declares no
topic of its own; every `conversations` row re-reads, as its dependents, the messages of that
conversation whose `last_seq` moved since the source last answered (a per-session mark held in
memory). Completing a message appends a `conversations` row (its preview changed). Keywords stay
empty at M3 (the author's name would make every agent rename re-read all its messages).

M1: the `conversation` source also declares the change-feed topic it writes (`conversations`) and
lists its live ids (`entityIds()`) so search can rebuild (L25 §2.1); keywords are the tag and the
names of all members (R4203), and `updatedAt` falls back to `updated_at` before the first message. Because
the keywords read those names, the source names as `dependents('agents', agentId)` the live
conversations that agent leads or is a member of, so an `agents` feed row (a rename) re-reads them too.

## 6. Failure and recovery

### 6.1 Boot recovery (L01 boot step 8, in order, before the scheduler starts)

1. **Reap processes.** For each `processes` row with an old `boot_id` and `ended_at IS NULL`: if the
   pid is alive and its OS start time equals `proc_start_time`, send SIGTERM to the process group,
   wait 5 s, SIGKILL; Windows children are in Job Objects with `KILL_ON_JOB_CLOSE`, so they are gone
   with the old Core and only rows are closed. Rows get `ended_at`, `exit_code = null`. The
   signals are sent at once but the 5 s wait does not hold boot: the next steps run meanwhile.
2. **Interrupt runs.** `running` runs with an old `boot_id` → `interrupted`, `recovery_count += 1`
   (row 33).
3. **External-runtime waits.** `waiting_approval` / `waiting_input` runs whose runtime is not
   `native` → `interrupted`; their open approval or input is closed `cancelled` with reason
   `core_restart`, and an inbox item says the run stopped at a question (row 34, core#6).
   Before rehydration and automatic resume, apply row 13b for a CLI whose one-turn retry was lost
   (L09 §5.8.2). This includes a queued turn that had yet to start and a turn already interrupted
   by recovery. A cancelled run stays cancelled. Continue without and egress retries have no marker.
4. **Classify open calls.** For each `tool_calls` row in `running` (L08; the only status read),
   except the `delegate` call of a `held(home)` run, which stays as it is (§4.2):
   calls in L08 §4.1's remote-effect or process set (the Core died, so a shell or computer call's
   outcome is unknown too, R52) → `unknown` (`tool.unknown`, an `outcome_unknown` approval with its
   decision block and inbox item, §6.2); otherwise → `failed` with error `run.interrupted` and a synthetic result telling the
   model the call did not complete and to re-check state before retrying. Rows in `pending` (never
   decided) → `cancelled`. A native `waiting_*` run with any call classified here → `interrupted`
   (row 35).
5. **Model steps** in `running` → `failed` (`run.interrupted`); partial text stays (message
   `stopped`): the open block's last `message.block_snapshot` becomes its `block_closed`, the
   snapshots are deleted and `message.completed { status: 'stopped' }` is appended (§5.1). A message
   of a mirror stays `streaming`: its host goes on with it and says how it ends (L24b §5.16, R5038).
6. **Native waits are rehydrated.** Before the first scheduler pass, expire overdue native
   approvals with the call resolver, projection and run transitions attached. External waits have
   already been cancelled by step 3. A native run still `waiting_approval` or `waiting_input` keeps
   its state. Its calls in `awaiting_approval` stay; when the approval is answered after the restart
   the engine rebuilds the run from the log and `tool_calls`: an allowed call re-enters L08 §5.3 step
   5 (commit `running`, then execute once), a denied or expired one returns its denial, and the run
   continues per §4.1. A pending agent input does not survive a crash. Step 4 fails its
   `ask_user`, `request_decision` or `request_secret` call with `run.interrupted`. Row 35
   (row 33 for a run still `running`) interrupts the run and cancels the input in the same
   transaction. A paused run keeps its pause and loses only the pending input. Recovery also
   closes a request if a second crash followed the call failure and preceded row 35. On resume
   (step 7 or the user), the model sees the failed call and can ask again (adv-m3 engine #4).
   Recovery never reopens the cancelled input. A new `ask_user` call gets a fresh request ID.
   Answering the old ID still fails with `tool.input_not_pending` while the new form is open.
   Only the new answer reaches the model, paired with the new tool call (R495).
   The same rebuild happens when an `interrupted` native run is resumed. Answered calls proceed
   and calls still `awaiting_approval` put the run back in `waiting_approval`.
7. **Resume policy** (setting `runs.autoResume`, `off` \| `safe`, default `safe`): with `safe`, an
   interrupted run is re-queued (head) automatically only when it has no `unknown` step,
   `interrupted_at` is < 6 h ago, it has been recovered after a crash at most once
   (`recovery_count ≤ 1`, i.e. it was 0 before this boot), and the previous Core start was stable
   (`previousBootStable`: it reached 60 s after `ready` or shut down cleanly, L01 §5.2). Runs interrupted by a graceful quit (row 32) count as
   `recovery_count = 0`. All other interrupted runs wait for the user, with an inbox item (L25)
   (core#27). While the kill switch is engaged nothing is re-queued automatically (the §4.1
   invariant, core5#3); the runs wait for the user after release. The policy looks only at the
   runs the previous Core left: those this boot interrupted (rows 33 and 35) and those its
   graceful quit interrupted (row 32: `boot_id` of the previous boot, `recovery_count = 0`, and
   the previous shutdown clean). A CLI run interrupted at a question (row 34; its request is
   gone), a worker that a person stopped (row 39) and a run left interrupted for the user at an
   earlier boot keep waiting for the user.
   `run.interrupted.autoResume` carries this verdict (R126): rows 33 and 35 compute it when they
   interrupt the run (a running call in the remote-effect set counts as the `unknown` step it is
   about to become); row 34 says `false`; a graceful quit (row 32) forecasts it from
   `runs.autoResume`, the kill switch, `recovery_count = 0` and the run's calls. When this step
   does not re-queue a run announced with `true`, it records `run.interrupted` again with
   `autoResume: false` (no state change), so the inbox item of L25 §5.2 appears then. A graceful
   quit's run whose last `run.interrupted` still says `autoResume: true` stays a candidate at a
   later boot (an earlier `boot_id`, `recovery_count = 0`) when the boot after the quit died before
   this step ran: it is neither stranded nor left without its inbox item (adv-m3 engine #15).
8. Re-evaluate `held` runs; then start the scheduler. The re-evaluation is the scheduler's first
   pass, which runs once every module is composed (it dispatches what step 7 re-queued).

L01's drain on graceful quit calls `interrupt(reason: 'shutdown')` on every running run and expects
the abort and the row-32 transition within its deadline minus 3 s (L01 §5.5). The scheduler stops
at the start of the drain, so no queued or held run is started only to be interrupted (adv-m3
engine #19). A `run_again` execution (§6.2) runs under its run: a stop, the kill switch and the
quit cut it, and the drain waits for it like any call in flight (adv-m3 engine #10). The same
holds for a call step 6 resumes (a parked call after a restart, or one answered while its run was
not driven): it runs under a controller of its run that a stop, the kill switch and the quit abort
(adv-m3 r2 N2).

### 6.2 Outcome unknown

L08 §4.1 is the single definition of when a call becomes `unknown` and of the call transitions; L09 §5.8.1 owns
the `outcome_unknown` approval. This section states what the run and the transcript do (core#4).

**When a call becomes `unknown`** is L08 §4.1's rule alone (R52): a started call in the
remote-effect set (`send`, `spend`, `publish`, `delete`, including derived classes of MCP and
integration tools) that was aborted, timed out or caught by a crash, or a started call in the
process set (`execute`, `computer`) caught by a Core death (§6.1). A shell or computer call that
Koda itself terminated is `cancelled` with result `terminated`, never `unknown`; other calls fail
with a synthetic "did not complete" result.

Each `unknown` call raises an `outcome_unknown` approval (L09 §5.8.1 owns who answers it and when
it expires), which adds a `decision` block to the run's message ("Did this
happen?") with the tool, its target and time, and a "needs you" inbox item (L25). If the tool
declares an outcome check (L08; for example L20's `ls-remote` after a push), the block shows its
evidence and marks the option it supports; the user still answers. Unknown calls are never answered
automatically, by `full-access` or by an "Always allow" rule.

**Resolution set** (answered through `approvals.answer`, L09 §3.2):

| Option      | Label                      | Offered for                                                                                                                                                                          | Effect on the call (L08 §4.1)                                                                                                      |
| ----------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `happened`  | It happened                | every call                                                                                                                                                                           | `unknown → done` (`resolution = happened`); synthetic success result saying the user confirmed it happened                         |
| `skip`      | It didn't happen / skip it | every call                                                                                                                                                                           | `unknown → skipped`; synthetic result saying it did not run; a new attempt by the model is a new call that goes through guardrails |
| `run_again` | Run it again               | `tool_calls.executor = 'koda'` only, and only while the call's run is non-terminal (a cancelled run has no run to execute it in; answering it there fails `approval.invalid_answer`) | `unknown → running`; executes again with the same `step_id` and idempotency key                                                    |

For calls executed inside an external runtime (`executor = 'runtime'`), Koda cannot re-execute the
call and the CLI session was killed, so only `happened` and `skip` are offered; answering
`run_again` fails with `approval.invalid_answer` (core#25). When the run resumes, the adapter
prepends a fixed model-facing notice (an English template in `src/core/engine/prompts/`) to the next
turn: the tool, its target, that it was interrupted by a restart, and the user's answer.

What the run does (§4.1):

- A **running** run whose call became `unknown` by a timeout or an abort that did not end or pause
  the run
  goes to `waiting_approval` (row 6a) and continues when the approval is answered.
- A run that was **interrupted** by a crash (§6.1) stays `interrupted` (or `paused`, after a kill
  switch) until every unknown step is resolved, then follows the resume policy.
- A run **paused by the kill switch** whose call became `unknown` by the engagement's abort keeps
  its `outcome_unknown` approval (row 19; the switch cancels every other pending approval). It is
  answerable while the switch is engaged; `run_again` is refused with `guardrail.killed` until
  release. When the last unknown call is resolved the run stays `paused` and resumable (row 19b);
  the user resumes it after release (core4#19).
- An **unattended** run's `outcome_unknown` approval expires after L09's unattended expiry; a run
  in `running` or `waiting_*` goes to `held(approval-expired)` with the call still `unknown` (row
  12c), a `paused` or `interrupted` run stays where it is. Either way the user answers it from the
  inbox: Retry raises a new pending approval whatever the run's state and moves no run (L09 §5.8.2
  item 7); continue-without is refused with `approval.not_continuable`. When the last unknown call
  is resolved the run follows row 19b. Attended runs' approvals never expire.
- A **cancelled** run (stopped, or by `data.replaced`) is final: its unknown call's approval does
  not block the session's queue and offers `happened` and `skip` only; until it is answered later
  runs see the call with the fixed "outcome unknown … do not repeat it" result (L07 §5.1), an
  answer is passed to the next run as a synthetic result (§5.5), and an expiry changes nothing.
- A **steer** never supersedes an `outcome_unknown` approval: the run stays `waiting_approval`
  and the steer message waits for the answer (row 16a).

### 6.3 Other failures

| Failure                                                                                                                           | User sees                                                                                                                                                                                                                                | Retry                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Provider transient error (429, 5xx, timeout)                                                                                      | work row stays running                                                                                                                                                                                                                   | L04 backoff; then fallback, then row 27 or 26                         |
| Tool error                                                                                                                        | failed call row                                                                                                                                                                                                                          | the model decides                                                     |
| Event append fails for lack of space (`SQLITE_FULL`)                                                                              | run `held(storage)` with the disk-full banner                                                                                                                                                                                            | automatic when L02's disk state leaves `critical`                     |
| Event append fails for another reason                                                                                             | error block, run `failed` with `db.write_failed` (adv-m3 engine #12)                                                                                                                                                                     | no; L02 surfaces the cause                                            |
| The model's stream ends with finish `error`, a refusal (`content-filter`) or the output cap (`length`) with no complete tool call | error block, run `failed` with `provider.bad_response`, `provider.content_filtered` or `limit.reached { limit: 'max_output_tokens' }`; the partial text stays; the ledger row of an `error` finish has status `error` (adv-m3 engine #8) | `provider.bad_response` before any text: L04 backoff; otherwise Retry |
| Renderer reload or crash                                                                                                          | nothing lost                                                                                                                                                                                                                             | client resubscribes with `asOf`                                       |
| Remote client offline                                                                                                             | —                                                                                                                                                                                                                                        | resubscribe; `resync` if too far behind                               |
| Data restored or imported (cursor past head)                                                                                      | client reloads the conversation                                                                                                                                                                                                          | `resync` (§5.2 step 8)                                                |
| Data restored or imported (sealing, L02 §4.4)                                                                                     | every non-terminal run `cancelled` with `data.replaced`; its approvals and inputs cancelled                                                                                                                                              | the user sends again                                                  |
| Projection mismatch                                                                                                               | conversation skeleton while rebuilding                                                                                                                                                                                                   | automatic rebuild                                                     |
| Handoff summary fails                                                                                                             | `handoff.failed`; old model kept                                                                                                                                                                                                         | user retries                                                          |
| Rewind restore conflict                                                                                                           | dialog listing changed paths                                                                                                                                                                                                             | user forces or cancels                                                |
| A run crashes the Core again after automatic resume                                                                               | run stays `interrupted` with an inbox item                                                                                                                                                                                               | user resumes or stops                                                 |
| Mirror link down                                                                                                                  | mirror shows "reconnecting"; forwarded commands other than stop fail `host.offline`                                                                                                                                                      | pull resumes on reconnect (§5.17, L24b §5.28)                         |

## 7. Security

- Every event records its principal. Remote principals follow §3 tags; `agent:<id>` may only enqueue
  through L19 tools and never answer `decision`/`form` blocks.
- Payloads and step summaries pass through the secret redactor (L03) before commit; tool arguments
  and results live in blobs, never inline secrets; `request_secret` values never reach the log
  (L03 Secure Form).
- Messages from `webhook:*` or produced from untrusted tool output carry taint (L09); a steer from a
  device is subject to the agent's `audience` (L09) and never joins a head run above `auto-edit`
  (§5.5, row 16b), so the device cap of L09 §5.1 holds for steers. Forks copy the source session's
  taint.
- Rewind with file restore writes the user's files: remote-with-approval, never automatic, and it
  never deletes a path neither checkpoint knows (§5.13).
- Unknown-outcome confirmations cannot be bypassed by any mode (§6.2) nor by a steer (row 16a).
- Process reaping checks `proc_start_time` so a reused pid of an unrelated program is never killed.
- Export and conversation delete are local-only. Message deletion removes the content from the log,
  not only from the view (§5.16.1).
- Raising a conversation's permission mode is local-only (L09 §3.2).
- Mirrored host events are data from another machine: schema-validated, tainted for desktop
  consumers, and never able to execute anything on the desktop (L24b).

## 8. Performance

| Budget                                           | Target                                                | Technique                                  |
| ------------------------------------------------ | ----------------------------------------------------- | ------------------------------------------ |
| Append one event + projection                    | p95 ≤ 1 ms                                            | prepared statements, one short transaction |
| Durable commit of `tool.started` (L08 §4.1 sets) | L02's `db.writeDurable` budget                        | used only for those calls (§5.12)          |
| Snapshot writes                                  | ≤ 2 per second per streaming message                  | §5.1                                       |
| `messages.list` page (10k-message conversation)  | p95 ≤ 30 ms                                           | `(conversation_id, ord)` index, page 50    |
| `events({after})` first 500 events               | p95 ≤ 50 ms                                           | PK range scan                              |
| Fork copy                                        | ≥ 20,000 events/s, batches of 1,000                   | §5.6                                       |
| Token → pixels (local)                           | p95 ≤ 80 ms                                           | §5.15                                      |
| Core CPU, 4 concurrent streams                   | ≤ 15% of one core                                     | coalescing, no per-delta writes            |
| Projection rebuild                               | ≥ 20,000 events/s on the writer, yielding every 1,000 | batches                                    |
| Mirror pull                                      | ≤ 500 events per transaction                          | §5.17                                      |
| Transcript rendering                             | L27 (virtualisation)                                  | —                                          |

## 9. UI mapping

After a successful model handoff, reload the transcript and active session
even if the switch event has not arrived. Keep any draft typed during
the command. A refused switch leaves the selection and draft intact.

| UI piece                                              | Fed by                                                                 | Change required                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/chat/store/chat-store.ts`                   | `messages.list`, `sessions.events`, commands                           | scripted replies, timers and `ReplyScript` removed; `phase` derived from the head run: model step without text → `thinking`, tool step → `working`, text streaming → `streaming`, else `idle`; `queue` = queued runs; `send/sendQueued/removeQueued/retry/stop/clear/toggleReaction/deleteMessage/setComposer/setAutoCompact` call commands (L30 pattern) |
| `lib/message-mood.ts`, `lib/pending.ts`               | projection                                                             | unchanged logic                                                                                                                                                                                                                                                                                                                                           |
| `ConversationSearch`                                  | `search.inConversation` (L25)                                          | searches the server, not loaded messages. `messages.search` has no screen (R5586)                                                                                                                                                                                                                                                                         |
| `MessageToolbar` Retry                                | `runs.retry`                                                           | confirm dialog for non-last messages                                                                                                                                                                                                                                                                                                                      |
| `VersionSwitcher`                                     | `messages.versions`                                                    | "‹ 1 of 2 ›" under an answer with `versionOf`. An earlier version replaces it on screen, read-only: no toolbar, reactions or answers. It is not shown while the answer is written (R5584)                                                                                                                                                                 |
| `HeaderActions` pin; `ConversationMenu` clear, export | `conversations.update`, `sessions.clear`, `conversations.export`       | pin state from the conversation, not local state; export only on this computer (menu and `/export`)                                                                                                                                                                                                                                                       |
| `ConversationMenu` finish, reopen, delete             | `conversations.finish`, `conversations.reopen`, `conversations.delete` | "Finish session" for an active session or fork that a person can use; it asks first only when something runs, and then sends `force`. "Reopen" when it is finished or archived. A finished one has a mark in the header. "Delete" always asks, only on this computer, and leads to Home (R5585)                                                           |
| `QueuedMessages`, `SendButton`                        | queued runs, head run state                                            | Stop also shown for `paused`/`held`; ⌘↵ steer                                                                                                                                                                                                                                                                                                             |
| New run states                                        | `RunView`                                                              | status line and composer banner for `paused` (Resume), `held` (reason + time; budget: Raise budget / Stop; approval expired: Retry / Continue without (not for `limit`, `budget`, `outcome_unknown`) / Stop; usage limit: Retry), `interrupted` (Resume), queue paused after failure (Continue), unknown outcomes                                         |
| Decision and form blocks                              | §5.11.1                                                                | each block calls its one answering command; "Did this happen?" shows two or three options per §6.2                                                                                                                                                                                                                                                        |
| `SystemMessage`                                       | notices                                                                | new notice kinds (below) rendered translated                                                                                                                                                                                                                                                                                                              |
| `error` block                                         | run error                                                              | renders `message.key`; `title`/`detail` only for a block without one; a `failed` message without a block shows "The answer failed." with Retry (R5730)                                                                                                                                                                                                    |
| Sidebar rows (`sidebar-store`)                        | `conversations.list` + change feed                                     | `pinned`, `archived`, `setRead` for conversations move to the Core; hidden conversations not listed; section placement stays a UI preference (L30)                                                                                                                                                                                                        |
| Deep links                                            | §5.18                                                                  | router handles `?session=` (read-only view) and `?message=` (scroll and highlight)                                                                                                                                                                                                                                                                        |
| Remote-host conversations                             | mirror sessions                                                        | "reconnecting" / "detached" banner from `syncState`                                                                                                                                                                                                                                                                                                       |
| `shared/agents/live-store.ts`                         | `agents.live` (L10)                                                    | fed only by the stream; the chat stops writing to it (`setAgentLive`, `settleAgent` removed)                                                                                                                                                                                                                                                              |
| `app/activity/*`                                      | —                                                                      | removed from the desktop build (mock Core only)                                                                                                                                                                                                                                                                                                           |

View changes (R18): `Message` adds `status`, `runId`, `branch`, `versionOf`; `ConversationNotice.kind`
adds `model-switched`, `fallback`, `effort-adjusted`, `compacted`, `truncated`, `cleared`,
`rewound`, `forked-from`, `queue-paused`; the `error` block adds `code` and
`message: { key, params }`, both optional, because old blocks have neither; the `memory` block adds `memoryId`, `status` and an optional `warning` (L11); `sources` entries
add `ref` (L13); the `audio` block adds `blobId` (L14); `Conversation` adds `status`, `muted`,
`hidden`, `taskId`, `hostId`, `parentConversationId`, `queueState`; new `RunView`, `SessionView`
(with `syncState`) and `RunLiveFacts`; `chat.messages` is replaced by paged `messages.list`.

## 10. Acceptance criteria

Every criterion runs on `linux-ci` unless tagged (core#42).

1. Sending while a run is `running` returns `queued`; runs of one session start strictly in
   `queue_ord` order.
2. With `taskLimit = 2`, a third run of the same agent in another conversation is `held(agent-busy)`
   and starts within one scheduler pass after one of the two leaves `running`.
3. Global, provider and host limits each produce `held(task-limit)` independently.
4. A run in `waiting_approval` holds no slot; answering it with no free slot yields `held`.
5. Every command for a (state, event) pair not in §4.1 returns `run.invalid_transition` and every
   system event for such a pair changes nothing; every row of §4.1 is exercised, including the
   guard conditions of row 2 (`copy_state = 'copying'`, a `running` compaction) (table-driven test
   generated from the table). For each unsupported pair the test also verifies the connection's
   change count. The same source run can serve consecutive no-op checks in that state.
6. Steer during text streaming cuts the stream, completes the message as `steered`, appends the
   user message and continues the same `runId` in a new agent message.
7. Steer during `waiting_approval` records the approval as denied with reason `superseded`; a
   message sent with `delivery: 'queue'` does not. A steer during `waiting_approval` on an
   `outcome_unknown` approval leaves the approval `pending`, the call `unknown` and the run
   `waiting_approval`, persists the steer message, and makes no model call until the approval is
   answered; after `happened` the steer message is in the next model request (row 16a).
8. Pause during a tool step leaves the step to finish, then the run is `paused`; resume puts it at
   the head of its queue.
9. Stop kills the tool's process group within 3 s (SIGKILL fallback) and leaves the run `cancelled`
   with partial text kept. (`linux-ci`, `windows-ci`)
10. After a `failed` attended run the next queued run does not start until `queue.continue` or a
    new send. After a failed automation run the next firing of the same automation dispatches, and
    after a failed bridge run the sender's next message is answered (`queue_state` stays `open`).
11. No `delta` item is ever written to `session_events` (log scan after a scripted 10,000-token reply).
12. After a completed message, exactly one `block_closed` per block and no `block_snapshot` remain;
    during streaming, snapshots are written every 500 ms (fake clock).
13. Reloading the client mid-stream with `after = asOf` reproduces the exact final text with no
    duplicated or missing characters (fake provider, randomised reload points).
14. A subscriber that stops reading receives `lagged`; resubscribing with `resumeAfter` yields the
    same final transcript as an uninterrupted subscriber.
15. Rebuilding the `messages` projection from the log equals the incrementally built projection for
    every fixture conversation.
16. Every `(type, v)` fixture ever shipped upcasts to the current version and projects without error.
17. Killing the Core during a `send`-class tool call, and separately during a shell call, yields at
    next boot a step in `unknown`, a decision block and an inbox item, and the tool is not executed
    again without an answer; stopping the run during a shell call instead leaves the call
    `cancelled` with result `terminated` and no approval (R52).
18. Killing the Core during a `read`-class call yields a failed step with a synthetic result and an
    automatic resume under policy `safe`.
19. Orphan child processes from a killed Core are gone after boot; a live process whose pid matches
    but whose start time differs is not signalled. (`linux-ci`, `windows-ci`)
20. `tool.started` and the `running` transition are committed before the tool's first side effect
    (fault injection between commit and execution); for a `send`-class call that commit goes through
    `db.writeDurable` (spy), for a `read`-class call it does not.
21. Rewind with `restore` returns the affected paths to the target checkpoint, leaves HEAD, branches,
    index and stash unchanged, leaves ignored files untouched, and keeps a file the user created
    after the last run (temporary repo, 64-char SHA repo too). Outside git (preimage checkpoints):
    two files written by two runs (one created, one changed by the target run, both changed again by
    the later run) return to their state before the target run (the created one deleted), and a
    third file the user created is untouched.
22. Rewind with `restore` when an affected path changed after the last run's end tree returns
    `rewind.conflict` listing it; with `force` it restores. A run whose checkpoint was skipped for
    budget makes `restore` to it return `rewind.no_checkpoint`. Outside git, a user edit after the
    last run to a path that run wrote (current sha256 ≠ its `after_sha256`) returns
    `rewind.conflict` listing it; with `force` it restores.
23. Fork creates a conversation whose transcript ends with the fork-point message and whose next run
    sees exactly the inherited history; after the source conversation is deleted and purged, the
    fork's `messages.list` and next-run context are unchanged.
24. Clear opens a new session; `messages.list` of the old session still returns all its messages.
25. Switching from a native model to a CLI runtime opens a `handoff` session with a summary ≤ 8,000
    chars and a ledger row with purpose `handoff`; with only `cli` credentials the handoff is the
    truncated last message and no ledger row is written.
26. Preview, `last_message_at` and `unread_count` follow §5.10 for user, agent, notice and
    attachment-only messages; `markRead` from one client clears the count for all.
27. Reactions toggle idempotently and report `count` and `mine` correctly for user and agent actors.
28. `messages.search` finds a message in a previous session and `messages.around` returns it centred.
29. For each scripted run phase, `runs.liveFacts` reports the facts of §5.14 and changes only on the
    listed events (table-driven; L10 tests the mood mapping itself).
30. The desktop build contains no import of `app/activity` (lint/bundle check).
31. A remote principal calling `conversations.delete` or `conversations.export` gets
    `rpc.forbidden`; `sessions.rewind { files: 'restore' }` from a device requires approval; a
    device answering an `outcome_unknown` approval gets `approval.forbidden_principal`; raising
    `permissionMode` from a device gets `rpc.forbidden`.
32. With 4 concurrent fake streams the Core stays ≤ 15% CPU and the token-to-frame p95 is ≤ 80 ms.
33. Expiry: with the fake clock, a pending approval of an attended run and one of an unattended run
    each expire at the L09 §5.8 durations and the runs become `held(approval-expired)`;
    `approvals.retry` returns the run to `waiting_approval` with a new pending approval;
    `approvals.continueWithout` makes it `queued` and the next model call receives the denial. A
    pending agent input that expires does not hold the run: the tool returns
    `{ answered: false, reason: 'expired' }` and the run continues (row 12b).
34. Reaching the step limit moves the run to `waiting_approval` with a `limit` approval; `continue`
    returns it to `running`, `stop` cancels it.
35. Engaging the kill switch moves `running`, `waiting_*`, `queued` and `held` runs to `paused`
    (`resume_to = queued`, `queue_ord` unchanged) within 1 s and cancels their pending approvals,
    except `held(approval-expired)`, which keeps that `resume_to`, and `outcome_unknown`
    approvals, which stay pending (criteria 64–65); resume is refused while engaged; releasing it
    dispatches nothing until a run is resumed.
36. A run crossing its run budget moves to `waiting_approval` with a `budget` approval; answering
    `extend` returns it to `running`, `stop` cancels it. A run crossing the agent-day budget is
    `held(budget)` with no approval and becomes `queued` when the fake clock rolls into the next day
    or the limit is raised above spend.
37. Each hold reason of §4.2 is set from each listed state and cleared by its listed event
    (table-driven), including: a locked vault holds a scheduled run as `credentials` until
    `vault.unlocked`; a faked `SQLITE_FULL` append holds the run as `storage` until the disk state
    leaves `critical`.
38. A native run in `waiting_approval` survives a Core restart; answering after the restart executes
    the call exactly once. A claude-cli run in `waiting_approval` at boot becomes `interrupted`, its
    approval is `cancelled` with `core_restart`, and an inbox item exists.
39. Quitting gracefully while a fake `send` tool is executing leaves the call `unknown`, not
    `cancelled`, and the run is not auto-resumed.
40. A fixture tool that crashes the Core on every execution: after the first crash the run is
    auto-resumed; after the second it stays `interrupted` with an inbox item and is not resumed at
    the next boot.
41. An unknown call with `executor = 'runtime'` offers only `happened` and `skip`; answering
    `run_again` returns `approval.invalid_answer`; on resume the next turn input starts with the
    interrupted-call notice.
42. The contract has no `blocks.answer`, `runs.runAnyway`, `runs.resolveUnknown` or
    `guardrails.extendRunBudget`; each block kind of §5.11.1 carries
    its listed id prefix and is answered only by its listed command.
43. After `messages.delete`, no `session_events` payload contains the message's original text (log
    scan), its FTS row is gone, and its blob refs are released.
44. Stopping a root run cancels every non-terminal run in its `root_run_id` tree.
45. Mirror session (fake `HostRuns`, R50, R71): `sessions.send` creates the local run row and
    calls `HostRuns.send` in the same transaction (a thrown `send` rolls both back) and writes no
    `session_events` row; `messages.list` shows each `HostRuns.pendingInputs` entry once as a
    pending message and, after the mirrored `message.created`, only that message; every command
    the fake's `isSupported` rejects returns `host.unsupported_operation` without a local write; a
    mirrored run's local row changes state only from mirrored `run.state_changed` events and the
    scheduler never dispatches it. A worker run created for `home.workers.start` has the mirrored
    caller as `parent_run_id` and stopping the mirrored root stops it (§5.17 item 4).
46. Hidden conversations are absent from `conversations.list` unless `includeHidden`; `?session=`
    and `?message=` deep links resolve through `messages.list { sessionId }` and `messages.around`.
47. A cursor beyond `last_seq` (after a fake restore) receives `resync`.
48. `conversations.update({ title })`, `conversations.switchModel`, `conversations.update({
autoCompact })` and `conversations.archive` each emit one bus `conversation.updated` after commit
    with `changed` = `['title']`, `['model']`, `['autoCompact']` and `['archived']`; a `pinned`
    change emits none; no `conversation.updated` row is written to `events`.
49. `SessionEventsRead.toolFinished(runId)` returns the run's `tool.finished` events in order with
    the classes of their `tool_calls` rows; `RunRegistry.pathsHeldOpen(agentId)` lists a file a
    running fake tool of that agent holds open and is empty once the run ends.
50. A remote-effect fake tool that hits its timeout in a `running` run moves the run to
    `waiting_approval` with an `outcome_unknown` approval (row 6a); answering `happened` returns it
    to `running` with the synthetic success result.
51. For an unattended run, an `outcome_unknown` approval expires at L09's unattended expiry and the
    run becomes `held(approval-expired)` with the call still `unknown`; `approvals.continueWithout`
    returns `approval.not_continuable`; `approvals.retry` raises a new approval. The same approval
    of an attended run does not expire.
52. External runtime (fake ACP adapter): a run in `waiting_approval` keeps its slot (a second run on
    a `taskLimit = 1` agent stays `held(agent-busy)`); on expiry the adapter receives
    `interrupt('approval-expired')` before the run is `held`; `approvals.retry` queues the run, the
    next turn's preamble names the call, the CLI's identical repeat is allowed without a new
    approval and a different call raises a normal one; `continueWithout` dispatches a new turn whose `TurnInput.preamble`
    carries the denial notice; pausing interrupts the turn, then the run is `paused`.
53. A rewind and a handoff of a tainted session each open a session with `session_taint` copied;
    the handoff summary appears in the new runtime's first context wrapped as untrusted content. A
    `clear` session starts clean.
54. An external-instruction run enqueued into a conversation without the matching
    `external_thread_key` returns `run.external_session_required`; two deliveries from the same
    thread land in one conversation and deliveries from two threads in two.
55. A user stop sets `runs.error_code = 'run.user_stopped'`; a stop by the system (parent stopped,
    automation timeout) does not; a restore or import (L02 sealing) leaves every previously
    non-terminal run `cancelled` with `data.replaced`.
56. As a device principal: `conversations.update` that widens `permissionMode` beyond the stored mode
    returns `rpc.forbidden` and one that narrows it succeeds; `sessions.rewind` with `files:
'restore'` creates an approval and with `files: 'keep'` does not (`accessFor`, L01 §3.2).

57. `sessions.send` in a channel whose lead is archived, with no mention, returns `agent.archived`
    and creates no run; with a mention of an active member it starts that member's run.
58. `SearchSource.document('message', id)` returns the joined text blocks without tool output, and
    `null` after the message is purged; a hidden conversation's documents have `hidden = true`.
59. `external_thread_key` accepts `aut:aut_…` and `<acc_id>:<chat_id>:<external_user_id>` and rejects
    a second conversation with the same key; two paired senders in one group chat get two
    conversations, and the external sender's run request contains no text of the owner's turns; an
    `@Other` in a bridge message enqueues no run for `Other` (R80, work4#6).

60. `held(home)` (fake host Core, link down): a `delegate { wait: true }` whose home call is
    deferred holds the run with reason `home` and frees its slot; a replayed result finishes the
    call with it and the run continues; with no link until L09's unattended expiry, the call
    finishes `{ status: 'deferred', callId }` and the run continues; a Core restart in between
    keeps the run `held(home)` and the call `running`.
61. `Conversations.importHistory` with two sessions and a reply chain writes one archived
    conversation with `origin = 'import'`, new ids for every row, replies pointing at the new ids,
    `session.opened`/`session.closed` with `reason: 'import'`, and no `runs` row; `sessions.send`
    on it fails `conversation.read_only` and `conversations.fork` succeeds.
62. A replayed deferred home call (fake host Core): the host appends one `home.deferred_result` event
    to its own session log when it records the desktop's ack, and the desktop's mirror shows it
    after the next pull with the host's `seq`; replaying the same `callId` again appends nothing;
    across the whole replay the desktop writes no `session_events` row into the mirror session
    (edge4#7).
63. A tainted routine run's result delivered into the agent's DM raises the DM session's
    `session_taint` to `tainted` with source `delivered` and the next request wraps it as untrusted;
    a clean run's delivery leaves the DM `clean` (work4#2).
64. Kill switch during a `send` (core4#19): the run is `paused`, its `outcome_unknown` approval is
    pending after the engagement while another run's `tool` approval is `cancelled (kill_switch)`;
    answering `skip` while engaged leaves the run `paused` (row 19b); after release, resume
    dispatches it. Retry on an external run (row 13a): a Core restart between Retry and the repeat
    leaves the run `held(approval-expired)`.
65. Kill-switch invariant (core5#3), three scenarios on the fake clock: (a) an unattended run paused
    by the switch with an `unknown` call stays `paused` when its `outcome_unknown` approval expires
    after 30 min; Retry raises a new pending approval and the run stays `paused`; answering
    `happened` leaves it `paused` and no model call is made until release and resume. (b) Resuming
    an `interrupted` run from a device while the switch is engaged leaves it `paused
(resume_to = queued)` and release dispatches nothing; a Core restart while engaged auto-resumes
    no `interrupted` run (§6.1 step 7). (c) A run in `held(approval-expired)` with an `unknown` call
    that the switch pauses keeps `resume_to = held(approval-expired)`; Retry of its `outcome_unknown`
    approval works while paused, and after the call is resolved its `resume_to` is `queued`; a run
    held by an expired `tool` approval returns to `held(approval-expired)` on resume after release
    and Retry, Continue without it and Stop are offered. In every scenario no run is `queued` or
    `running` while the switch is engaged. (d) While engaged, `approvals.retry` and
    `approvals.continueWithout` of an expired `tool` approval return `guardrail.killed` and leave
    the approval `expired` and the run `paused`; after release and resume both work.
66. Device steer (L09 §5.1): a device's `sessions.send { delivery: 'steer' }` into a
    desktop-started `full-access` head returns `queued_no_steer`, the head's pending approval stays
    pending, and the queued run is device-initiated and decides `execute` as `auto-edit`; the same
    steer into an `auto-edit` head is `steered`. `runs.promote` from a device behaves the same.
67. Missing pairs (§4.1): a native run paused with `resume_to = waiting_approval` whose approval
    expires stays `paused` with `resume_to = held(approval-expired)`, and Retry after resume raises a
    new approval; an answer to a pending approval of an `interrupted` native run leaves it
    `interrupted` and is applied when it is resumed (row 23a); a CLI child that exits while its run
    is `waiting_approval` makes the run `interrupted` (request cancelled `core_restart`) and
    auto-resumes; a second exit in the same run makes it `failed` with `runtime.process_exited`
    (row 36a); rows 29 and 30 return a run held behind the head to its own `queue_ord`.
68. Retry and continue (L09 §5.8.2 item 6): `approvals.retry` called twice on one expired `tool`
    approval returns the same new pending approval; a Retry after the agent flag for the call's
    class was turned off delivers the denial and queues the run instead of raising an approval;
    `approvals.continueWithout` on an expired `limit` or `budget` approval returns
    `approval.not_continuable`.
69. Usage-limit hold with no reset (row 30a): a run held `usage-limit` with `hold_until` null after
    `provider.billing` returns to `queued` on `runs.resume` and on a `providers.test` that sets its
    credential `ok`; it does not move by itself.
70. Unknown call of a cancelled run (§5.5): after Stop during a fake `send` call, the next queued
    run's request carries that call with the fixed "outcome unknown … do not repeat it" result; the
    approval offers `happened` and `skip` only (`run_again` → `approval.invalid_answer`); after
    `skip`, the following run receives the skip's synthetic result.
71. Fork, rewind and notices: forking a session while a run is `running` succeeds; a second rewind
    to a message of the parent session opens a session whose `parent_session_id` is that parent and
    a rewind to a message before a `/clear` returns `rewind.invalid_point`; forking a `handoff`
    session gives a fork whose first request contains the handoff summary and the predecessor's last
    6 messages; every notice (`member.joined`, `context.compacted`, `model.fallback`, `queue.paused`)
    is its own `message.created` event and a projection rebuild reproduces it byte for byte.
72. Slot lending (§5.4, L19 §5.3): with B's `taskLimit = 1`, a B run delegates to A and A's worker
    delegates to B; the depth-2 B worker dispatches against the root B run's slot and the tree
    completes with no run left `held`.
73. Role calls (L04 §5.8): a session of a local-model agent with a cloud `chat` default and no
    `title` role set makes no call to the cloud provider for its title or a runtime handoff (fake
    provider capture); while the kill switch is engaged no title or handoff call is made and a
    cross-runtime `conversations.switchModel` returns `guardrail.killed`.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Requests other documents made of this one are applied: L17 and L18 (`chain_depth` note, §2.3),
L18 (`external_thread_key` formats, §2.1; the inbound delivery's thread key is L18 §5.8), L19
(`agent.archived` refusal, §3.2; hold reason `home`, §4.1 row 31b, §4.2), L10 (imported history,
§3.2 `Conversations.importHistory`), L25 (`SearchSource.document`, §5.19), L24b (mirror text
replaced by links, §5.17, R71; workers and autonomous runs, §5.17 items 4–5; `home.deferred_result`,
§3.4; hold reason `home`). This document's wording request to L19 §5.4 and L24b §5.32 (the
`delegate { wait: true }` wait is a hold with reason `home`) is satisfied there; round 6's requests
to L18 (`deliveredBy` on delivered results, L18 §5.8; per-sender bridge key, L18 §5.14) and to
L24b (`deferred_full` with the hold `home`, `home.deferred_result` on ack, L24b §5.19) are
satisfied there too.

Round 7 (core5#3): the kill-switch invariant under §4.1, rows 12c, 13, 13a, 19a, 19b, 20, 22 and 37,
the `approval-expired` hold row of §4.2, §6.1 step 7 and §6.2 are aligned with L09 §4.1 and §5.16;
criterion 65. `runtime.full_access_capped` is a session event (§3.4; L05 §5.14.3).

Round 8 (review 06): sessions #1 (rows 16, 16a, §5.3 rule 3, §5.5, §6.2, §7, criterion 7), #2 (§5.3
rule 4, criterion 10), #3 (§5.3 rule 8, with L07 §5.11 and L09 §5.6.1), #4 (§2.6 `after_sha256`,
§5.13 items 3–4, criteria 21–22), #5 (rows 12, 23a, 36, 36a, the invariant, criterion 67), #6 (§5.5,
§6.2, criterion 70), #8 (§3.2, §5.8, §5.10), #11 (§5.6, criterion 71), #12 (rows 29, 30), #13 (row
2, §6.1 step 4), #14 (§3.4 "Notice messages"), #15 (§5.8), #16 (criteria 5, 35, the sentence under
§4.1); guardrails #3 (row 16b, §5.3 rules 3 and 7, §5.5, §7, criterion 66) and #13 (rows 13, 14,
criterion 68); agents-data #4 (§5.8, §5.10, criterion 73) and #7 (§4.2, row 30a, criterion 69);
tasks-usage #4 (§5.4, criterion 72).

### Contracts (coordinator, at the owning milestone)

- Round 8: column `file_preimages.after_sha256` (§2.6).
- M3: error codes `run.user_stopped`, `run.external_session_required`, `conversation.read_only`
  (§3.5); column `conversations.external_thread_key` (§2.1); removal of `steps.origin` (core3#15);
  `accessFor` on the two procedures of §3.2 (L01 §3.2); `SessionView.notEnforced` (L05 §5.15).
- M10: `MessageView.pending?: { state, hostId, runId, code? }` (§5.17 item 2); hold reason `home` in `HoldReason`.
- Round 6: `message.created` payload `deliveredBy?: { runId, taint }`; taint source kind
  `delivered` (L09 §4.3).
