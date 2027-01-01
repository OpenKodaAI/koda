# L18 — Automations, routines, scheduler and events

Milestone M7. Modules `core/work/automations`, `listener`, `intake`, `routines`, `bridges` and
`hosts` (R4113) and `core/kernel` (event bus, `events` table). Depends on L01 (lifecycle, power
events), L03 (vault), L06 (sessions, runs), L09 (unattended policy, approvals, kill switch), L16
(accounts), L20 (forge sync), L21 (ledger), L24b (hosts), L25 (inbox, notifications).

## 1. Purpose and scope

Covers one trigger engine shared by **agent routines** (`Agent.routines`) and **workspace
automations** (`Automation`): schedule, event and webhook triggers; the optional precheck; the
hidden conversation per run and its handoff; run history (`AutomationRun`); destinations; hourly
limits; auto-pause; "Run now" and test; the effect of the agent routine tools; what each
automation run declares to the guardrails
(attendance, instruction source, taint); the **integration event intake** shared by triggers and
task sync (L17): per connected integration the delivery path (vendor webhook through a reachable
address, or polling with a cursor), latency, dedup key, payload shape and taint (§5.7); vendor
webhook registration (§5.16); automations **installed on a host that runs on its own** (R62,
§5.13); the optional wake timer (§5.4); the chat bridges' inbound paths (Telegram, Discord, WhatsApp); and the typed
domain-event catalogue with the persisted `events` table that feeds the inbox, notifications,
activity, task rules, search and triggers.

Not covered: what a run does inside (L06), approval mechanics and the unattended policy itself
(mode ceiling, always-ask classes, approval expiry, wall-time limit: L09 §5.8, §5.14), account
auth and connectors (L16), forge polling internals and the mapping of forge deliveries to forge
events (L20), task import and two-way sync (L17, which consumes the intake), inbox and OS
notification rendering (L25), tray and login item mechanics (L01, L26), remote-core run bundles, the
host vault, the "Run on its own" opt-in and the link protocol (L24b; its §1 "Single owner" table
lists the sections other documents link to).

Screens: `/automations` list, stats and Upcoming strip; `/automations/:id` form, right panel and
runs; New automation dialog and templates; agent page Routines cards and New routine dialog (05);
inbox items of kind `automation` and `failed`; the Telegram pairing dialog in the Integrations
drawer (16).

### 1.1 Routines versus automations

| Aspect                 | Routine                                   | Automation                                               |
| ---------------------- | ----------------------------------------- | -------------------------------------------------------- |
| Owner                  | one agent (`owner_kind = 'agent'`)        | workspace (`owner_kind = 'workspace'`)                   |
| ID                     | `rtn_`                                    | `aut_`                                                   |
| Destination            | fixed: the agent's DM                     | conversation, inbox or none                              |
| Model                  | the agent's                               | override or the agent's                                  |
| Max run time           | 10 min, fixed                             | 2 min up to L09's unattended wall-time limit, default 10 |
| Skip if unchanged      | off, fixed                                | user choice                                              |
| History shown          | last/next run only; 50 runs kept          | full list, paged; 1,000 runs kept                        |
| Written by             | the user, or the agent itself (§5.15)     | the user                                                 |
| Agent paused (L10)     | occurrence `skipped` (`agent-paused`)     | occurrence `skipped` (`agent-paused`)                    |
| Agent archived (L10)   | paused (`agent-archived`), restored       | paused (`agent-archived`), restored on unarchive         |
| Agent deleted          | routines deleted                          | automation paused, reason `agent-missing`                |
| Agent duplicated (L10) | routines copied disabled                  | not copied                                               |
| Everything else        | same engine, same limits, same guardrails |                                                          |

The effective time limit of a run is the minimum of the agent's `max_run_minutes` (L10), this
value, and L09's unattended wall-time limit (setting `guardrails.limits.unattendedWallMinutes`,
L09 §5.12, §5.14). Step limits are the agent's (L10, R40). Per agent: at most 20 routines (L10 uses the same
number).

## 2. Data model

### 2.1 `automations` (routines and automations)

| Column                        | Type    | Null | Default                           | Notes                                                                                                                                                                    |
| ----------------------------- | ------- | ---- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                          | TEXT    | no   |                                   | PK, `aut_` or `rtn_`                                                                                                                                                     |
| `owner_kind`                  | TEXT    | no   |                                   | `workspace·agent`                                                                                                                                                        |
| `agent_id`                    | TEXT    | yes  |                                   | FK `agents.id` ON DELETE SET NULL (routines deleted by L10 cascade)                                                                                                      |
| `name`                        | TEXT    | no   |                                   | 1–80 chars                                                                                                                                                               |
| `description`                 | TEXT    | no   | `''`                              | ≤ 500                                                                                                                                                                    |
| `prompt`                      | TEXT    | no   |                                   | 1–20,000 chars; token syntax of `prompt-tokens.ts`                                                                                                                       |
| `trigger_kind`                | TEXT    | no   |                                   | `schedule·event·webhook`                                                                                                                                                 |
| `trigger_label`               | TEXT    | no   | `''`                              | client-supplied chip text, stored verbatim, ≤ 80                                                                                                                         |
| `cron`                        | TEXT    | yes  |                                   | 5 fields; required for `schedule`                                                                                                                                        |
| `tz`                          | TEXT    | yes  |                                   | IANA zone; required for `schedule`                                                                                                                                       |
| `missed_policy`               | TEXT    | no   | `'run-once'`                      | `skip·run-once·catch-up`                                                                                                                                                 |
| `catch_up_max`                | INTEGER | no   | `3`                               | 1–10, used by `catch-up`                                                                                                                                                 |
| `overlap`                     | TEXT    | no   | schedule `'skip'`, else `'queue'` | `skip·queue`                                                                                                                                                             |
| `event_source`                | TEXT    | yes  |                                   | a source id of §5.7 (`github`, `gitlab`, `linear`, `jira`, `slack`, `sentry`, `gmail`, `stripe`, … ) or `koda`                                                           |
| `event_account_id`            | TEXT    | yes  |                                   | FK `integration_accounts.id`; null = default account                                                                                                                     |
| `event_name`                  | TEXT    | yes  |                                   | e.g. `issues.opened`                                                                                                                                                     |
| `event_scope`                 | TEXT    | yes  |                                   | JSON: the resource the trigger watches (repo, team, project, channel ids, Gmail label; §5.7)                                                                             |
| `event_delivery`              | TEXT    | no   | `'auto'`                          | `auto·poll·webhook·stream` (§5.7.2); `auto` = webhook while its subscription is `verified`, else poll; stream sources use the stream                                     |
| `filter`                      | TEXT    | no   | `''`                              | §5.6, ≤ 512 chars                                                                                                                                                        |
| `payload_is_request`          | INTEGER | no   | 0                                 | 1 = the payload is the instruction (L09 §5.6 `external`); set only by `local-desktop`                                                                                    |
| `webhook_token`               | TEXT    | yes  |                                   | 32 random bytes base64url; UNIQUE; NULL for a webhook trigger only while an agent wrote the routine and it is off (§5.15)                                                |
| `webhook_secret_ref`          | TEXT    | yes  |                                   | `secret://sec_…` (L03)                                                                                                                                                   |
| `webhook_scheme`              | TEXT    | no   | `'koda'`                          | `koda·standard·github` (§5.5). The other schemes belong to `event_subscriptions.scheme` (R4122)                                                                          |
| `thread_path`                 | TEXT    | yes  |                                   | webhook triggers with `payload_is_request = 1`: JSON Pointer to the sender or thread id, one hidden conversation per value (§5.8)                                        |
| `precheck_argv`               | TEXT    | yes  |                                   | JSON array, ≤ 16 items                                                                                                                                                   |
| `precheck_cwd`                | TEXT    | yes  |                                   | absolute path within the agent's allowed dirs                                                                                                                            |
| `skip_if_unchanged`           | INTEGER | no   | 0                                 | 1 needs a precheck: a save that sets it without `precheck_argv`, or clears the precheck while it is 1, fails `automation.precheck_invalid` (§4.2)                        |
| `destination_kind`            | TEXT    | no   | `'inbox'`                         | `conversation·inbox·none`                                                                                                                                                |
| `destination_conversation_id` | TEXT    | yes  |                                   | FK ON DELETE SET NULL → falls back to inbox                                                                                                                              |
| `destination_label`           | TEXT    | no   | `''`                              | client-supplied                                                                                                                                                          |
| `model_id`                    | TEXT    | yes  |                                   | null = agent's model; also for the threads of strangers (R4330)                                                                                                          |
| `max_run_seconds`             | INTEGER | no   | 600                               | 120 up to L09 §5.14's unattended wall-time limit (read at save; a lower limit later wins)                                                                                |
| `max_runs_per_hour`           | INTEGER | no   | 20                                | 1–200                                                                                                                                                                    |
| `host_id`                     | TEXT    | yes  |                                   | execution target (§5.13)                                                                                                                                                 |
| `runs_on_host`                | INTEGER | no   | 0                                 | 1 = the user asked for it to be installed on and fired by that host (R62, §5.13); `local-desktop` only; the install state is L24b's `host_installs` row (L24b §4.8)      |
| `rev`                         | INTEGER | no   | 1                                 | revision of the definition; +1 on every edit of a field the host copy holds (§5.13.2), `handoff_after` and an agent prompt edit included; L24b sends it with the install |
| `run_conversation_id`         | TEXT    | yes  |                                   | hidden conversation holding run sessions (§5.8)                                                                                                                          |
| `enabled`                     | INTEGER | no   | 1                                 |                                                                                                                                                                          |
| `paused_reason`               | TEXT    | yes  |                                   | `user·failures·agent-missing·agent-archived·needs-confirmation·integration·secret·import`                                                                                |
| `paused_on`                   | TEXT    | yes  |                                   | `desktop·host:<hst_id>`: where the pause was decided; `host:` only for an auto-pause the host reported (§5.13.4)                                                         |
| `author_kind`                 | TEXT    | no   | `'user'`                          | `user·agent`; `agent` only for routines written by routine tools (§5.15)                                                                                                 |
| `author_run_id`               | TEXT    | yes  |                                   | run whose agent made the last provenance write (§5.15)                                                                                                                   |
| `origin_mode_cap`             | TEXT    | yes  |                                   | effective mode of that run; caps runs of an agent-written routine                                                                                                        |
| `chain_depth`                 | INTEGER | no   | 0                                 | 0 for user-written; agent-written = author run's `chain_depth` + 1 (§5.15)                                                                                               |
| `handoff_after`               | INTEGER | yes  |                                   | runs created before it are never used as a handoff source ("Start fresh" and `confirmAuthor`, §5.8, §5.15); copied to a host install (§5.13.2)                           |
| `consecutive_failures`        | INTEGER | no   | 0                                 |                                                                                                                                                                          |
| `last_scheduled_at`           | INTEGER | yes  |                                   | watermark: never fire at or before it; set to now on create, enable and `cron`/`tz` change                                                                               |
| `next_run_at`                 | INTEGER | yes  |                                   | projection for schedules                                                                                                                                                 |
| `last_fingerprint`            | TEXT    | yes  |                                   | sha256 of the precheck's stdout of the last run that ended `success` or `skipped` (`no-update`) (§4.2); read only with `skip_if_unchanged`                               |
| `created_at`, `updated_at`    | INTEGER | no   |                                   |                                                                                                                                                                          |

Indexes: `(enabled, next_run_at)`, `(event_source, event_account_id, event_name)` where enabled,
`(agent_id)`, `(owner_kind)`, `(host_id)` where `runs_on_host = 1`. Limits: 500 automations, 20
routines per agent. The desktop scheduler, poller and listener act on an automation only while the
desktop may fire it: no `host_installs` row, or a row whose L24b §4.8 "Desktop fires" column says
yes (§4.4).

### 2.2 `automation_runs`

| Column                     | Type    | Null | Notes                                                                                                                                                                                                                                                                                   |
| -------------------------- | ------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                       | TEXT    | no   | PK, `arn_`                                                                                                                                                                                                                                                                              |
| `automation_id`            | TEXT    | no   | FK CASCADE                                                                                                                                                                                                                                                                              |
| `cause`                    | TEXT    | no   | `schedule·event·webhook·manual·test·catch-up`                                                                                                                                                                                                                                           |
| `scheduled_at`             | INTEGER | yes  | the occurrence (UTC); null for event, webhook, manual and summary rows                                                                                                                                                                                                                  |
| `local_occurrence`         | TEXT    | yes  | `YYYY-MM-DDTHH:mm` in the automation's `tz`; set for schedules whose hour field is fixed (§5.3)                                                                                                                                                                                         |
| `missed_from`, `missed_to` | INTEGER | yes  | first and last occurrence a summary skip row stands for                                                                                                                                                                                                                                 |
| `missed_count`             | INTEGER | yes  | occurrences or deliveries a summary row stands for                                                                                                                                                                                                                                      |
| `trigger_ref`              | TEXT    | yes  | event runs: `ie:<source>:<dedup key>` for external events, forge events included (§5.7.3), the `evt_` id for `koda` events; webhook delivery id; `called:<arn_>:<run_>:<mode>:<0 or 1>` for `routine_run_now` (R4329); `missed:<missed_to>` or `rate-limit:<hour start>` (summary rows) |
| `status`                   | TEXT    | no   | §4.2                                                                                                                                                                                                                                                                                    |
| `skip_reason`              | TEXT    | yes  | `precheck·unchanged·no-update·overlap·missed·rate-limit·loop·agent-paused·kill-switch·audience`                                                                                                                                                                                         |
| `created_at`               | INTEGER | no   |                                                                                                                                                                                                                                                                                         |
| `started_at`, `ended_at`   | INTEGER | yes  |                                                                                                                                                                                                                                                                                         |
| `active_seconds`           | INTEGER | no   | time the L06 run spent in `running` (the max-time clock, §5.9); default 0                                                                                                                                                                                                               |
| `session_id`, `run_id`     | TEXT    | yes  | L06                                                                                                                                                                                                                                                                                     |
| `summary`                  | TEXT    | yes  | ≤ 280 chars, model text                                                                                                                                                                                                                                                                 |
| `output_message_id`        | TEXT    | yes  | delivered message (destination conversation)                                                                                                                                                                                                                                            |
| `inbox_item_id`            | TEXT    | yes  |                                                                                                                                                                                                                                                                                         |
| `error`                    | TEXT    | yes  | JSON `KodaError` without `detail`                                                                                                                                                                                                                                                       |
| `payload_blob`             | TEXT    | yes  | `blb_` of the trigger payload (event or webhook body)                                                                                                                                                                                                                                   |
| `fingerprint`              | TEXT    | yes  |                                                                                                                                                                                                                                                                                         |
| `chain_depth`              | INTEGER | no   | set at creation by §5.12; copied to the L06 run's `chain_depth`                                                                                                                                                                                                                         |
| `tainted`                  | INTEGER | no   | 1 when the run's session was `tainted` (L09 §4.3) when the run ended; read by the next run (§5.8)                                                                                                                                                                                       |
| `origin`                   | TEXT    | no   | `local·host` (default `local`): `host` for runs a host fired on its own and synced back (§5.13)                                                                                                                                                                                         |
| `host_id`                  | TEXT    | yes  | the host that fired it (`origin = 'host'`) or ran it (a desktop-fired run targeting a host)                                                                                                                                                                                             |
| `delivered_at`             | INTEGER | yes  | when the destination received the result; for host-fired runs, at sync (§5.13.4)                                                                                                                                                                                                        |
| `occurrence_key`           | TEXT    | yes  | side-independent key of what fired it (R78): `s:<scheduled_at>`, `e:<source>:<dedup key>` or `w:<delivery id>`; set on desktop and host runs alike, so a host run of an occurrence the desktop also ran is detected at sync (§5.13.3)                                                   |
| `dup_of_run_id`            | TEXT    | yes  | for a host run stored as a duplicate (`trigger_ref = 'host-dup:<arn>'`): the desktop run of the same `occurrence_key`                                                                                                                                                                   |

Constraints: UNIQUE `(automation_id, scheduled_at)` where `scheduled_at` not null; UNIQUE
`(automation_id, local_occurrence)` where `local_occurrence` not null; UNIQUE `(automation_id,
trigger_ref)` where `trigger_ref` not null. Index `(automation_id, occurrence_key)` where not null,
`(automation_id, created_at DESC)`, `(status)`
where status in (`queued`,`prechecking`,`running`). Tokens and cost are not stored here: they are
summed from the L21 ledger by `automation_run_id`.

### 2.3 Webhooks, polling and the chat bridge

| Table                     | Columns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Keys                                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webhook_deliveries`      | `automation_id`, `delivery_id` TEXT, `received_at` INTEGER, `outcome` TEXT `accepted·filtered`, `status_code` INTEGER, `size` INTEGER, `expires_at` INTEGER                                                                                                                                                                                                                                                                                                                                                                          | PK `(automation_id, delivery_id)`; kept 7 days (`github` scheme: 90 days)                                                                                                                                      |
| `event_polls`             | `source` TEXT, `account_id` TEXT, `resource` TEXT (e.g. `repo:<rep_id>`, `linear-team:<id>`), `etag` TEXT, `last_modified` TEXT, `watermark` TEXT, `cursor` TEXT (opaque vendor cursor, §5.7.2), `mode` TEXT `primary·reconcile`, `interval_s` INTEGER, `next_poll_at` INTEGER, `failures` INTEGER, `last_error` TEXT                                                                                                                                                                                                                | PK `(source, account_id, resource)`                                                                                                                                                                            |
| `event_subscriptions`     | `id` TEXT `evs_`, `source`, `account_id` FK CASCADE, `resource` TEXT, `receiver` TEXT `desktop·host:<hst_id>` (R82), `token` TEXT (32 random bytes base64url, UNIQUE), `secret_ref` TEXT (`secret://`), `scheme` TEXT (§5.5), `registration` TEXT `koda·manual`, `vendor_hook_id` TEXT null, `state` TEXT (§4.5), `reachability` TEXT `tunnel·relay·host`, `last_delivery_at`, `last_verified_at`, `last_throttled_at` (last 429 this listener answered on the token, §4.3 step 2), `last_error`, `created_at`                       | UNIQUE `(source, account_id, resource, receiver)`; the `desktop` row is shared by every desktop trigger and task link (L17) on the resource; a `host:` row by the automations installed on that host (§5.13.3) |
| `event_items`             | `source`, `account_id`, `item_id` TEXT (vendor id), `fields` TEXT JSON (state, assignee, substatus), `vendor_version` TEXT null (the vendor's own version of the observation, §5.7.3 item diff), `change_seq` INTEGER (local counter of changes this receiver observed; used only in receiver-scoped keys, never compared across receivers, §5.7.3), `updated_at` INTEGER                                                                                                                                                            | PK `(source, account_id, item_id)`; rows unseen for 90 days pruned                                                                                                                                             |
| `event_keys`              | `source` TEXT, `account_id` TEXT, `dedup_key` TEXT, `event_id` TEXT (`evt_`; null for a delivery reservation `dlv:<delivery id>`, §4.3), `via` TEXT `poll·webhook·stream`, `seen_at` INTEGER; no key of another receiver is ever copied or merged into this table (§5.13.3)                                                                                                                                                                                                                                                          | PK `(source, account_id, dedup_key)`; kept 30 days (longer than any vendor's retry window); `dlv:` reservations of schemes without a signed timestamp 90 days (§4.3)                                           |
| `automation_handled_keys` | `automation_id` FK CASCADE, `form` TEXT `key·value`, `dedup_key` TEXT (`key`: a shared dedup key of §5.7.3; `value`: `<source>:<account>:<item id>:<field>:<sha256 of toValue>`), `host_id` TEXT, `at` INTEGER, `through` INTEGER (the intake's `firedThrough`): events a host already handled for an installed automation, stored from `AutomationIntakeV1` at reconcile (§5.13.3); also, on a host, the seed's keys for the automation being installed (§5.13.2). A `value` row is deleted by the event it matches (§5.7.3 step 5) | PK `(automation_id, dedup_key)`; kept 30 days                                                                                                                                                                  |
| `vendor_writes`           | `source` TEXT, `account_id` TEXT, `vendor_id` TEXT (the id the intake's envelope gives the created item: comment, message or issue id), `run_id` TEXT, `automation_id` TEXT null, `chain_depth` INTEGER, `at` INTEGER, `actor_id` TEXT null (set only on a no-id row, `vendor_id = 'actor:<step_id>'`, §5.12 "No id reported"): vendor items a run created through an integration tool (§5.12)                                                                                                                                       | PK `(source, account_id, vendor_id)`; kept 30 days                                                                                                                                                             |
| `bridge_pairings`         | `account_id` FK CASCADE, `external_user_id` TEXT, `label` TEXT ≤ 80, `is_owner` INTEGER, `paired_at` INTEGER, `paused_notice_at` INTEGER null (one notice per engagement)                                                                                                                                                                                                                                                                                                                                                            | PK `(account_id, external_user_id)`; max 20 per account                                                                                                                                                        |
| `bridge_codes`            | `account_id`, `code_hash` TEXT, `expires_at` INTEGER, `is_owner` INTEGER, `wrong_attempts` INTEGER                                                                                                                                                                                                                                                                                                                                                                                                                                   | PK `account_id` (one open code per account)                                                                                                                                                                    |
| `bridge_chats`            | `account_id`, `chat_id` TEXT, `external_user_id` TEXT (the paired sender), `conversation_id` FK CASCADE, `last_message_at` INTEGER null (the vendor's time, for WhatsApp's window), `slowdown_notice_at` INTEGER null. The messages of the rolling hour are counted from `engine_external_deliveries`                                                                                                                                                                                                                                | PK `(account_id, chat_id, external_user_id)`: one conversation per account, chat and sender (R80, §5.14)                                                                                                       |
| `bridge_drops`            | `account_id`, `chat_id` TEXT, `reason` TEXT `unpaired·kill-switch·rate·agent-archived·audience`, `dropped_count` INTEGER, `last_notice_at` INTEGER null                                                                                                                                                                                                                                                                                                                                                                              | PK `(account_id, chat_id, reason)`                                                                                                                                                                             |
| `bridge_chat_buffer`      | `account_id` FK CASCADE, `chat_id` TEXT, `message_id` TEXT (vendor id), `sender_id` TEXT, `sender_name` TEXT, `text` TEXT, `received_at` INTEGER: group messages a Telegram or WhatsApp bridge received, kept only as context for rule 3 of §5.14                                                                                                                                                                                                                                                                                    | PK `(account_id, chat_id, message_id)`; per chat the newest 20 messages and 8,000 chars, none older than 24 h; deleted with the account                                                                        |
| `bridge_settings`         | `account_id` PK FK CASCADE, `transcribe_voice` INTEGER 0 (R80; set only at `local-desktop` after the statement of L14 §5.11), `transcribe_ack_at` INTEGER null, `transcribe_model` TEXT null (the model the person agreed to; required with the switch on, R4306), `sender_hourly_limit` INTEGER 30 (1–300), `sender_queue_limit` INTEGER 5 (1–20), `template_name` and `template_language` TEXT null (both or neither, WhatsApp only, R4301)                                                                                        | one row per bridge account                                                                                                                                                                                     |
| `bridge_replies`          | `run_id` PK FK CASCADE, `account_id` FK CASCADE, `chat_id` TEXT, `external_user_id` TEXT, `reply_to` TEXT (the vendor's message id), `message_id` FK CASCADE, `state` TEXT `queued·sending·held·uncertain`, `sent_parts` INTEGER, `created_at` INTEGER: final replies that the vendor has not confirmed (R4304). It holds no text: the reply is read from its message                                                                                                                                                                | deleted once sent, a held one after 7 days; emptied by export, import and restore                                                                                                                              |
| `bridge_inbox`            | `account_id` FK CASCADE, `message_id` TEXT, `message` JSON (sender, chat, text and the vendor's file ids, never the vendor's payload), `received_at` INTEGER: messages between the vendor's delivery and the run, because a file is fetched after the vendor was answered (R4304), and `attempts` INTEGER. A pairing command never enters it                                                                                                                                                                                         | PK `(account_id, message_id)`; at most 500 per account; given up after 3 attempts or 24 h, with one inbox item; deleted once the message was delivered or dropped; emptied by export, import and restore       |
| `bridge_cursors`          | `account_id` FK CASCADE, `channel` TEXT, `position` TEXT: the Telegram offset, the newest message seen in each Discord channel, WhatsApp's business id                                                                                                                                                                                                                                                                                                                                                                               | PK `(account_id, channel)`; emptied by export, import and restore                                                                                                                                              |

The M5 intake boundary creates `bridge_chat_buffer` so the engine can enforce
per-sender isolation before the M7 transport starts delivering updates. Buffer
rows grant no authority and never count as deliveries (R742).

A `webhook_deliveries` row reserves its delivery id: it is written only for the outcomes `accepted`
and `filtered` (§4.3). Rejected, duplicate and kill-switch answers are counted in the structured log
(status code, size, automation id) and never reserve the id, so a sender's retry of a refused
delivery is judged afresh (work3#10).

`event_keys` is the single deduplication point of the integration intake on each receiver
(§5.7.3): an occurrence seen by a poll, by a webhook delivery or by a stream of that receiver maps
to one key and becomes one `integration.event_received` event. Keys are built from vendor ids and
per-change vendor records only, so a shared key is equal on every receiver, except the
receiver-scoped field-change keys of sources with no per-change record (§5.7.3 step 2), which stay
on the receiver that made them. A receiver's `event_keys` only ever holds what its own intake
observed: the row gates the event for every consumer on that receiver, so a key another receiver
handled is never written into it (automations #1). `automation_handled_keys` adds, per automation,
the events a host already ran or filtered for it while it was installed there, in key form for
shared keys and in value form for receiver-scoped ones, so the desktop never fires them again for
that automation after a hand-over, while every other trigger and task link still gets them
(§5.13.3, R82).

### 2.4 `events` (domain events)

Table in the kernel schema (L02 §2.2 lists the same columns); this document owns its contents.

| Column                                                              | Type    | Null | Notes                                                                     |
| ------------------------------------------------------------------- | ------- | ---- | ------------------------------------------------------------------------- |
| `seq`                                                               | INTEGER | no   | PK AUTOINCREMENT, global order                                            |
| `id`                                                                | TEXT    | no   | UNIQUE, `evt_`                                                            |
| `name`                                                              | TEXT    | no   | catalogue name (§2.6)                                                     |
| `v`                                                                 | INTEGER | no   | payload version                                                           |
| `at`                                                                | INTEGER | no   |                                                                           |
| `principal`                                                         | TEXT    | no   | L00 §4.2                                                                  |
| `agent_id`, `conversation_id`, `task_id`, `automation_id`, `run_id` | TEXT    | yes  | denormalised refs for indexes                                             |
| `entity_kind`, `entity_id`                                          | TEXT    | yes  | for events about other entities (`secret`, `device`, `repo`, …)           |
| `causation_id`                                                      | TEXT    | yes  | event that caused this one                                                |
| `chain_depth`                                                       | INTEGER | no   | automation chain depth (§5.12)                                            |
| `audit`                                                             | INTEGER | no   | 1 for audit events (L03)                                                  |
| `origin`                                                            | TEXT    | yes  | null = this Core; `host:<hst_id>` for events mirrored from a host (§5.13) |
| `payload`                                                           | TEXT    | no   | JSON, ≤ 16 KB, redacted (L03); larger parts go to blobs                   |

Indexes: `(name, seq)`, `(agent_id, seq)`, `(task_id, seq)`, `(entity_kind, entity_id, seq)`,
`(at)`, `(audit, at)` where `audit = 1`. Retention (L02 retention table): `audit = 0` rows 90 days or the
newest 1,000,000 rows, whichever keeps fewer; `audit = 1` rows 365 days, exempt from the row cap;
never past the slowest consumer's cursor.

### 2.5 `event_cursors`

`consumer` TEXT PK, `last_seq` INTEGER, `updated_at` INTEGER. Durable consumers: `inbox`,
`needs-you` (L25), `activity` (L10), `task-rules`, `task-dev`, `task-sync` (L17), `triggers` (this
doc). Notifications follow the rows of the inbox (R4260) and search follows the change feed (R4264).

This is the only place for consumer positions (R4104). The M7 migration moves the positions of
`inbox`, `needs-you` and `activity` from `kernel_meta`. When a row is missing, as after an import,
`triggers`, `task-rules`, `task-sync` and `inbox` start at the head of `events`, so
nothing old fires or notifies again. `needs-you`, `task-dev`, `task-runs` and `activity` rebuild their
projection and then take the head. A rebuild that fails leaves the row missing, so it is tried again
with the next event and at the next start (R4713). The lowest position is the floor of the event trim (L02 §5.7).
Every consumer therefore moves to the head when it starts, even past events it does not read
(R4135).

An event whose handler throws leaves nothing behind. Its consumer waits 1 s, whatever other events
arrive meanwhile, and tries it again, three times in all. Then the consumer passes the event over
and, when it has a projection, rebuilds it; a rebuild that fails here is tried again with the next
event. The other consumers are not held back (R4104, R4579, R4713).
A database that takes no write (`storage.disk_full`, `db.busy`) says nothing about the event: that is
no attempt, the consumer stays where it is, and the wait doubles from 1 s to 30 s until a write
succeeds. An event whose passing over cannot be written is not passed over (R5766).

An event that `triggers` keeps for later (the match waits for the answer of a call, or the facts of a
Koda event are read) stands in a list in `kernel_meta`. When it fails it is tried again after one
minute and then two, three times in all, and does not hold the others back (R4232).

### 2.6 Domain-event catalogue

This is the single list of domain-event names (R44). A producer emits only names in this table; a
consumer subscribes only to names in this table; `events.emit` refuses any other name
(`events.unknown_name`, §5.11). Names are the producer's. **Stored** says whether the event is
written to `events` (`yes`; durable consumers may read it) or only delivered on the in-process bus
after commit (`bus`; never stored, and a subscriber that missed one rebuilds from state at boot).
`audit` marks rows written with `audit = 1`. Only `yes` events may be read by a durable consumer
(§2.5). Payload fields are ids, enums and numbers; text is model output or a message key (L00
§4.5); the ref columns of §2.4 are filled whenever the event concerns that entity. "§" points to
the producer's section that defines the payload in full.

Durable consumers (§2.5): `inbox`, `needs-you` (L25), `activity` (L10),
`task-rules`, `task-dev`, `task-sync` (L17), `triggers` (this document). Other modules subscribe in
process.

Session events (`session_events`, per-session `seq`: `run.state_changed`, `step.*`, `tool.*`,
`input.*`, `message.block_*`, `computer.*`, `model.*`, …) are a separate log catalogued in L06
§3.4 and are not domain events; a name may exist in both logs with the meaning given by each owner.

| Event                              | Producer     | Stored    | Payload (besides ref columns)                                                                                                                                                                                                                                                                                                                              | Consumers                                                                           |
| ---------------------------------- | ------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `core.started`                     | L01 §3.5     | yes       | `{ coreVersion, bootMs, safeMode, previousShutdown }`                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `core.recovered_from_crash`        | L01 §3.5     | yes       | `{ lastCrashAt, previousBootStable }`                                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `core.safe_mode_entered`           | L01 §3.5     | yes audit | `{ reason }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `core.stopping`                    | L01 §3.5     | yes       | `{ reason }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `client.connected`                 | L01 §3.5     | yes       | `{ clientId, principal, kind }` (audit for remote principals)                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `client.disconnected`              | L01 §3.5     | yes       | `{ clientId, principal, kind }` (audit for remote principals)                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `power.suspended`                  | L01 §3.5     | bus       | `{ at }`                                                                                                                                                                                                                                                                                                                                                   | L18 scheduler, L24b                                                                 |
| `power.resumed`                    | L01 §3.5     | bus       | `{ at }`                                                                                                                                                                                                                                                                                                                                                   | L18 scheduler (§5.2), L24b                                                          |
| `screen.locked`                    | L01 §3.5     | bus       | `{ at }`                                                                                                                                                                                                                                                                                                                                                   | L25                                                                                 |
| `screen.unlocked`                  | L01 §3.5     | bus       | `{ at }`                                                                                                                                                                                                                                                                                                                                                   | L25                                                                                 |
| `network.changed`                  | L01 §3.5     | bus       | `{ online }`                                                                                                                                                                                                                                                                                                                                               | L22, L24, L24b                                                                      |
| `storage.migrated`                 | L02 §3       | yes       | `{ from, to, ms }`                                                                                                                                                                                                                                                                                                                                         | —                                                                                   |
| `storage.backup_created`           | L02 §3       | yes       | `{ kind, bytes }`                                                                                                                                                                                                                                                                                                                                          | —                                                                                   |
| `storage.backup_failed`            | L02 §3       | yes       | `{ code }`                                                                                                                                                                                                                                                                                                                                                 | inbox                                                                               |
| `storage.integrity_failed`         | L02 §3       | yes       | `{ check, detailKey }`                                                                                                                                                                                                                                                                                                                                     | inbox                                                                               |
| `storage.disk_low`                 | L02 §3       | yes       | `{ freeBytes }`                                                                                                                                                                                                                                                                                                                                            | inbox                                                                               |
| `storage.disk_recovered`           | L02 §3       | yes       | `{ freeBytes }`                                                                                                                                                                                                                                                                                                                                            |
| `storage.exported`                 | L02 §3       | yes audit | L02 §3                                                                                                                                                                                                                                                                                                                                                     | —                                                                                   |
| `storage.imported`                 | L02 §3       | yes audit | `{ disabledCount }`                                                                                                                                                                                                                                                                                                                                        | inbox                                                                               |
| `storage.restored`                 | L02 §3       | yes audit | `{ resetCount, devicesRevoked }` (counts of the permission rows reset, L03 §5.14 restore lifecycle, and of the devices revoked by L02 §4.4 sealing step 7)                                                                                                                                                                                                 | —                                                                                   |
| `storage.backup_deleted`           | L02 §3       | yes audit | `{ id, kind }` (L02 §3 `storage.deleteBackup`)                                                                                                                                                                                                                                                                                                             | —                                                                                   |
| `storage.wiped`                    | L02 §3       | yes audit | `{ results }` (written into the new database)                                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `secret.created`                   | L03 §3.2     | yes audit | ids, kinds, labels; never values                                                                                                                                                                                                                                                                                                                           | —                                                                                   |
| `secret.updated`                   | L03 §3.2     | yes audit | as above                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `secret.deleted`                   | L03 §3.2     | yes audit | as above                                                                                                                                                                                                                                                                                                                                                   | L04                                                                                 |
| `secret.revealed`                  | L03 §3.2     | yes audit | as above                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `secret.copied`                    | L03 §3.2     | yes audit | as above                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `secret.origin_mismatch`           | L03 §3.2     | yes audit | as above, with origins                                                                                                                                                                                                                                                                                                                                     | —                                                                                   |
| `vault.setup`                      | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `vault.unlocked`                   | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | L06 (`credentials` holds), L09 (integrity check)                                    |
| `vault.unlock_failed`              | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `vault.recovery_changed`           | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `vault.rekeyed`                    | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `vault.reset`                      | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `folder.trusted`                   | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `folder.untrusted`                 | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `secure_form.requested`            | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `secure_form.submitted`            | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `secure_form.cancelled`            | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `media.host_added`                 | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `media.host_removed`               | L03 §3.2     | yes audit | L03 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `row_mac.invalid`                  | L03 §3.2     | yes audit | `{ table, id, cause, action, found }` (L03 §5.14)                                                                                                                                                                                                                                                                                                          | inbox                                                                               |
| `guardrails.anchor_unconfirmed`    | L03 §3.2     | yes audit | `{ rows }` (covered rows wider than their defaults, L03 §5.14)                                                                                                                                                                                                                                                                                             | L09 (mode cap, `guardrails.state`)                                                  |
| `vault.host_key_mismatch`          | L03 §3.2     | yes audit | `{ hostId }` (reported by the host, L03 §5.1.1)                                                                                                                                                                                                                                                                                                            | L24b (re-push, host card)                                                           |
| `provider.credential_failed`       | L04 §3       | yes       | `{ providerId, credentialId, code }`                                                                                                                                                                                                                                                                                                                       | inbox                                                                               |
| `usage.limit_reached`              | L04 §3       | yes       | `{ providerId, credentialId, windowKey?, resetsAt? }`                                                                                                                                                                                                                                                                                                      | — (history)                                                                         |
| `provider.defaults_changed`        | L04 §3       | yes       | `{ role, fromModelId, toModelId }`                                                                                                                                                                                                                                                                                                                         | inbox                                                                               |
| `provider.connected`               | L04 §3       | bus       | `{ providerId }`                                                                                                                                                                                                                                                                                                                                           | —                                                                                   |
| `provider.disconnected`            | L04 §3       | bus       | `{ providerId }`                                                                                                                                                                                                                                                                                                                                           | L11                                                                                 |
| `provider.models_synced`           | L04 §3       | bus       | `{ providerId }`                                                                                                                                                                                                                                                                                                                                           | —                                                                                   |
| `catalogue.refreshed`              | L04 §3       | bus       | —                                                                                                                                                                                                                                                                                                                                                          | —                                                                                   |
| `price_rule.added`                 | L04 §3       | bus       | `{ priceRuleId, version }`                                                                                                                                                                                                                                                                                                                                 | —                                                                                   |
| `usage_window.updated`             | L04 §3       | bus       | `{ credentialId, windowKey, used, resetsAt }`                                                                                                                                                                                                                                                                                                              | L21 (alerts), L22                                                                   |
| `usage_window.reset`               | L04 §3       | bus       | `{ credentialId, windowKey, peakUsed }`                                                                                                                                                                                                                                                                                                                    | L06 (`usage-limit` holds), L21                                                      |
| `runtime.detected`                 | L05 §3       | yes       | L05 §3 (with `hostId`, null on this computer)                                                                                                                                                                                                                                                                                                              | L06 (`runtime-unavailable` holds)                                                   |
| `runtime.auth_changed`             | L05 §3       | yes       | `{ credentialId, signedIn }`                                                                                                                                                                                                                                                                                                                               | L06 (`runtime-unavailable` holds)                                                   |
| `runtime.killed`                   | L05 §3       | yes       | `{ sessionId, agentId, reason }`                                                                                                                                                                                                                                                                                                                           | —                                                                                   |
| `runtime.full_access_acknowledged` | L05 §3       | yes audit | `{ ackId, runtime, targetKey, rows }`                                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `runtime.full_access_revoked`      | L05 §3       | yes audit | `{ runtime, targetKey }`                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `runtime.bridge_rejected`          | L05 §3       | yes audit | `{ hostId, sessionId, count }` (rate-limited)                                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `runtime.process_started`          | L05 §3       | bus       | `{ sessionId, agentId, runtime, cwd }`                                                                                                                                                                                                                                                                                                                     | L12 (materialisation)                                                               |
| `runtime.process_exited`           | L05 §3       | bus       | `{ sessionId, agentId, code, signal }`                                                                                                                                                                                                                                                                                                                     | L06, L12                                                                            |
| `runtime.usage_reported`           | L05 §3       | bus       | L05 §3                                                                                                                                                                                                                                                                                                                                                     | L04, L21                                                                            |
| `runtime.rate_limit_reported`      | L05 §3       | bus       | L05 §3                                                                                                                                                                                                                                                                                                                                                     | L04                                                                                 |
| `run.queued`                       | L06 §3.4     | yes       | run payload ¹                                                                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `run.started`                      | L06 §3.4     | yes       | run payload ¹                                                                                                                                                                                                                                                                                                                                              | task-rules, task-dev, activity, L24b                                                |
| `run.held`                         | L06 §3.4     | yes       | run payload ¹ with `reason`                                                                                                                                                                                                                                                                                                                                | needs-you, inbox, activity                                                          |
| `run.waiting`                      | L06 §3.4     | yes       | run payload ¹ with `wait: approval·input`, `waitSeq`                                                                                                                                                                                                                                                                                                       | task-rules, needs-you, inbox, activity                                              |
| `run.resumed`                      | L06 §3.4     | yes       | run payload ¹ with `wait`, `waitSeq`                                                                                                                                                                                                                                                                                                                       | task-rules, needs-you, inbox, activity                                              |
| `run.paused`                       | L06 §3.4     | yes       | run payload ¹                                                                                                                                                                                                                                                                                                                                              | L23                                                                                 |
| `run.completed`                    | L06 §3.4     | yes       | run payload ¹                                                                                                                                                                                                                                                                                                                                              | task-rules, task-dev, inbox, needs-you, activity, triggers, L14, L23                |
| `run.failed`                       | L06 §3.4     | yes       | run payload ¹ with `error`                                                                                                                                                                                                                                                                                                                                 | task-rules, task-dev, inbox, needs-you, activity, triggers, L23                     |
| `run.cancelled`                    | L06 §3.4     | yes       | run payload ¹                                                                                                                                                                                                                                                                                                                                              | task-rules, task-dev, needs-you, activity, L03, L08, L23                            |
| `run.interrupted`                  | L06 §3.4     | yes       | run payload ¹ with `autoResume`                                                                                                                                                                                                                                                                                                                            | inbox, needs-you, L08                                                               |
| `message.deleted`                  | L06 §3.4     | yes       | `{ messageId, conversationId }`                                                                                                                                                                                                                                                                                                                            | search                                                                              |
| `conversation.created`             | L06 §3.4     | yes       | `{ conversationId, kind }`                                                                                                                                                                                                                                                                                                                                 | search                                                                              |
| `conversation.archived`            | L06 §3.4     | yes       | `{ conversationId, kind }`                                                                                                                                                                                                                                                                                                                                 | search                                                                              |
| `conversation.deleted`             | L06 §3.4     | yes       | `{ conversationId, kind }`                                                                                                                                                                                                                                                                                                                                 | search, L19                                                                         |
| `conversation.updated`             | L06 §3.4     | bus       | `{ conversationId, kind, changed: ('title' \| 'model' \| 'mode' \| 'autoCompact' \| 'archived')[] }`                                                                                                                                                                                                                                                       | L07                                                                                 |
| `context.compacted`                | L07 §3.4     | yes       | L07 §3.4                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `context.near_limit`               | L07 §3.4     | yes       | L07 §3.4                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `shell_job.started`                | L08 §3.4     | yes       | L08 §3.4                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `shell_job.exited`                 | L08 §3.4     | yes       | L08 §3.4                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `tool.definition_changed`          | L08 §3.4     | yes       | L08 §3.4                                                                                                                                                                                                                                                                                                                                                   | L07, L15                                                                            |
| `approval.requested`               | L09 §3.4     | yes       | `{ approvalId, kind, runId?, answerableBy }` (details read from L09)                                                                                                                                                                                                                                                                                       | inbox, needs-you, notifications, activity, L06, L24                                 |
| `approval.resolved`                | L09 §3.4     | yes       | `{ approvalId, kind, answer, answeredBy, resolutionReason }`                                                                                                                                                                                                                                                                                               | inbox, needs-you, activity, L06, L11, L12, L23, L24                                 |
| `approval.expired`                 | L09 §3.4     | yes       | `{ approvalId, kind, runId? }`                                                                                                                                                                                                                                                                                                                             | inbox, needs-you, activity, L06                                                     |
| `rule.created`                     | L09 §3.4     | yes       | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `rule.updated`                     | L09 §3.4     | yes       | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | inbox (a rule leaving `pending_confirmation`, L25 §4.1)                             |
| `rule.deleted`                     | L09 §3.4     | yes       | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | inbox (a rejected pending rule, L25 §4.1)                                           |
| `rule.pending_confirmation`        | L09 §3.4     | yes       | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | inbox                                                                               |
| `session.tainted`                  | L09 §3.4     | yes       | `{ sessionId, state, source }`                                                                                                                                                                                                                                                                                                                             | L23                                                                                 |
| `egress.blocked`                   | L09 §3.4     | yes       | L09 §3.4 (with `context?: 'browser'`)                                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `limit.reached`                    | L09 §3.4     | yes       | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `budget.warned`                    | L09 §3.4     | yes       | `{ budgetId, periodKey, spentMicroUsd }`                                                                                                                                                                                                                                                                                                                   | inbox                                                                               |
| `budget.exceeded`                  | L09 §3.4     | yes       | `{ budgetId, scope, agentId?, runId? }`                                                                                                                                                                                                                                                                                                                    | inbox, needs-you, L06                                                               |
| `budget.changed`                   | L09 §3.4     | yes       | `{ budgetId, scope }`                                                                                                                                                                                                                                                                                                                                      | L06 (`budget` holds)                                                                |
| `guardrails.kill_engaged`          | L09 §3.4     | yes       | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | triggers, L06, L08, L22                                                             |
| `guardrails.kill_released`         | L09 §3.4     | yes       | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | triggers, L22                                                                       |
| `guardrails.integrity_failed`      | L09 §3.4     | yes       | `{ table, rowRef, cause, action }`                                                                                                                                                                                                                                                                                                                         | inbox                                                                               |
| `guardrail.denied`                 | L09 §3.4     | yes audit | L09 §3.4                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `agent.created`                    | L10 §3.4     | yes       | `{ agentId }`                                                                                                                                                                                                                                                                                                                                              | search                                                                              |
| `agent.updated`                    | L10 §3.4     | yes       | `{ agentId, fields }`                                                                                                                                                                                                                                                                                                                                      | search, L06 (`taskLimit`), L07, L09, L14                                            |
| `agent.deleted`                    | L10 §3.4     | yes       | `{ agentId }`                                                                                                                                                                                                                                                                                                                                              | search, triggers, L09, L15, L16, L19, L20, L23                                      |
| `agent.paused`                     | L10 §3.4     | yes       | `{ agentId }`                                                                                                                                                                                                                                                                                                                                              | triggers, L06                                                                       |
| `agent.resumed`                    | L10 §3.4     | yes       | `{ agentId }`                                                                                                                                                                                                                                                                                                                                              | triggers, L06                                                                       |
| `agent.archived`                   | L10 §3.4     | yes       | `{ agentId }`                                                                                                                                                                                                                                                                                                                                              | search, triggers (§4.1)                                                             |
| `agent.unarchived`                 | L10 §3.4     | yes       | `{ agentId }`                                                                                                                                                                                                                                                                                                                                              | search, triggers (§4.1)                                                             |
| `agent.storage_status_changed`     | L10 §3.4     | yes       | `{ agentId, from, to }` (`ok·near·full`)                                                                                                                                                                                                                                                                                                                   | inbox                                                                               |
| `agent.output_dir_unavailable`     | L10 §3.4     | yes       | `{ agentId }`                                                                                                                                                                                                                                                                                                                                              | inbox                                                                               |
| `agent.instructions_changed`       | L10 §3.4     | yes       | `{ agentId, version, author }`                                                                                                                                                                                                                                                                                                                             | search, activity                                                                    |
| `agent.imported`                   | L10 §3.4     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | —                                                                                   |
| `memory.written`                   | L11 §3.5     | yes       | `{ memoryId, agentId?, scope, source, status }`                                                                                                                                                                                                                                                                                                            | activity                                                                            |
| `memory.updated`                   | L11 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | L07                                                                                 |
| `memory.deleted`                   | L11 §3.5     | bus       | `{ ids, by }`                                                                                                                                                                                                                                                                                                                                              | L07                                                                                 |
| `memory.cleared`                   | L11 §3.5     | bus       | `{ count }`                                                                                                                                                                                                                                                                                                                                                | L07                                                                                 |
| `memory.consolidated`              | L11 §3.5     | bus       | `{ merged, removed }`                                                                                                                                                                                                                                                                                                                                      | L07                                                                                 |
| `embedding.space_building`         | L11 §3.5     | bus       | `{ spaceId }`                                                                                                                                                                                                                                                                                                                                              | L13 (backfill)                                                                      |
| `embedding.space_activated`        | L11 §3.5     | bus       | `{ spaceId }`                                                                                                                                                                                                                                                                                                                                              | L13                                                                                 |
| `embedding.space_paused`           | L11 §3.5     | yes       | `{ spaceId, reason }`                                                                                                                                                                                                                                                                                                                                      | inbox, L22                                                                          |
| `skill.external_edit_detected`     | L12 §3.5     | yes       | `{ skillId, agentId?, root }`                                                                                                                                                                                                                                                                                                                              | inbox                                                                               |
| `skill.created`                    | L12 §3.5     | yes ²     | `{ skillId, agentId, version, author }`                                                                                                                                                                                                                                                                                                                    | activity (agent author), L07                                                        |
| `skill.revised`                    | L12 §3.5     | yes ²     | `{ skillId, agentId, version, author }`                                                                                                                                                                                                                                                                                                                    | activity (agent author), L07                                                        |
| `skill.moved`                      | L12 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | L07                                                                                 |
| `skill.deleted`                    | L12 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | L07                                                                                 |
| `skill.restored`                   | L12 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | L07                                                                                 |
| `skill.enabled_changed`            | L12 §3.5     | bus       | `{ skillId, agentId }`                                                                                                                                                                                                                                                                                                                                     | L07                                                                                 |
| `skill.scripts_trusted`            | L12 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | —                                                                                   |
| `skill.imported`                   | L12 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | —                                                                                   |
| `knowledge.index_failed`           | L13 §3.5     | yes       | `{ itemId, agentId, code }`                                                                                                                                                                                                                                                                                                                                | inbox                                                                               |
| `knowledge.budget_paused`          | L13 §3.5     | yes       | `{ itemId, agentId, reason }`                                                                                                                                                                                                                                                                                                                              | inbox                                                                               |
| `knowledge.added`                  | L13 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | —                                                                                   |
| `knowledge.indexed`                | L13 §3.5     | bus       | `{ itemId, docCount, chunkCount }`                                                                                                                                                                                                                                                                                                                         | —                                                                                   |
| `knowledge.synced`                 | L13 §3.5     | bus       | `{ itemId, added, changed, removed }`                                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `knowledge.removed`                | L13 §3.5     | bus       | ids                                                                                                                                                                                                                                                                                                                                                        | —                                                                                   |
| `artifact.created`                 | L14 §3.5     | yes       | `{ artifactId, agentId }`                                                                                                                                                                                                                                                                                                                                  | search                                                                              |
| `artifact.updated`                 | L14 §3.5     | yes       | `{ artifactId, agentId, version, author }`                                                                                                                                                                                                                                                                                                                 | search                                                                              |
| `artifact.moved`                   | L14 §3.5     | yes       | `{ artifactId, agentId }`                                                                                                                                                                                                                                                                                                                                  | search                                                                              |
| `artifact.restored`                | L14 §3.5     | yes       | `{ artifactId, agentId }`                                                                                                                                                                                                                                                                                                                                  | search                                                                              |
| `artifact.missing`                 | L14 §3.5     | yes       | `{ artifactId, agentId }`                                                                                                                                                                                                                                                                                                                                  | search                                                                              |
| `artifact.deleted`                 | L14 §3.5     | yes       | `{ artifactId, agentId, reason: user·purged·untracked }`                                                                                                                                                                                                                                                                                                   | search                                                                              |
| `mcp.server_failed`                | L15 §3.4     | yes       | `{ serverId, code }`                                                                                                                                                                                                                                                                                                                                       | inbox                                                                               |
| `mcp.tools_changed`                | L15 §3.4     | yes       | `{ serverId, added, changed, removed }`                                                                                                                                                                                                                                                                                                                    | inbox, L08, L16                                                                     |
| `mcp.auth_required`                | L15 §3.4     | yes       | `{ serverId?, integrationAccountId? }`                                                                                                                                                                                                                                                                                                                     | inbox, L16                                                                          |
| `mcp.server_added`                 | L15 §3.4     | bus       | `{ serverId }`                                                                                                                                                                                                                                                                                                                                             | —                                                                                   |
| `mcp.server_started`               | L15 §3.4     | bus       | `{ serverId }`                                                                                                                                                                                                                                                                                                                                             | —                                                                                   |
| `mcp.server_stopped`               | L15 §3.4     | bus       | `{ serverId }`                                                                                                                                                                                                                                                                                                                                             | —                                                                                   |
| `mcp.consent_required`             | L15 §3.4     | bus       | `{ serverId }`                                                                                                                                                                                                                                                                                                                                             | —                                                                                   |
| `mcp.auth_completed`               | L15 §3.4     | bus       | `{ serverId?, integrationAccountId? }`                                                                                                                                                                                                                                                                                                                     | L16                                                                                 |
| `mcp.elicitation_requested`        | L15 §3.4     | bus       | `{ serverId }` (the run's `run.waiting` carries the inbox item)                                                                                                                                                                                                                                                                                            | —                                                                                   |
| `mcp.runtime_installed`            | L15 §3.4     | bus       | `{ kind, version }`                                                                                                                                                                                                                                                                                                                                        | —                                                                                   |
| `mcp.runtime_failed`               | L15 §3.4     | yes       | `{ kind, code }`                                                                                                                                                                                                                                                                                                                                           | inbox                                                                               |
| `integration.account_expired`      | L16 §3.4     | yes       | `{ integrationId, accountId, reason, actor }`                                                                                                                                                                                                                                                                                                              | inbox, triggers, task-sync, L08, L13, L20                                           |
| `integration.account_error`        | L16 §3.4     | yes       | `{ integrationId, accountId, reason, actor }`                                                                                                                                                                                                                                                                                                              | inbox, triggers, task-sync, L20                                                     |
| `integration.account_connected`    | L16 §3.4     | bus       | `{ integrationId, accountId, actor }`                                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `integration.account_reconnected`  | L16 §3.4     | bus       | `{ integrationId, accountId, actor }`                                                                                                                                                                                                                                                                                                                      | L17 (§5.10.7), L18 (§4.5)                                                           |
| `integration.account_removed`      | L16 §3.4     | bus       | `{ integrationId, accountId, actor }`                                                                                                                                                                                                                                                                                                                      | L13, L15, L17 (§5.10.7), L18 (pause, §4.1), L20                                     |
| `integration.default_changed`      | L16 §3.4     | bus       | `{ integrationId, accountId, actor }`                                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `integration.grant_changed`        | L16 §3.4     | bus       | `{ integrationId, agentId, access, askFirst, replyInPlace, actor }`                                                                                                                                                                                                                                                                                        | L09, L12                                                                            |
| `integration.scopes_changed`       | L16 §3.4     | bus       | `{ integrationId, accountId, actor }`                                                                                                                                                                                                                                                                                                                      | —                                                                                   |
| `integration.host_grant_changed`   | L16 §3.4     | yes       | `{ accountId, hostId, grantId, status, actor }` (L16 §5.11)                                                                                                                                                                                                                                                                                                | L24b (owed list), inbox (`needs_reauthorize`)                                       |
| `integration.event_received`       | L18 §5.7.3   | yes       | `{ source, accountId, name, dedupKey, resource, via: poll·webhook·stream, payloadBlobId, fields, causedByRunId?, causedByAutomationId?, previousObservedAt? }` ⁴ (`causedBy*` and `chain_depth` from a `vendor_writes` row, §5.12; `previousObservedAt` = the item's `event_items.updated_at` before this diff, null when there was no row, §5.7.3 step 3) | triggers, task-sync                                                                 |
| `integration.events_failing`       | L18 §5.7.5   | yes       | `{ source, accountId, resource, path: poll·webhook, code, since }`                                                                                                                                                                                                                                                                                         | inbox                                                                               |
| `integration.events_recovered`     | L18 §5.7.5   | bus       | `{ source, accountId, resource, path }`                                                                                                                                                                                                                                                                                                                    | L22                                                                                 |
| `event_subscription.changed`       | L18 §4.5     | yes       | `{ subscriptionId, source, accountId, receiver, from, to, code? }`                                                                                                                                                                                                                                                                                         | inbox (`to = failing`), L22                                                         |
| `task.created`                     | L17 §3.5     | yes       | `{ taskId, actor }`                                                                                                                                                                                                                                                                                                                                        | search, triggers                                                                    |
| `task.updated`                     | L17 §3.5     | yes       | `{ taskId, actor }`                                                                                                                                                                                                                                                                                                                                        | search                                                                              |
| `task.status_changed`              | L17 §3.5     | yes       | `{ taskId, fromStateId, toStateId, via?, actor }`                                                                                                                                                                                                                                                                                                          | search, activity, triggers                                                          |
| `task.assigned`                    | L17 §3.5     | yes       | `{ taskId, agentId?, actor, startsRun }`                                                                                                                                                                                                                                                                                                                   | search, inbox, triggers                                                             |
| `task.commented`                   | L17 §3.5     | yes       | `{ taskId, eventId, actor, mentions[] }`                                                                                                                                                                                                                                                                                                                   | search, inbox                                                                       |
| `task.run_linked`                  | L17 §3.5     | yes       | `{ taskId, runId }`                                                                                                                                                                                                                                                                                                                                        | —                                                                                   |
| `task.routing_failed`              | L17 §3.5     | yes       | `{ taskId, runId?, reason }`                                                                                                                                                                                                                                                                                                                               | inbox                                                                               |
| `task.external_linked`             | L17 §3.5     | yes       | `{ taskId, source, externalRef, linkId? }`                                                                                                                                                                                                                                                                                                                 | search                                                                              |
| `task.sync_conflict`               | L17 §3.5     | yes       | `{ taskId, linkId, field, kept: upstream·koda }`                                                                                                                                                                                                                                                                                                           | inbox                                                                               |
| `task.push_pending`                | L17 §3.5     | yes       | `{ taskId, linkId, outboxId, field, reason: held_text·other_issue·agent_comment·send_failed }`                                                                                                                                                                                                                                                             | inbox, needs-you                                                                    |
| `task.push_resolved`               | L17 §3.5     | yes       | `{ taskId, linkId, outboxId, outcome: pushed·discarded·replaced, expired: boolean }` (`expired` only for the 30-day expiry)                                                                                                                                                                                                                                | needs-you, inbox (`expired`)                                                        |
| `task_source.changed`              | L17 §3.5     | yes       | `{ linkId, source, accountId, from, to, reason? }`                                                                                                                                                                                                                                                                                                         | inbox (`to = disconnected`), L22                                                    |
| `automation.created`               | L18 §3.4     | yes       | `{ automationId, ownerKind, author: user·agent, authorRunId? }`                                                                                                                                                                                                                                                                                            | search, inbox (`author = agent`), activity (`author = agent`)                       |
| `automation.updated`               | L18 §3.4     | yes       | `{ automationId, ownerKind, author: user·agent, authorRunId? }`                                                                                                                                                                                                                                                                                            | search, inbox (`author = agent`), activity (`author = agent`)                       |
| `automation.deleted`               | L18 §3.4     | yes       | `{ automationId, ownerKind }`                                                                                                                                                                                                                                                                                                                              | search                                                                              |
| `automation.paused`                | L18 §3.4     | yes       | `{ automationId, ownerKind, reason, pausedOn }` (`pausedOn`: `desktop` or `host:<id>`, §5.13.4)                                                                                                                                                                                                                                                            | inbox                                                                               |
| `automation.run_started`           | L18 §3.4     | yes       | `{ automationId, ownerKind, automationRunId }`                                                                                                                                                                                                                                                                                                             | —                                                                                   |
| `automation.run_finished`          | L18 §3.4     | yes       | `{ automationId, ownerKind, automationRunId, status }`                                                                                                                                                                                                                                                                                                     | inbox, activity (routines)                                                          |
| `automation.run_failed`            | L18 §3.4     | yes       | `{ automationId, ownerKind, automationRunId, code }`                                                                                                                                                                                                                                                                                                       | inbox, triggers                                                                     |
| `automation.run_skipped`           | L18 §3.4     | yes       | `{ automationId, ownerKind, automationRunId, reason, runtime?, target? }` (`runtime`, `target` only for reason `audience` from a missing external-runtime acknowledgement, L10 §5.5.1)                                                                                                                                                                     | inbox (reason `audience` with `runtime`, L25 §5.2)                                  |
| `automation.listener_failed`       | L18 §3.4     | yes       | `{ port?, code }` (`code` is a closed enum of this event, `port_in_use·port_moved`, §6, and not an error code, R4121)                                                                                                                                                                                                                                      | inbox                                                                               |
| `webhook.received`                 | L18 §3.4     | yes       | `{ automationId, deliveryId, size }`                                                                                                                                                                                                                                                                                                                       | — (history only; §4.3 step 11 queues the run in the listener's own transaction)     |
| `automation.host_runs_synced`      | L18 §5.13.4  | yes       | `{ hostId, automationIds, runCount, oldCount }` (`oldCount` = runs older than 7 days delivered to history only)                                                                                                                                                                                                                                            | L22, inbox (`oldCount > 0`)                                                         |
| `bridge.message_dropped`           | L18 §3.4     | yes       | `{ accountId, chatId, reason: unpaired·kill-switch·rate·agent-archived·audience, count, agentId?, runtime?, target? }` (the last three only for an `audience` drop from a missing external-runtime acknowledgement, L10 §5.5.1)                                                                                                                            | inbox (reason `audience` with `runtime`, L25 §5.2)                                  |
| `worker.started`                   | L19 §3.4     | yes       | `{ workerId, runId, rootRunId, depth, agentId?, detached? }` (`detached`: a replayed host delegation, L19 §5.4)                                                                                                                                                                                                                                            | —                                                                                   |
| `worker.finished`                  | L19 §3.4     | yes       | as above                                                                                                                                                                                                                                                                                                                                                   | inbox (`detached`)                                                                  |
| `worker.deferred_waiting`          | L19 §3.4     | yes       | `{ hostId, callId, rootRunId, agentId?, recordedAt }` (a deferred `delegate` too old to start by itself)                                                                                                                                                                                                                                                   | inbox                                                                               |
| `worker.failed`                    | L19 §3.4     | yes       | as above                                                                                                                                                                                                                                                                                                                                                   | inbox (depth 1)                                                                     |
| `worker.cancelled`                 | L19 §3.4     | yes       | as above                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `channel.member_added`             | L19 §3.4     | yes       | `{ conversationId, agentId }`                                                                                                                                                                                                                                                                                                                              | search                                                                              |
| `channel.member_removed`           | L19 §3.4     | yes       | `{ conversationId, agentId }`                                                                                                                                                                                                                                                                                                                              | search                                                                              |
| `channel.lead_changed`             | L19 §3.4     | yes       | `{ conversationId, agentId }`                                                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `repo.added`                       | L20 §3.6     | yes       | `{ repoId }`                                                                                                                                                                                                                                                                                                                                               | search                                                                              |
| `repo.trusted`                     | L20 §3.6     | bus       | `{ repoId }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `repo.removed`                     | L20 §3.6     | yes       | `{ repoId }`                                                                                                                                                                                                                                                                                                                                               | search, L15                                                                         |
| `worktree.created`                 | L20 §3.6     | bus       | `{ repoId, worktreeId }`                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `worktree.removed`                 | L20 §3.6     | bus       | `{ repoId, worktreeId }`                                                                                                                                                                                                                                                                                                                                   | L06 (worktree release)                                                              |
| `worktree.setup_failed`            | L20 §3.6     | yes       | `{ repoId, worktreeId }`                                                                                                                                                                                                                                                                                                                                   | inbox                                                                               |
| `worktree.cleanup_scheduled`       | L20 §3.6     | yes       | `{ repoId, worktreeId }`                                                                                                                                                                                                                                                                                                                                   | inbox                                                                               |
| `worktree.head_changed`            | L20 §3.6     | bus       | `{ worktreeId, head }`                                                                                                                                                                                                                                                                                                                                     | L22                                                                                 |
| `git.branch_created`               | L20 §3.6     | yes       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | task-dev, task-rules                                                                |
| `commit.created`                   | L20 §3.6     | bus       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | —                                                                                   |
| `branch.pushed`                    | L20 §3.6     | bus       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | —                                                                                   |
| `pr.opened`                        | L20 §3.6     | yes       | forge payload ³ with `draft`, `additions`, `deletions`                                                                                                                                                                                                                                                                                                     | task-dev, task-rules, triggers, search                                              |
| `pr.ready_for_review`              | L20 §3.6     | yes       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | task-dev, task-rules, search                                                        |
| `pr.review_requested`              | L20 §3.6     | yes       | forge payload ³ with `reviewer`                                                                                                                                                                                                                                                                                                                            | task-dev, task-rules, triggers, inbox                                               |
| `pr.review_submitted`              | L20 §3.6     | yes       | forge payload ³ with `state: approved·changes_requested·commented`, `reviewDecision`, `reviewId`, `reviewer`                                                                                                                                                                                                                                               | task-dev, task-rules, inbox (`changes_requested`)                                   |
| `pr.updated`                       | L20 §3.6     | yes       | forge payload ³ with `additions`, `deletions` (head SHA, title, base or draft flag changed)                                                                                                                                                                                                                                                                | task-dev, task-rules (`draft`), search                                              |
| `pr.merged`                        | L20 §3.6     | yes       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | task-dev, task-rules, triggers, inbox, search                                       |
| `pr.closed`                        | L20 §3.6     | yes       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | task-dev, task-rules, search                                                        |
| `checks.updated`                   | L20 §3.6     | bus       | forge payload ³ with `state: pending·running·passing·failing`                                                                                                                                                                                                                                                                                              | L17 (live `pr_checks`), L22                                                         |
| `checks.completed`                 | L20 §3.6     | yes       | forge payload ³ with `state: passing·failing`                                                                                                                                                                                                                                                                                                              | task-dev, task-rules, L22                                                           |
| `pipeline.failed`                  | L20 §3.6     | yes       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | triggers                                                                            |
| `issue.opened`                     | L20 §3.6     | yes       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | triggers                                                                            |
| `issue.updated`                    | L20 §3.6     | yes       | forge payload ³ (state, labels or assignees changed)                                                                                                                                                                                                                                                                                                       | task-dev, triggers (`issues.closed`)                                                |
| `issue.assigned`                   | L20 §3.6     | bus       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | —                                                                                   |
| `release.published`                | L20 §3.6     | yes       | forge payload ³                                                                                                                                                                                                                                                                                                                                            | triggers                                                                            |
| `terminal.opened`                  | L20 §3.6     | bus       | `{ terminalId }`                                                                                                                                                                                                                                                                                                                                           | —                                                                                   |
| `terminal.exited`                  | L20 §3.6     | bus       | `{ terminalId, state }` (exit code)                                                                                                                                                                                                                                                                                                                        | L22                                                                                 |
| `terminal.closed`                  | L20 §3.6     | bus       | `{ terminalId }`                                                                                                                                                                                                                                                                                                                                           | —                                                                                   |
| `ports.changed`                    | L20 §3.6     | bus       | `{ worktreeId?, hostId?, ports[] }`                                                                                                                                                                                                                                                                                                                        | L22                                                                                 |
| `usage_alert.triggered`            | L21 §3       | yes       | `{ providerId, credentialId, windowKey, used, threshold }`                                                                                                                                                                                                                                                                                                 | inbox                                                                               |
| `usage.recorded`                   | L21 §3       | bus       | `{ usageEventId, runId?, rootRunId?, agentId?, billedMicro, equivalentMicro }`                                                                                                                                                                                                                                                                             | L07, L09, L10, L22                                                                  |
| `usage.mirror_flagged`             | L21 §5.12    | yes       | `{ hostId, runId, usageEventId, reason: model_not_in_bundle·cost_mismatch }`                                                                                                                                                                                                                                                                               | inbox                                                                               |
| `sync_job.changed`                 | each owner   | bus       | `{ id }` (row owners: L04, L13, L17, L18, L20, L24b; L22 §2.1)                                                                                                                                                                                                                                                                                             | L22                                                                                 |
| `computer.session_started`         | L23 §3.3     | yes       | L23 §3.3                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `computer.session_ended`           | L23 §3.3     | yes       | L23 §3.3                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `computer.takeover_requested`      | L23 §3.3     | yes       | L23 §3.3                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `computer.takeover_ended`          | L23 §3.3     | yes       | L23 §3.3                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `computer.permission_missing`      | L23 §3.3     | yes       | `{ permission, state: missing·stale }` (`stale`: granted but failing after an update, edge3#22)                                                                                                                                                                                                                                                            | inbox                                                                               |
| `computer.user_input_detected`     | L23 §3.3     | yes       | L23 §3.3                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `browser.profile_changed`          | L23 §3.3     | yes       | L23 §3.3                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.server_started`            | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.server_stopped`            | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.pairing_started`           | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.pairing_claimed`           | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.device_paired`             | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.device_renewed`            | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.device_expired`            | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.device_revoked`            | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.handshake_failed`          | L24 §3.2     | yes audit | `{ source, reason }`                                                                                                                                                                                                                                                                                                                                       | —                                                                                   |
| `remote.connection_opened`         | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.connection_closed`         | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.push_sent`                 | L24 §3.2     | yes audit | L24 §3.2                                                                                                                                                                                                                                                                                                                                                   | —                                                                                   |
| `remote.webauthn_registered`       | L24 §3.2     | yes audit | `{ deviceId, via: pairing·desktop }` (R53)                                                                                                                                                                                                                                                                                                                 | —                                                                                   |
| `remote.webauthn_cleared`          | L24 §3.2     | yes audit | `{ deviceId }` (desktop only; also turns `confirm_on_device` off, edge3#19)                                                                                                                                                                                                                                                                                | —                                                                                   |
| `host.created`                     | L24b §3.3    | yes       | `{ hostId }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `host.updated`                     | L24b §3.3    | yes       | `{ hostId }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `host.archived`                    | L24b §3.3    | yes       | `{ hostId, cleanup: done·pending }`                                                                                                                                                                                                                                                                                                                        | inbox (`pending`: owed cleanup, L25)                                                |
| `host.status_changed`              | L24b §3.3    | yes       | `{ hostId, from, to: online·connecting·offline }`                                                                                                                                                                                                                                                                                                          | L06 (`offline` holds), L15, L18, L20, L22, inbox (L25 §5.2 `host_autonomy_resumed`) |
| `host.connected`                   | L24b §3.3    | yes       | `{ hostId }`                                                                                                                                                                                                                                                                                                                                               | L15, L20                                                                            |
| `host.disconnected`                | L24b §3.3    | yes       | `{ hostId, reason }`                                                                                                                                                                                                                                                                                                                                       | inbox, L15, L20                                                                     |
| `host.needs_user`                  | L24b §3.3    | yes       | L24b §3.3                                                                                                                                                                                                                                                                                                                                                  | —                                                                                   |
| `host.key_trusted`                 | L24b §3.3    | yes       | `{ hostId }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `host.key_mismatch`                | L24b §3.3    | yes       | `{ hostId }`                                                                                                                                                                                                                                                                                                                                               | inbox                                                                               |
| `host.core_installed`              | L24b §3.3    | yes       | `{ hostId }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `host.core_updated`                | L24b §3.3    | yes       | `{ hostId }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `host.exec`                        | L24b §3.3    | yes audit | L24b §7                                                                                                                                                                                                                                                                                                                                                    | —                                                                                   |
| `host.home_denied`                 | L24b §3.3    | yes       | L24b §3.3                                                                                                                                                                                                                                                                                                                                                  | —                                                                                   |
| `host.forward_opened`              | L24b §3.3    | yes       | L24b §3.3                                                                                                                                                                                                                                                                                                                                                  | —                                                                                   |
| `host.forward_closed`              | L24b §3.3    | yes       | L24b §3.3                                                                                                                                                                                                                                                                                                                                                  | —                                                                                   |
| `host.mirror_state_changed`        | L24b §3.3    | yes       | `{ sessionId, from, to, reason? }` (`reason` on `detached`, e.g. a foreign id in a page, edge3#5)                                                                                                                                                                                                                                                          | inbox (`to = detached`)                                                             |
| `host.autonomy_changed`            | L24b §3.3    | yes audit | `{ hostId, enabled, bootService }`                                                                                                                                                                                                                                                                                                                         | L18 (§4.4), L22                                                                     |
| `host.automation_install_changed`  | L24b §4.8    | yes       | `{ hostId, automationId, from, to, waiting?, lost? }` (derived `state` of L24b §4.8: `installing·installed·uninstall_owed·desktop`; emitted on every change, once with `waiting` after a day, and with `lost` when the host does not know an install that it had)                                                                                          | L18 (§4.4), L22, inbox (`uninstall_owed` or `installing` > 24 h)                    |
| `host.deferred_needs_user`         | L24b §5.19   | yes       | `{ hostId, callId, service, runId, code }` (a deferred home write that failed or was denied on replay, R77)                                                                                                                                                                                                                                                | inbox, needs-you                                                                    |
| `host.deferred_resolved`           | L24b §5.19   | yes       | `{ hostId, callId, outcome: applied·discarded }` (`hosts.resolveDeferred` answered)                                                                                                                                                                                                                                                                        | inbox, needs-you                                                                    |
| `host.link_auth_failed`            | L24b §3.3    | yes audit | `{ hostId, side: desktop·host }` (a listener failed the link challenge)                                                                                                                                                                                                                                                                                    | —                                                                                   |
| `host.abandoned`                   | L24b §5.23   | yes audit | `{ hostId, revoked, manual }`                                                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `host.vault_orphan_deleted`        | L24b §5.33.8 | yes       | `{ hostId, at }`                                                                                                                                                                                                                                                                                                                                           | inbox                                                                               |
| `host.vault_used`                  | L24b §3.3    | yes audit | `{ hostId, runId, automationId, refs }` (a run opened entries of the host's vault, L03 §5.1.1)                                                                                                                                                                                                                                                             | —                                                                                   |
| `host.runtime_installed`           | L24b §5.34   | bus       | `{ hostId, kind, version }`                                                                                                                                                                                                                                                                                                                                | L22                                                                                 |
| `host.platform_detected`           | L24b §5.29   | bus       | `{ hostId, platform, driver, windowsTier? }`                                                                                                                                                                                                                                                                                                               | L22                                                                                 |
| `inbox.item_created`               | L25 §3.4     | bus       | `{ itemId, kind }`                                                                                                                                                                                                                                                                                                                                         | L24 (escalation)                                                                    |
| `inbox.changed`                    | L25 §3.4     | bus       | `{ unread }`                                                                                                                                                                                                                                                                                                                                               | —                                                                                   |
| `needs_you.changed`                | L25 §3.4     | bus       | `{ count }`                                                                                                                                                                                                                                                                                                                                                | L22, L24, L25 (badge)                                                               |
| `settings.changed`                 | L26 §3       | bus       | `{ key, scope, principal }`                                                                                                                                                                                                                                                                                                                                | L09, L21, L24                                                                       |
| `profile.changed`                  | L26 §3       | bus       | — (change-feed topic `profile`)                                                                                                                                                                                                                                                                                                                            | —                                                                                   |
| `onboarding.completed`             | L26 §3       | bus       | `{ skipped }`                                                                                                                                                                                                                                                                                                                                              | —                                                                                   |
| `perf.budget_exceeded`             | L27 §3       | bus       | `{ metric, valueMs, budgetMs }`                                                                                                                                                                                                                                                                                                                            | — (local log)                                                                       |
| `update.available`                 | L29 §3       | bus       | L29 §3 (relayed from main)                                                                                                                                                                                                                                                                                                                                 | —                                                                                   |
| `update.downloaded`                | L29 §3       | bus       | L29 §3 (relayed from main)                                                                                                                                                                                                                                                                                                                                 | —                                                                                   |
| `update.failed`                    | L29 §3       | bus       | L29 §3 (relayed from main)                                                                                                                                                                                                                                                                                                                                 | —                                                                                   |
| `app.started`                      | L29 §3       | bus       | `{ version, previousVersion? }`                                                                                                                                                                                                                                                                                                                            | L25 ("What's new" toast after an update)                                            |

¹ Run payload: `{ runId, sessionId, trigger, parentRunId?, rootRunId?, reason?, wait?, waitSeq?,
autoResume?, error? }` (L06 §3.4).
² Stored when `author = agent`; for every other author the event is bus-only (L12 §3.5).
The author is mandatory and only a global skill may omit the agent identifier. Producers call
`publishEvent` inside the owner transaction. It validates the payload before writing a row or
registering an after-commit notification. The bus refuses durable payloads. Include `sessionId`
in the compacted domain payload, `agentId` for memory clears, consolidations and knowledge changes,
and `by: user | agent | system` for memory deletion. A rollback publishes nothing.
The M6 runtime report events carry the session, agent and credential IDs with the typed
L05 usage or rate-limit report. Detection events use a null host for the current machine.
No terminal input, output, process arguments or credentials are terminal event fields.
A terminal exit status may be null after a crash.

³ Forge payload: `{ repoId, number?, branch?, headSha?, state?, draft?, reviewDecision?,
worktreeId?, agentId?, createdByKoda, authorLogin? }` plus the dedup key (L20 §3.6).
⁴ `fields` are the filter aliases of the event (§5.7.4), ids, enums and short strings ≤ 200 chars
each; every other part of the vendor payload, including all text, is in the blob. Nothing in it is
an instruction (§5.9).

**Automation run outcomes.** Each terminal automation run emits exactly one of:
`automation.run_finished` for `success` and `skipped` (`no-update`); `automation.run_failed` for
`failed` (timeout and stall included); `automation.run_skipped` for every other skip reason (one per
row, a collapsed summary row once). A `cancelled` run emits none beyond the L06 `run.cancelled`. So a
failed run raises one inbox `failed` item, from `automation.run_failed`.

**Retired names.** A document that still uses a name on the left switches to the right:

| Used                                                                          | Canonical                                                                      |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `approval.answered`                                                           | `approval.resolved`                                                            |
| `knowledge.failed`                                                            | `knowledge.index_failed`                                                       |
| `usage_window.threshold_crossed`                                              | `usage_alert.triggered` (L21 evaluates its rules on `usage_window.updated`)    |
| `routine.ran`                                                                 | `automation.run_finished` with `ownerKind = 'agent'`                           |
| `run.ended`, `run.stopped`                                                    | `run.completed` / `run.failed` / `run.cancelled`                               |
| `runtime.exited`                                                              | `runtime.process_exited`                                                       |
| `session.started` / `session.ended`                                           | `runtime.process_started` / `runtime.process_exited`                           |
| `provider.auth_failed`                                                        | `provider.credential_failed` (`provider.auth_failed` stays an error code)      |
| `providers.defaults_changed`                                                  | `provider.defaults_changed`                                                    |
| `provider.usage_reset`                                                        | `usage_window.reset`                                                           |
| `integration.account_errored`                                                 | `integration.account_error`                                                    |
| `integration.grants_changed`                                                  | `integration.grant_changed`                                                    |
| `host.offline`, `host.online` (as events; `host.offline` stays an error code) | `host.status_changed` with `to = 'offline'` / `'online'`                       |
| `mcp.server_changed`                                                          | `mcp.tools_changed`                                                            |
| `settings.kill_switch`                                                        | `guardrails.kill_engaged`                                                      |
| `job.started`, `job.exited`                                                   | `shell_job.started`, `shell_job.exited` (R4)                                   |
| `tool.completed`                                                              | session event `tool.finished` (L08); not a domain event                        |
| `branch.created`, `pull.*`, `pull.draft`, `pull.ready`                        | `git.branch_created`, `pr.*`, `pr.updated` (draft flag), `pr.ready_for_review` |
| `pull.changes_requested`, `pull.approved`                                     | `pr.review_submitted` with `state`                                             |
| `checks.passed`, `checks.failed`                                              | `checks.completed` with `state`                                                |
| `pipeline.finished`                                                           | `pipeline.failed`                                                              |
| `issue.closed`, `issue.reopened`                                              | `issue.updated` with the new state                                             |
| `remote.auth_failed`                                                          | `remote.handshake_failed`                                                      |
| `remote.device_suspended`                                                     | `remote.device_expired` / `remote.device_revoked`                              |
| automation pause value `target-missing`                                       | `agent-missing`                                                                |
| `runNow` error `automation.disabled_agent` for an archived agent              | `agent.archived` (L10; `automation.disabled_agent` stays for a paused agent)   |
| `webhook_deliveries.outcome` `duplicate`, `rejected`, `killed`                | not stored; structured log only (§2.3)                                         |

## 3. Contract

Principal rules: R = `remote-allowed`, A = `remote-with-approval`, L = `local-only`.

### 3.1 Queries

| Name                          | Input                                                           | Output                                                                                                                                                                                                                                                                                             | Rule |
| ----------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `automations.list`            | `{ tab?: all·scheduled·event·paused, cursor?, limit? (≤ 200) }` | page of `Automation`, each with at most its 10 newest runs and a capped summary. A page closes before 512 KiB, and `automations.runs` has the history (R4109)                                                                                                                                      | R    |
| `automations.get`             | `{ id }`                                                        | `Automation` + `{ webhook?, pausedReason?, schedule? }`                                                                                                                                                                                                                                            | R    |
| `automations.runs`            | `{ id, cursor?, limit? (≤ 100) }`                               | page of `AutomationRun`                                                                                                                                                                                                                                                                            | R    |
| `automations.overview`        | `{}`                                                            | `{ active, runsThisWeek, successRate?, missedWhileOff }`                                                                                                                                                                                                                                           | R    |
| `automations.upcoming`        | `{ count? (1–20, default 5) }`                                  | `{ automationId, at }[]`                                                                                                                                                                                                                                                                           | R    |
| `automations.eventCatalog`    | `{}`                                                            | `{ source, accountIds, paths: { poll, webhook }, needs?, events: { name, fields[], scope }[] }[]` (every source of §5.7.1 plus `koda`; `needs` names what is missing: `account`, `api-credential`, `reachable-address`)                                                                            | R    |
| `eventSubscriptions.list`     | `{ accountId? }`                                                | `{ id, source, accountId, resource, state, registration, url, scheme, lastDeliveryAt, lastError, usedBy: { automationIds, taskLinkIds } }[]`                                                                                                                                                       | R    |
| `automations.previewSchedule` | `{ cron, tz, count? (≤ 10) }`                                   | `{ next: iso[], valid }`                                                                                                                                                                                                                                                                           | R    |
| `routines.list`               | `{ agentId }`                                                   | `Routine[]`                                                                                                                                                                                                                                                                                        | R    |
| `bridge.pairings`             | `{ accountId }`                                                 | `{ pairings: { externalUserId, label, isOwner, pairedAt }[], dropped, settings, state, readsGroupMessages }`: `dropped` counts by reason; `state` is `off·connecting·online·conflict·no-address·failed` and `readsGroupMessages` is a boolean or null, both as the transport last saw them (R4301) | R    |

`AutomationRun` maps: `status` from §4.2 (with `queued` and `cancelled` added to the union;
`prechecking` stays in storage and is shown as `queued`, R4106), `durationSeconds` = `ended_at −
started_at` (live for running), `tokens`, `billedUsd` and `equivalentUsd` from `usage.costOf({
automationRunId })` (L21, in M7 its internal `UsageReader`, R4124; micro-USD ÷ 1,000,000, null rule
of L21 §5.3; no field carries their sum), `summary` from the run or the skip reason key. The run row
shows `billedUsd`; the run detail adds "≈ $x at API prices" from `equivalentUsd` (work3#2).
`Automation` and `Routine` carry `author: 'user' | 'agent'` and, for an agent-written routine,
`authorRunId` (§5.15). `webhook` = `{ url, reachability: 'local'·'tunnel'·'relay'·'host', scheme }`;
the secret is not included. An event `Automation` also carries `eventDelivery: { mode, active:
'poll'·'webhook'·'stream', latencyKey, pollSeconds? }` (the path in use now, the key of its usual
delay, and the pace of the polls, §5.7.1). It is absent while nothing brings the events, such as
without a connected account or without the API key a source needs; `pollSeconds` is absent for the
other paths and where a host polls at its own pace. The `automations` topic of the change feed tells
when the path changes (R4290). When `hostId` is set it carries `hostInstall: { state, revInstalled, revWanted, desktopFires,
lastHostRunAt, desired: 'installed'·'paused'·'removed', desiredReason?, observed?, controlOwed,
leaseEndsAt? }` (`leaseEndsAt` from L24b's `leaseUntil`) (from L24b's `host_installs` row, the last
reconcile and the newest synced run; `controlOwed` = the desktop's desired state has not reached the
host yet, §5.13.4).

`runsOnHost` is no longer set through `automations.update`: `installOnHost` and `uninstallFromHost`
set it and drive L24b §4.8 (§4.4).

### 3.2 Commands

| Name                                     | Input                                                                                                                                                                                                                                                                                              | Rule                                                                                                                                                                           | Errors                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `automations.create` / `routines.create` | the draft: name, description, agentId, prompt, trigger `{ kind, cron, tz, missed, catchUpMax, overlap, source, accountId, event, scope, delivery, filter, scheme, payloadIsRequest }`, destination, modelId, maxRunSeconds, skipIfUnchanged, hostId?, precheck?                                    | R; `accessFor` (L01 §3.2): L when `payloadIsRequest` or `confirmAuthor` is set, or the input carries `precheck` (precheck argv is user-authored at the desktop only, §5.9, §7) | `automation.invalid_cron`, `automation.invalid_tz`, `automation.unknown_event`, `automation.invalid_filter`, `automation.limit_reached`, `automation.max_time_range`, `automation.precheck_invalid` (`skipIfUnchanged` without a precheck, §4.2), `rpc.forbidden` (`payloadIsRequest` or `precheck` from a device) |
| `automations.update` / `routines.update` | `{ id, patch }`; the patch may also carry `resetHandoff: true` (§5.8) and, for routines, `confirmAuthor: true` (§5.15)                                                                                                                                                                             | R; `accessFor` (L01 §3.2): L when `payloadIsRequest` or `confirmAuthor` is set, or the patch carries `precheck`                                                                | same; `rpc.forbidden` (`confirmAuthor` or `precheck` from a device)                                                                                                                                                                                                                                                |
| `automations.setEnabled`                 | `{ id, enabled }`; for an automation installed on a host it sets the desired state that reconciles with the host (§5.13.4) and returns `{ controlOwed }`                                                                                                                                           | R; `accessFor` (L01 §3.2): L when `enabled = true` and the stored row is paused (`import`) (§4.1)                                                                              | `automation.agent_missing`, `agent.archived`, `automation.needs_confirmation`, `integrations.account_expired`, `secret.not_found` (webhook secret unreadable), `rpc.forbidden` (enabling an `import`-paused row from a device)                                                                                     |
| `automations.duplicate`                  | `{ id, name }` (copy is disabled, new webhook token and secret)                                                                                                                                                                                                                                    | R                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                    |
| `automations.delete` / `routines.delete` | `{ id }`                                                                                                                                                                                                                                                                                           | A                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                    |
| `automations.runNow`                     | `{ id, payload? (≤ 64 KB JSON, event/webhook only) }`; for an automation installed on a host, dispatched to that host while linked (§5.13.4)                                                                                                                                                       | A                                                                                                                                                                              | `automation.already_running`, `automation.rate_limited`, `automation.disabled_agent`, `agent.archived`, `guardrail.killed`, `host.offline` (installed on a host whose link is down, §5.13.4)                                                                                                                       |
| `automations.test`                       | `{ id }`: a run with cause `test`, destination forced to none, last stored payload or the catalogue sample                                                                                                                                                                                         | A                                                                                                                                                                              | same                                                                                                                                                                                                                                                                                                               |
| `automations.cancelRun`                  | `{ runId }`                                                                                                                                                                                                                                                                                        | R                                                                                                                                                                              | `automation.run_not_active`                                                                                                                                                                                                                                                                                        |
| `automations.setPrecheck`                | `{ id, argv: string[]·null, cwd? }`                                                                                                                                                                                                                                                                | L                                                                                                                                                                              | `automation.precheck_invalid`                                                                                                                                                                                                                                                                                      |
| `automations.revealWebhookSecret`        | `{ id }` → `{ secret }`                                                                                                                                                                                                                                                                            | L                                                                                                                                                                              | per L03 reveal rules                                                                                                                                                                                                                                                                                               |
| `automations.rotateWebhookSecret`        | `{ id }`. The old secret stops verifying at once, and the dialog says that the sender must be updated (R4134)                                                                                                                                                                                      | L                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                    |
| `automations.setWebhookSecret`           | `{ id, secretFormId, scheme }` (the sender's own secret, 16–256 chars, entered in a Secure Form, L03)                                                                                                                                                                                              | L                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                    |
| `automations.sendTestDelivery`           | `{ id }` → `{ status, step?, matched }`: signs a sample body and posts it to the address of the bound socket. The listener runs steps 1–10 of §4.3 for a delivery id held in memory, writes no row and starts no run (R4112)                                                                       | L                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                    |
| `eventSubscriptions.register`            | `{ source, accountId, resource, registration: 'koda' \| 'manual' }` → subscription; `koda` creates the vendor webhook through its API (§5.16), `manual` returns the URL and the secret-entry form for the user to paste into the vendor                                                            | A                                                                                                                                                                              | `automation.no_reachable_address`, `integrations.scope_missing`, `integrations.api_credential_required`, vendor errors mapped by L16                                                                                                                                                                               |
| `eventSubscriptions.setSecret`           | `{ id, secretFormId }` (the vendor's signing secret when the vendor generates it, 16–256 chars, Secure Form, L03)                                                                                                                                                                                  | L                                                                                                                                                                              | `automation.subscription_not_found`                                                                                                                                                                                                                                                                                |
| `eventSubscriptions.verify`              | `{ id }`: asks the vendor for a test delivery where its API offers one (§5.16), else waits up to 10 min for the first signed delivery                                                                                                                                                              | R                                                                                                                                                                              | `automation.subscription_unverified`                                                                                                                                                                                                                                                                               |
| `eventSubscriptions.remove`              | `{ id }`: deletes the vendor webhook when Koda registered it; triggers fall back to polling                                                                                                                                                                                                        | A                                                                                                                                                                              |                                                                                                                                                                                                                                                                                                                    |
| `automations.hostCopies`                 | query `{ id, hostId }` → what the host would get, before the person says yes (§5.13.6): `{ refusal?, memory: { entries, bytes }, knowledge: { itemId, name, bytes, onHosts }[], accounts: { integrationId, accountId, label, way }[], servers: string[], models: modelId[] }`. It sends nothing    | L                                                                                                                                                                              | `automation.host_not_autonomous`                                                                                                                                                                                                                                                                                   |
| `automations.installOnHost`              | `{ id, hostId, copyKnowledge?: boolean }` (sets `runs_on_host`; creates L24b's `host_installs` row, §4.4; the lease is the host's, L24b `autonomy_max_offline_days`)                                                                                                                               | L                                                                                                                                                                              | `automation.host_not_autonomous`, `automation.not_installable` (`params.reason`, §5.13.1), `host.offline`                                                                                                                                                                                                          |
| `automations.uninstallFromHost`          | `{ id }` (clears `runs_on_host`; sets the install's `desired = 'removed'` (L24b §4.8; `uninstall_owed` until the host acknowledges that generation); "Take over now" is L24b's `hosts.takeOverAutomation`)                                                                                         | L                                                                                                                                                                              | `automation.not_installed`                                                                                                                                                                                                                                                                                         |
| `bridge.startPairing`                    | `{ accountId, isOwner }` → `{ code, expiresAt, hint?: 'audience' }` (`hint` when `isOwner = false` and the bound agent's audience is not `anyone`: such a sender's messages are dropped `audience`, §5.14 rule 2)                                                                                  | L                                                                                                                                                                              | `bridge.not_a_bridge`                                                                                                                                                                                                                                                                                              |
| `bridge.unpair`                          | `{ accountId, externalUserId }`                                                                                                                                                                                                                                                                    | R                                                                                                                                                                              | `bridge.not_paired`                                                                                                                                                                                                                                                                                                |
| `bridge.setSettings`                     | `{ accountId, transcribeVoice?, acknowledge?, senderHourlyLimit?, senderQueueLimit?, whatsappTemplate? }` (turning `transcribeVoice` on needs `acknowledge: true` after the statement of L14 §5.11; `whatsappTemplate` is `{ name, language }` or null and `rpc.invalid_input` for another vendor) | L                                                                                                                                                                              | `bridge.not_a_bridge`, `bridge.transcription_unavailable`                                                                                                                                                                                                                                                          |

**Routines** (R4105). `automations.get`, `runs`, `setEnabled`, `duplicate`, `runNow`, `test`,
`setPrecheck` and the webhook commands accept an `aut_` or an `rtn_` id. `automations.list` never
returns a routine.

An unknown automation, routine or run answers `rpc.not_found`. `automations.cancelRun` of a run that
has ended keeps `automation.run_not_active` (R4123).

Device scopes (R4119): `automations.runNow`, `test` and `cancelRun` need `chat`. The first two start
unattended work, so the person at the computer says yes first (L24 §3.4, R5311). Every other R or A
command of this section needs `manage`.

### 3.3 Streams

None of its own: clients follow topics `automations` and `automation:<id>` on the change feed and
the run's session events (L06) for live output.

### 3.4 Events

Emits the L18 rows of §2.6. Consumes the whole catalogue through the `triggers` consumer, plus
`integration.account_expired`/`_error` (pause; stored), `integration.account_removed` (pause; bus,
re-checked against L16's account state at boot), `agent.deleted` (pause or delete),
`agent.archived`/`agent.unarchived` (pause and restore, §4.1), `agent.paused`/`agent.resumed`
(skip rule), `guardrails.kill_engaged`/`_released` (§5.5, §5.9), `integration.account_reconnected`
(subscriptions re-verified, §4.5), `host.autonomy_changed`, `host.automation_install_changed` and
`host.status_changed` (§4.4, R4100).

The account events are bus only, so no durable effect depends on them (R4110). L16 calls
`EventsPort.onAccountRemoving(accountId)` in the transaction that removes the account, and the
automations that use it pause (`integration`) there. Triggers and subscriptions also compare their
state with the account at boot and at every `sync_jobs` wake-up.

**Port offered.** `SearchSource.document('automation', id)` (L25 §2.1): the fields of the L25 §2.1
`automation` row (name; description and prompt; trigger label and agent name), `hidden = false`; `null` once the
automation is deleted. Routines are not indexed.

## 4. State machines

### 4.1 Automation

| State                                                                         | Event                                                                                                       | Next                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Who                         |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| —                                                                             | create                                                                                                      | enabled; `last_scheduled_at = now` in the same transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | user                        |
| enabled                                                                       | `cron` or `tz` changed                                                                                      | enabled; `last_scheduled_at = now`, `next_run_at` recomputed, same transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | user                        |
| enabled                                                                       | toggle off                                                                                                  | paused (`user`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | user (local, device)        |
| enabled                                                                       | `consecutive_failures` reaches 5 (range 2–20 via `autoPauseAfter`)                                          | paused (`failures`) + inbox `failed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | system                      |
| enabled                                                                       | a host reconcile reports the host's auto-pause of this installed automation (§5.13.4)                       | paused (`failures`, `paused_on = 'host:<id>'`) + inbox `failed`; the host's failure count is adopted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | system (host report)        |
| enabled, or paused for any reason other than `agent-archived`/`agent-missing` | an agent edits the prompt, the trigger or the filter of a routine whose trigger is event or webhook (§5.15) | paused (`needs-confirmation`), replacing the earlier reason; an existing webhook token and secret are kept, but the listener answers 404 for them until confirmed; `rev` + 1 (work5#10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | agent (routine tool)        |
| enabled                                                                       | agent deleted                                                                                               | paused (`agent-missing`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | system                      |
| enabled                                                                       | agent archived (L10 §4.1)                                                                                   | paused (`agent-archived`); an active run was already cancelled by the archive (L10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | system                      |
| paused (`agent-archived`)                                                     | agent unarchived                                                                                            | enabled as for "toggle on" below; rows paused for any other reason keep it, so each automation and routine returns to its state before the archive                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | system                      |
| paused (`needs-confirmation`)                                                 | toggle on                                                                                                   | refused `automation.needs_confirmation`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |                             |
| paused (`needs-confirmation`)                                                 | `confirmAuthor` at `local-desktop` (§5.15)                                                                  | enabled as for "toggle on"; agent provenance cleared; `handoff_after = now` (the user has just reviewed the prompt, so no earlier run seeds the next); webhook token and secret generated when none exist                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | user (local)                |
| paused (`agent-archived`)                                                     | toggle on                                                                                                   | refused `agent.archived`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |                             |
| enabled                                                                       | event account expired or disconnected                                                                       | paused (`integration`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | system                      |
| enabled                                                                       | webhook secret unreadable (L03 recovery)                                                                    | paused (`secret`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | system                      |
| enabled                                                                       | workspace import (`import.sanitize`, L02 §5.10), or a routine created by an agent import (L10 §5.9)         | paused (`import`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | system                      |
| paused (any)                                                                  | toggle on                                                                                                   | every pause cause is re-checked, whatever reason is recorded: agent present (`automation.agent_missing`) and not archived (`agent.archived`), event account connected (`integrations.account_expired`), webhook secret readable (`secret.not_found`), no unconfirmed agent edit (`automation.needs_confirmation`); the first that holds refuses with its error and becomes the recorded `paused_reason`, except that an archived agent leaves the recorded one, so unarchiving turns on only what the archive paused (R4331). When none holds: enabled; `consecutive_failures = 0`; `last_scheduled_at = now` and `next_run_at` recomputed in one transaction, so the paused period is never replayed, also after a restart | user                        |
| paused (`agent-missing`)                                                      | toggle on with no agent                                                                                     | refused `automation.agent_missing`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |                             |
| paused (`import`)                                                             | toggle on                                                                                                   | enabled as above; only from `local-desktop` (`setEnabled`'s `accessFor`, §3.2), after the editor has shown the precheck command and the "treat the payload as the request" flag that came with the imported workspace (L02 §5.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | user (local)                |
| any                                                                           | delete                                                                                                      | gone; active run cancelled; history deleted; webhook secret removed with `secrets.deleteOwned` (L03); `automation.deleted`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | user (approval when remote) |

**Installed on a host** (§5.13.4, R78). Every transition above also sets the install's desired
state (`installed` when enabled, `paused` with the pause reason, `removed` on delete), which the
desktop reconciles with the host through L24b; until the host confirms it the automation shows
`controlOwed`. A pause decided on either side wins: the desktop's pause is owed to the host, and a
host's auto-pause is adopted by the desktop (row above). Re-enabling is only the desktop's: a host
never moves a paused install back to enabled, and "toggle on" of an installed automation is the
desktop row above, owed to the host like a pause.

### 4.2 Automation run

| State                            | Event                                                                                                                                                                                                                      | Next                                                                                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —                                | trigger accepted, the agent is paused (L10)                                                                                                                                                                                | `skipped` (`agent-paused`); no L06 run is created                                                                                                                |
| —                                | trigger accepted while the kill switch is engaged (L09 §5.16)                                                                                                                                                              | `skipped` (`kill-switch`)                                                                                                                                        |
| —                                | trigger accepted for a run that would be `external` (§5.9) and L09 §5.6.1 refuses it: the agent's audience is not `anyone`, or the session's runtime rows are not covered by an `external_runtime_acks` entry (L10 §5.5.1) | `skipped` (`audience`); no L06 run is created; `automation.run_skipped` carries `runtime` and `target` in the second case                                        |
| —                                | trigger accepted                                                                                                                                                                                                           | `queued`                                                                                                                                                         |
| `queued`                         | overlap `skip` and a run is active (not for catch-up runs of one scan, §5.2)                                                                                                                                               | `skipped` (`overlap`)                                                                                                                                            |
| `queued`                         | hourly limit reached                                                                                                                                                                                                       | `skipped` (`rate-limit`), collapsed per hour (§5.10)                                                                                                             |
| `queued`                         | precheck configured                                                                                                                                                                                                        | `prechecking`                                                                                                                                                    |
| `prechecking`                    | exit 0                                                                                                                                                                                                                     | the run's `fingerprint` = sha256 of the precheck's stdout; `skipped` (`unchanged`) when `skip_if_unchanged = 1` and it equals `last_fingerprint`, else `running` |
| `prechecking`                    | exit 1                                                                                                                                                                                                                     | `skipped` (`precheck`)                                                                                                                                           |
| `prechecking`                    | other exit, timeout 60 s, spawn error                                                                                                                                                                                      | `failed` (`automation.precheck_failed`)                                                                                                                          |
| `queued`                         | no precheck                                                                                                                                                                                                                | `running`                                                                                                                                                        |
| `running`                        | L06 run `completed`, output starts with `[[no-update]]`                                                                                                                                                                    | `skipped` (`no-update`), nothing delivered                                                                                                                       |
| `running`                        | L06 run `completed`                                                                                                                                                                                                        | `success`, result delivered (§5.8)                                                                                                                               |
| `running`                        | L06 run `failed`                                                                                                                                                                                                           | `failed`                                                                                                                                                         |
| `running`                        | `active_seconds` exceeds the effective max run time (§1.1)                                                                                                                                                                 | `failed` (`automation.timeout`); the L06 run is cancelled                                                                                                        |
| `running`                        | L06 run enters `waiting_*`, `held` or `paused`                                                                                                                                                                             | `running`; the max-time clock stops; the hold or wait is shown in the run row                                                                                    |
| `running`                        | L06 run `held` for 30 min with reason `approval-expired`, or `held`/`paused` for 24 h with any other reason, or `interrupted` for 24 h (R4169)                                                                             | `failed` (`automation.stalled`); the L06 run is cancelled; counts toward auto-pause                                                                              |
| `queued`·`prechecking`·`running` | cancel by user                                                                                                                                                                                                             | `cancelled`                                                                                                                                                      |
| `queued`·`prechecking`           | the automation was turned off since the trigger was accepted (not for `manual` and `test`), or it waits for a person to review it (`needs-confirmation`, `import`) (R4640)                                                 | `cancelled`, when its turn comes                                                                                                                                 |
| `queued`·`running`               | Core restart                                                                                                                                                                                                               | resumed per L06 recovery; `prechecking` restarts the precheck                                                                                                    |

`success`, `failed`, `skipped`, `cancelled` are terminal. **Fingerprint** (automations #13): the
precheck's stdout is the only input; `skip_if_unchanged` needs a precheck (§2.1). `last_fingerprint`
is set to the run's `fingerprint` in the transaction that ends the run `success` or `skipped`
(`no-update`), never at the precheck, so a run that fails, times out or is cancelled leaves it
unchanged and the next occurrence processes the same change again. A run whose conversation is busy
after its precheck passed keeps the output and tries every 30 s: the command runs once, unless the
Core restarts meanwhile (R4712). Success resets `consecutive_failures`;
`failed` (including `timeout` and `stalled`) increments it; skips and cancels leave it. Because a
stalled run ends, a held run cannot keep an `overlap: skip` automation skipping forever, and neither can one that
recovery leaves `interrupted`.

**On a host** (R4689). An automation with `host_id` checks where it works: the command runs on that
host in the agent's folder there (L24b §5.5), under the policy of commands on that host, and
`precheck_cwd` is a path in that folder. The precheck waits for the host as the run would, and the
60 s begin when the command does. Its command is Koda's own work for the owner, so its `host.exec`
row has the principal `system`. `hostId: 'hst_local'` in a draft means this computer and is stored
as null.

### 4.3 Webhook delivery

A request with an `Origin` header or an `Upgrade` other than `h2c` is answered 404 before step 1 and
does not count in the rate, because no webhook sender is a web page (R4134). An offer of `h2c` is
ignored and the request is served over HTTP/1.1: clients that speak HTTP/2 send it with their first
request (R4701). On a host that is `quiesced` (L24b §5.22) step 8 answers 503 with
`Retry-After: 300` and writes nothing, so the sender keeps the delivery (R5166).

Checks run in order; the first failure answers. "Row" says whether a `webhook_deliveries` row is
written (§2.3); only a written row reserves the delivery id for step 7.

| Step | Check                                                                                                                          | Failure response                                                                               | Row            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | -------------- |
| 1    | method `POST`, path `/hooks/<token>` known and enabled                                                                         | 404 (same for unknown, disabled, deleted)                                                      | no             |
| 2    | per-token rate ≤ 60 requests/min (`/events/` tokens: 600, see below), checked before the body is read                          | 429 with `Retry-After`                                                                         | no             |
| 3    | `Content-Length` ≤ body limit; streamed count ≤ limit                                                                          | 413                                                                                            | no             |
| 4    | `Content-Type` `application/json` (charset utf-8)                                                                              | 415                                                                                            | no             |
| 5    | signature valid for the scheme (§5.5), constant-time compare                                                                   | 401                                                                                            | no             |
| 6    | timestamp within ±300 s (`koda`, `standard`); delivery id present where the scheme requires it                                 | 401 / 400                                                                                      | no             |
| 7    | no `accepted` or `filtered` row for this delivery id, or for the signed content of `koda` (R4643), within its retention (§2.3) | 200 `{ duplicate: true }`                                                                      | no             |
| 8    | kill switch not engaged (L09 §5.16)                                                                                            | 503 with `Retry-After: 60`; one collapsed `skipped` (`kill-switch`) run row per hour (§5.10)   | no             |
| 9    | JSON parses, depth ≤ 32                                                                                                        | 400                                                                                            | no             |
| 10   | filter matches                                                                                                                 | 202, no run                                                                                    | yes `filtered` |
| 11   | all passed                                                                                                                     | 202 `{ accepted: true, runId }` after the delivery row and queued run commit (one transaction) | yes `accepted` |

A delivery refused at steps 8 or 9 is therefore accepted when the sender retries it after the kill
switch is released or with a corrected body, and runs once; a retry of an accepted delivery is a
duplicate (work3#10).

A `webhook_deliveries` row also comes from a host: the delivery ids a host accepted or filtered
for an installed webhook automation are written on the desktop when the install returns (the
`delivery` entries of `AutomationIntakeV1`, §5.13.3), so a sender's retry of one of them to the
desktop URL afterwards answers 200 duplicate at step 7 and starts no run (automations #3).

Deliveries to an event subscription (`/events/<token>`, §5.5) pass the same steps with the
subscription's scheme, with these differences:

- Step 2 allows 600 requests a minute per token, because one subscription carries every change of
  a whole resource; each 429 answered sets `event_subscriptions.last_throttled_at` (§4.5 uses it).
- Step 7 checks a **delivery reservation**: an `event_keys` row with `dedup_key = 'dlv:<delivery
id>'` and no event, kept 30 days, 90 days for schemes without a signed timestamp (`github`,
  `gitlab`, `sentry`, `jira`, `google-channel`, and presets whose m5-verify record names none). A
  delivery id already reserved answers 200 `{ duplicate: true }`, whatever the content (automations
  #4).
- Step 8 does not apply: the kill switch never refuses an event delivery. The delivery is stored as
  below, L17's task sync proceeds, and the `triggers` consumer records the `kill-switch` skip of each
  matching trigger (§4.2, collapsed per hour, §5.10), exactly as for a polled event.
- Step 10 is replaced by "at least one enabled trigger or task link needs this event" (otherwise 202,
  only the delivery reservation stored).
- Step 11 writes the delivery reservation, then runs §5.7.3 (content `event_keys` row and
  `integration.event_received` when new), in one transaction.

### 4.4 Host installation (R62, R78)

L24b §4.8 owns the install record (`install_id`, `generation`, the desired state the desktop holds,
the observed state the host reports, owed removals and host tombstones) and its "Desktop fires"
rule (R71, R78). This engine reads only that column and never restates the states:

| L24b §4.8 `host_installs.state` (derived) / "Desktop fires"                                 | Desktop scheduler, poller, listener                                                                                     | Host                                                                    |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| no install record, or `desktop` without `forced_at` — yes                                   | fire (§5.1, §5.7)                                                                                                       | does not have it, or a tombstone for it                                 |
| `installing`, never applied (`generation_acked` NULL) — hold                                | an occurrence or event that falls due is not fired; the host fires it after confirming if §5.2 says so (`resume_after`) | fires after confirming                                                  |
| `installing` a later generation (update, pause, resume), `installed`, `uninstall_owed` — no | skip; the run is the host's                                                                                             | fires while its applied desired state is `installed` and its lease runs |
| `desktop` with `forced_at` ("Take over now", removal still owed) — yes                      | fire; a host run for the same `occurrence_key` syncs as a duplicate (§5.13.3)                                           | may fire until it reconnects and reconciles                             |

There is no separate update state: an un-applied update, pause or resume is `installing`, and the
24 h inbox item (L25) names what is waiting (L24b §4.8 ¹).

L18's inputs to the install record, each a change of the **desired state** that L24b reconciles in
both directions at reconnect step 3 (L24b §5.28) through one call: `installOnHost` (checks of
§5.13.1) creates it with `resume_after = last_scheduled_at`; an edit of a copied field (§5.13.2)
bumps `rev`; every pause and enable of §4.1 (user, `failures`, `needs-confirmation`, `integration`,
`secret`, `import`, and the agent's pause and archive, L10 §4.1) sets `paused` with its reason or
`installed`; `uninstallFromHost`, deleting the automation, the
agent's deletion, and `host.autonomy_changed` with `enabled = false` set `removed`. When the record
returns to the desktop after the host confirmed the removal, the desktop takes
`last_scheduled_at = max(desktop, host's answer)` and adopts the `AutomationIntakeV1` of §5.13.3 in
the same transaction, before it fires again; the same transaction then runs the missed-run scan of
§5.2 from that `last_scheduled_at` (automations #9).

### 4.5 Event subscription (`event_subscriptions.state`)

| State                  | Event                                                                                                                                                                                                                                                                                              | Next                                                                                                         | Who          |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------ |
| —                      | `eventSubscriptions.register`                                                                                                                                                                                                                                                                      | `pending`                                                                                                    | user         |
| `pending`              | first delivery with a valid signature, or the vendor's test delivery                                                                                                                                                                                                                               | `verified`; triggers with delivery `auto` switch to the webhook path; polling drops to `reconcile` (§5.7.2)  | system       |
| `pending`              | 10 min without a valid delivery after `verify`                                                                                                                                                                                                                                                     | `failing` (`automation.subscription_unverified`)                                                             | system       |
| `verified`             | 5 signature failures in 10 min, the vendor reports the hook disabled, or the reconcile poll finds an event the webhook never delivered (twice in 24 h; a pass whose interval contains a `last_throttled_at` of this subscription does not count, because those deliveries were answered 429, §4.3) | `failing`; triggers fall back to polling at once                                                             | system       |
| `verified`             | the reachable address changes (setting or tunnel)                                                                                                                                                                                                                                                  | `pending`; Koda-registered hooks are updated through the vendor API (§5.16), manual ones need the user       | system       |
| `failing`              | a valid delivery arrives, or `verify` succeeds                                                                                                                                                                                                                                                     | `verified`                                                                                                   | system       |
| any                    | account expired or removed                                                                                                                                                                                                                                                                         | `failing` (`integrations.account_expired`); on `integration.account_reconnected` → `pending` and re-verified | system       |
| any                    | `eventSubscriptions.remove`, or no trigger or task link needs it for 7 days                                                                                                                                                                                                                        | removed (vendor hook deleted when Koda registered it)                                                        | user, system |
| any (`host:` receiver) | the last automation installed on that host that needs it is removed and the host confirmed the removal (§5.13.3)                                                                                                                                                                                   | removed (vendor hook deleted when Koda registered it); the `desktop` row is untouched                        | system       |

Every change emits `event_subscription.changed`.

## 5. Rules and limits

### 5.1 Scheduler

Koda's own five-field parser computes occurrences over `Intl.DateTimeFormat` with the automation's
`tz` (R4107). A library that returns instants does not give the nominal local time §5.3 needs. One
timer is armed for the smallest `next_run_at`; at most one timer exists. Firing an occurrence `T`:
in one transaction, `INSERT OR IGNORE` an `automation_runs` row `(automation_id, scheduled_at = T,
local_occurrence)`, set `last_scheduled_at = T` and the next `next_run_at`; then dispatch. A crash
between commit and dispatch leaves a `queued` row that boot recovery dispatches; a crash before
commit fires `T` again (still once, by the unique keys). An occurrence never fires when `T ≤
last_scheduled_at`. Creating an automation, enabling it, and changing `cron` or `tz` set
`last_scheduled_at = now` in the same transaction, so none of them produces catch-up runs (work#5).
A change of `cron` or `tz` also clears `local_occurrence` on the earlier rows: under other fields or
in another zone the same local time is another occurrence (R4708). Cron: 5 fields, standard ranges, lists, ranges and steps; no seconds field; minimum interval 5
minutes (`*/5`); presets are the UI's (`hourly`, `daily`, `weekdays`, `weekly`, `custom`). The
desktop Core schedules, except automations installed on a host that runs on its own (§5.13, R62).

### 5.2 Missed runs

On boot, on resume from sleep, after a clock jump, and when an install record returns to the
desktop (§4.4), the scheduler lists occurrences in `(last_scheduled_at, now − 120 s]`, ignoring
those older than 7 days. Occurrences up to 120 s late are on time and fire normally.

| Policy               | Effect                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `skip`               | one summary `skipped` row (`missed`)                                                                                       |
| `run-once` (default) | the latest missed occurrence runs (cause `catch-up`, `scheduled_at` = that occurrence); the rest one summary row           |
| `catch-up(n)`        | the latest `min(n, missed)` occurrences run in order, one after another, whatever `overlap` says; the rest one summary row |

A summary row has `scheduled_at = null`, `missed_from`, `missed_to`, `missed_count` and
`trigger_ref = 'missed:<missed_to>'`, so it never collides with a run row and a repeated scan
inserts it once (work#28). The scan writes its run rows (`queued`, cause `catch-up`) and its
summary row and sets `last_scheduled_at` to the newest occurrence it listed, all in one
transaction, so a later scan never counts the same occurrences again (automations #7).

**Catch-up runs** are dispatched one after another in `scheduled_at` order, each when the previous
one of the scan is terminal; the `overlap` setting does not skip them and they do not count in the
queue depth of §5.10. The hourly limits of §5.10 still apply to each. A regular occurrence that
falls due while catch-up runs of a scan are pending or active follows `overlap` as usual (with
`skip` it is skipped `overlap`; with `queue` it waits behind them).

**Restore and import** (core3#8). The sealing step of a restore or import (L02 §4.4 owns the step)
sets every automation's `last_scheduled_at` to the sealing time, recomputes `next_run_at`, clears
every `event_polls.watermark`, `cursor`, `etag` and `last_modified`, sets every
`event_subscriptions.state` to `pending` (re-verified before use; a Koda-registered vendor hook
still points at the old address until re-registration), keeps `runs_on_host` and L24b's `host_installs` rows as
restored (L24b reconciles them with each host at its next link, so a restore never makes the
desktop fire what a host still fires), and
leaves `event_keys` in place, and drops the stored events that no automation had seen (R4326), so the first poll stores a new cursor and
fires nothing. No missed-run policy applies to the time the data was elsewhere, and no trigger the
archive's author saw already fire runs again. Non-terminal automation runs follow their L06 runs
(cancelled with `data.replaced`) to `cancelled`. L18 writes no `jobs` rows, so it adds no
non-portable job kind to L02's list.

### 5.3 DST and clock jumps

- Spring-forward gap: a wall time that does not exist fires once at the first valid instant after
  the gap (02:30 → 03:00), with `local_occurrence` = the nominal wall time.
- Fall-back repeat: schedules whose hour field is fixed carry `local_occurrence`; its UNIQUE index
  makes them fire once, at the first occurrence. Schedules with hour `*` have no
  `local_occurrence` and fire on each distinct UTC hour.
- Clock jumps: every 60 s the Core compares wall-clock and monotonic elapsed time; a difference
  over 120 s is a jump. Forward: missed-run rules apply. Backward: `last_scheduled_at` blocks
  refiring; `next_run_at` is recomputed from the new now. A `last_scheduled_at` more than a day
  ahead of the clock was written while the clock was wrong and would silence the schedule until
  then: the scan goes on from now, and the unique instant keeps what already ran from running again
  (R4710). When the clock comes to that mark after all, as on a computer that starts years behind
  until it reaches a time server, nothing up to the mark is due for any schedule. The mark is kept
  in `kernel_meta` (`automations.clockMark`), so a shutdown in between changes nothing. A mark that
  Koda worked more than a day before belonged to a clock that was ahead, and the next start forgets
  it. An automation that is turned on while the clock is before the moment it was made owes nothing up
  to that moment. The copy on a host is made at its hand-over and still owes the hours that waited for
  it, so the moment of making alone never ends what is owed (R4738). A zone change of the OS does not change
  any automation (each carries its own `tz`).

### 5.4 App closed, asleep, background

Nothing fires on the desktop while the Core is not running or the machine sleeps; missed-run rules
apply on return. Three ways keep schedules running anyway, each the user's choice:

| Way                                               | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Default |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| Launch at login + tray                            | L26 `launchAtLogin`; closing the last window keeps Koda in the tray (L01) while an enabled schedule exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | off     |
| **Wake to run** (setting `automations.wakeToRun`) | before sleeping, the Core asks main (L01 bridge `power.scheduleWake { at }`) to arm one OS wake timer for the next desktop-fired `next_run_at` within 24 h, 60 s early: Windows Task Scheduler task with "Wake the computer to run this task" for the current user (no admin); macOS `pmset schedule wake`, which only an administrator may call. Main shows no prompt and answers `permission`, so wake to run does not work on a Mac until the packaged app has a privileged helper (M10, R4270). Linux has none: a timer that wakes the machine needs `CAP_WAKE_ALARM` (R4271). A closed laptop lid, battery saver and OS policy still win; the switch says so (key `automations.wake_to_run_note`) | off     |
| Run on a host that runs on its own (R62)          | the automation fires on the host (§5.13), independent of this computer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | off     |

The wake timer is cancelled when no desktop-fired schedule is due within 24 h, when the setting is
turned off, and at uninstall (L29 removes the task or `pmset` entry). Wake events are logged with the
automation id, never with its prompt.
"Launch at login" defaults off (L26 `launchAtLogin`); saving the first enabled schedule while it is
off shows the one-time prompt of L26 §5.7. During an active run main holds
`powerSaveBlocker('prevent-app-suspension')` (L01). The Upcoming strip shows a
note under the list, with a link to Settings → Automations, when the app was not running at some
time in the last 7 days that had a scheduled occurrence (`missedWhileOff` of `automations.overview`:
a run of cause `catch-up`, or a row that was skipped as `missed`).

### 5.5 Webhook listener

A separate HTTP/1.1 server in the Core, not the remote API server (L24): bound to `127.0.0.1`, port
from setting `automations.webhookPort`, off until the first webhook automation exists. URL:
`<base>/hooks/<webhook_token>`, where `<base>` is setting `automations.webhookBaseUrl` (the public
address of a tunnel the user points at this listener, such as Tailscale Funnel or Cloudflare Tunnel;
`reachability: 'tunnel'`), else `http://127.0.0.1:<port>` with `reachability: 'local'`. The remote
server's address (`remote.publicOrigin`, L24) is not reused. A user without a tunnel may opt in to
**relay ingress** (setting `automations.relayWebhooks`, off): the L24 relay then accepts `POST
https://<relay>/w/<roomId>/<path>`, where `<path>` is one of the two path families below
(`hooks/<webhook_token>` or `events/<subscription_token>`; L24 §5.8.1 owns the grammar, the rule
that the relay forwards only paths this Core announced, and the ingress limits), and forwards the
request bytes and headers over the room's channel to this listener, which runs every check of §4.3
itself (`reachability: 'relay'`). `<base>` is then `https://<relay>/w/<roomId>`: it follows from the
settings (this switch, remote access on, `remote.reach = relay`) and not from the connection of the
moment, so a break moves no webhook at a vendor. A tunnel wins when both are set. A relay carries no
`GET` and gives the vendor a status without a body, so sources that test an address with a question
(`slack`, `whatsapp`) need a tunnel (R4895). The switch states the risk (key `automations.relay_webhooks_risk`): the relay operator can
read webhook bodies in transit, and while this computer is off the relay answers 503 so the vendor
retries. Signatures are verified on the desktop, so the relay can neither forge nor alter a
delivery; a replayed one is caught by the timestamp window or the delivery-id reservation (§4.3).
Two path families exist: `/hooks/<webhook_token>` for webhook triggers (one automation each) and
`/events/<subscription_token>` for integration event subscriptions (§5.7, one per watched resource
and receiver; the desktop's is shared by its triggers and task links). The Core announces its live
paths to the relay whenever this set changes (L24 §5.8.1), and before a vendor hears of a new one. The token makes the URL unguessable; the
secret authenticates the body. Signature schemes:

| Scheme                         | Headers                                                                        | Signed bytes                                                                                                          | Replay window                                         | Delivery id                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| `koda` (Stripe-compatible)     | `Koda-Signature: t=<unix>,v1=<hex>`, `Koda-Delivery: <id>`                     | `${t}.${rawBody}`                                                                                                     | ±300 s                                                | `Koda-Delivery`, and always hex sha256 of `${t}.${rawBody}` (R4643)              |
| `standard` (Standard Webhooks) | `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`            | `${id}.${ts}.${rawBody}`                                                                                              | ±300 s                                                | `webhook-id`, required (400 without)                                             |
| `github`                       | `X-Hub-Signature-256: sha256=<hex>`, `X-GitHub-Delivery`                       | raw body                                                                                                              | none: delivery-id dedup for 90 days (declared weaker) | `X-GitHub-Delivery`, required (400 without)                                      |
| `gitlab`                       | `X-Gitlab-Token` (shared token, constant-time equality), `X-Gitlab-Event-UUID` | — (no body signature; declared weaker, the URL token and the shared token must both match)                            | none: id dedup                                        | `X-Gitlab-Event-UUID`, required                                                  |
| `stripe`                       | `Stripe-Signature: t=<unix>,v1=<hex>`                                          | `${t}.${rawBody}`                                                                                                     | ±300 s                                                | the body's `id` (`evt_…`)                                                        |
| `linear`                       | `Linear-Signature: <hex>`, `Linear-Delivery`                                   | raw body                                                                                                              | body `webhookTimestamp` within ±60 s                  | `Linear-Delivery`                                                                |
| `slack`                        | `X-Slack-Signature: v0=<hex>`, `X-Slack-Request-Timestamp`                     | `v0:${ts}:${rawBody}`                                                                                                 | ±300 s                                                | body `event_id`; `url_verification` challenge answered after the signature check |
| `sentry`                       | `Sentry-Hook-Signature: <hex>`, `Request-ID`                                   | raw body                                                                                                              | none (id dedup)                                       | `Request-ID`                                                                     |
| `jira`                         | `X-Hub-Signature: sha256=<hex>`, `X-Atlassian-Webhook-Identifier`              | raw body                                                                                                              | none (id dedup)                                       | `X-Atlassian-Webhook-Identifier`                                                 |
| `gmail-pubsub`                 | `Authorization: Bearer <Google-signed OIDC JWT>`                               | JWT signature (Google's JWKS, cached 1 h), `aud` = the subscription URL, `email` = the service account the user named | JWT `exp`                                             | Pub/Sub `message.messageId`                                                      |

The `Koda-Delivery` id is not part of what `koda` signs, so somebody who saw one request could send
it again under another id inside the replay window. Koda therefore remembers the signed content of
an accepted `koda` delivery as well as its id. Two deliveries with the same body that were signed in
the same second count as one: a sender for which each counts puts something of its own in the body
(R4643). `github` has the same limit on a `/hooks/` address without a remedy, because it signs no
time: a repeat of the same body can be meant.

The presets of the second table of §5.7.1 follow the same pattern, each with its vendor's header,
signed bytes and replay rule recorded in its m5-verify entry: `bitbucket` (HMAC-SHA256,
`X-Hub-Signature`), `google-channel` (`X-Goog-Channel-Token` equal to the channel's random token,
constant-time; `X-Goog-Message-Number` dedup; declared weaker like `gitlab`), `trello` (HMAC-SHA1 of
body + callback URL, `X-Trello-Webhook`), `dropbox` (HMAC-SHA256 `X-Dropbox-Signature`, plus the
`challenge` echo), `zoom` (HMAC-SHA256 `x-zm-signature` over `v0:${ts}:${rawBody}` and the
`endpoint.url_validation` answer), `shopify` (HMAC-SHA256 base64 `X-Shopify-Hmac-Sha256`), `vercel`
(HMAC-SHA1 `x-vercel-signature`), `whatsapp` (HMAC-SHA256 `X-Hub-Signature-256` with the app secret,
plus the `hub.challenge` verification below), and the Asana, Notion, ClickUp, PagerDuty, Intercom,
HubSpot and Airtable presets. A preset with no recorded vector is not offered for new subscriptions;
that source then polls. A vector is the vendor's own published example or a delivery recorded from
an owner account. A signature that Koda computed with a made-up key proves the algorithm only and is
marked synthetic (R4111). `gitlab` and `google-channel` compare a token and have no vector, so their
record names the published headers. Koda registers a GitLab hook with the shared token, because
GitLab versions before 19.1 have no signing token. An owner who set one up can give a webhook
trigger the `standard` scheme (R4137).

`stripe`, `linear`, `slack`, `sentry` and `jira` use HMAC-SHA256 with the signing secret the vendor
generates, entered with `eventSubscriptions.setSecret` or returned by the vendor API when Koda
registers the hook (§5.16). Each vendor scheme's header names and test vectors are verified by L16's
`m5-verify` spike and catalogue job (L16 §5.2); a scheme the job finds changed is turned off for new
subscriptions and existing ones fall back to polling (§4.5 `failing`). `koda`, `standard` and
`github` webhook triggers use HMAC-SHA256 with the vault secret (32 random bytes by default). Including the signed
timestamp in a derived id means two legitimate identical payloads sent at different times are both
accepted, while a replay of one request is caught by the window or the id (work#29). Body limit
256 KiB (1 KiB–1 MiB). The `whatsapp` preset accepts 3 MiB, because one vendor batch can have that
size and this source has no poll path to recover a refused one (R4138). The relay of L24 §5.8.1
carries at most 1 MiB and answers 413 to a larger one, so this source needs a tunnel, and the row of
the relay in Settings says so (R4467). Headers limit 16 KiB, request timeout 10 s, 64 concurrent connections.
Responses carry no Koda version or detail.

**WhatsApp (R4305).** Its deliveries feed the chat bridge of §5.14 and start no automation. The app
secret comes with the account, so the subscription asks for none. The preset is offered although its
vector is synthetic, because this source has no poll path to fall back to. Meta asks once with a
`GET` whether an address is right. It is answered only for a subscription with the `whatsapp`
scheme, `hub.mode = subscribe`, a `hub.challenge` of 1 to 256 characters of `A–Z a–z 0–9 _ -`, and a
`hub.verify_token` equal to the last part of the address, compared as digests in constant time. The
answer is the challenge as `text/plain` with `nosniff`. Every other `GET` stays 404 (R4134). The
request counts for the rate of the token, a wrong verify token counts as a bad signature, and only a
signed delivery makes the subscription `verified`. A delivery is stored in the transaction that
reserves its key and answered with 200, because Meta repeats it after any other status.

### 5.6 Filters

Grammar: clauses separated by spaces, all must match. A clause is `[!]<path>:<value>`; `<path>` is
a field alias of the event (`label`, `branch`, `author`, `repo`, `action`, `status`, `base`,
`conclusion`, listed per event in `eventCatalog`) or a JSON Pointer (RFC 6901, starting with `/`)
into the raw payload; `<value>` is compared case-insensitively, `*` matches any run of characters,
double quotes allow spaces; for arrays a clause matches if any element matches; `!` negates. Max
10 clauses, 512 chars; parse errors reject the save with `automation.invalid_filter` and the
offending column. Filters apply to event and webhook triggers.

### 5.7 Event triggers and the integration intake

Every external event reaches Koda through one **intake** per `(source, account, resource)` on each
receiver, shared by every trigger and every L17 task link of that receiver that needs it, so one
Linear team watched by three automations and a two-way task link is polled once and registered as
one vendor webhook. A host that fires installed automations on its own (§5.13) is a second
receiver with its own intake for them; a vendor hook is never re-pointed from one receiver to the
other (R82). MCP tools
are not used as an event source: they have no change feed and their output has no stable schema
(finding 30). The intake calls the vendor's own REST or GraphQL API with an API-capable credential
of the L16 account (§5.7.1) and receives the vendor's webhooks when a reachable address exists
(§5.7.2). Every vendor detail below (endpoints, header names, scopes, retry windows) is gated by L16's
`m5-verify` spike and weekly catalogue job (L16 §5.2): a source whose observed behaviour differs is
corrected here before it ships, and a change after release turns its webhook path off (§4.5) while
polling continues.

Every source is read through the `EventSource` port of L20 §3.2, whose `secretRef` is a
`secret://` reference. The forge implements it for repositories and the intake for account sources.
A verified forge delivery is mapped inside the forge (R4128).

The `koda` source is in process: `task.created`, `task.status_changed`, `task.assigned`,
`run.failed`, `automation.run_failed`, `integration.account_expired`, read by the `triggers`
consumer with latency ≤ 1 s. It has no external path.

#### 5.7.1 Sources

Latency is from the vendor's change to the `integration.event_received` commit: webhook figures
assume the vendor sends at once; poll figures are the default interval plus 5 s.

| Source   | Events offered (picker id)                                                                                                                                  | Scope (`event_scope`)                   | Poll API and cursor                                                                                                                                                                                      | Vendor webhook (scheme, registration)                                                                                                                                  | Credential                                                                                                          | Latency webhook / poll |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `github` | `issues.opened`, `issues.closed`, `pull_request.opened`, `pull_request.merged`, `pull_request.review_requested`, `workflow_run.failed`, `release.published` | repository                              | L20 `EventSource.poll` with ETag and `If-Modified-Since`; 304 costs nothing; honours `X-Poll-Interval`                                                                                                   | repository webhook, `github` scheme; registered through L20 `EventSource.registerHook` when the token may manage hooks, else manual (§5.16)                            | the native account (L16)                                                                                            | ≤ 5 s / 65 s           |
| `gitlab` | `issue.opened`, `merge_request.opened`, `merge_request.merged`, `pipeline.failed`                                                                           | project                                 | L20 `EventSource.poll`                                                                                                                                                                                   | project hook, `gitlab` scheme; registered through L20 when the account has the Maintainer role, else manual                                                            | the native account                                                                                                  | ≤ 5 s / 65 s           |
| `linear` | `issue.created`, `issue.status_changed`, `issue.assigned`, `comment.created`                                                                                | team, or all teams of the workspace     | GraphQL `issues` and `comments` filtered `updatedAt > cursor`, ordered by `updatedAt`, 50 per page; cursor `<updatedAt>:<id>` of the last item                                                           | team webhook, `linear` scheme; `webhookCreate` when the key's user is a workspace admin, else manual                                                                   | the API credential (below); the MCP token is never sent to the API (R4240)                                          | ≤ 5 s / 65 s           |
| `jira`   | `issue.created`, `issue.status_changed`, `issue.assigned`, `comment.created`                                                                                | project (as JQL `project = <key>`)      | `search/jql` with `updated >= <cursor − 60 s> ORDER BY updated ASC`, `expand=changelog`, paged by `nextPageToken`; cursor = last `updated` plus the issue ids seen at that minute                        | admin webhook with a JQL filter and a secret, `jira` scheme; registered through the REST webhook API when the credential is a Jira administrator's, else manual        | API credential: Cloud API token + e-mail, or a Data Center personal access token                                    | ≤ 10 s / 125 s         |
| `slack`  | `app_mention` (a message mentioning the connected user or the user's Slack app), `message.channels`                                                         | 1–20 channels                           | `conversations.history` per channel with `oldest = cursor`; mentions through `search.messages` for the user's id; cursor = newest `ts` per channel                                                       | Events API, `slack` scheme: the BYO app manifest (L16) gains `event_subscriptions` with the subscription URL when the user applies the updated manifest (manual)       | the account's `xoxp-` user token (it is a Web API token) with the history scopes the manifest lists                 | ≤ 3 s / 65 s           |
| `sentry` | `issue.created`, `issue.regressed`, `issue.resolved`                                                                                                        | organization, optional projects         | organization issues list sorted by first seen for `issue.created`; issues changed since the cursor for status changes (§5.7.3 item diff); cursor = Sentry's pagination cursor plus the newest `lastSeen` | internal-integration webhook, `sentry` scheme; manual (the user creates the internal integration; the guide lists its permissions and the URL)                         | API credential: the internal integration's token or a user auth token with `event:read`, `project:read`, `org:read` | ≤ 5 s / 65 s           |
| `gmail`  | `message.received`                                                                                                                                          | label (default `INBOX`), optional query | `users.history.list` from `startHistoryId = cursor`, `historyTypes = messageAdded`, then `messages.get` with `format = metadata`; cursor = `historyId`                                                   | Pub/Sub push, `gmail-pubsub` scheme: `users.watch` on a topic in the user's own Google Cloud project (the BYO client of L16 already lives there), renewed every 6 days | the L16 Gmail account (BYO OAuth, `gmail.readonly` or `gmail.metadata`)                                             | ≤ 10 s / 65 s          |
| `stripe` | any Stripe event type; the picker suggests `invoice.payment_failed`, `customer.subscription.deleted`                                                        | the account of the key (live or test)   | `GET /v1/events` with `types[]` and `ending_before = cursor`, walked to the newest; cursor = newest event id                                                                                             | webhook endpoint, `stripe` scheme; `POST /v1/webhook_endpoints` when the restricted key has "Webhook endpoints: write", else manual in the Dashboard                   | the account's restricted key with "Events: read"                                                                    | ≤ 5 s / 65 s           |

Other catalogue integrations with a vendor event mechanism get event triggers through the same
intake, with the events their vendor names (the picker lists the vendor's own event types, validated
against the m5-verify record):

| Source                | Webhook path (scheme preset)                                                                           | Poll path                                                                         | Credential                      |
| --------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------- |
| `notion`              | integration webhooks of a BYO internal integration (vendor signature preset)                           | `search` sorted by `last_edited_time`                                             | API credential (internal token) |
| `asana`               | webhooks with the `X-Hook-Secret` handshake (preset)                                                   | events API with its sync token as the cursor                                      | the BYO OAuth token             |
| `clickup`             | team webhooks (preset)                                                                                 | tasks with `date_updated_gt = cursor`                                             | API credential                  |
| `pagerduty`           | v3 webhook subscriptions (preset)                                                                      | incidents `since = cursor`                                                        | the account's API token         |
| `intercom`, `hubspot` | app webhooks of the user's BYO app (presets)                                                           | search APIs by last-modified time                                                 | the BYO OAuth token             |
| `airtable`            | base webhooks, notification ping then payload fetch by cursor (preset)                                 | the same payload list by cursor                                                   | the account's personal token    |
| `bitbucket`           | repository webhook (`bitbucket` preset: HMAC `X-Hub-Signature`), through L20 `EventSource` like GitHub | L20 `EventSource.poll` on `updated_on`                                            | the native account (L16)        |
| `google-calendar`     | `events.watch` channel to a reachable address (`google-channel` preset: channel token)                 | `events.list` with `syncToken`                                                    | the Google grant (L16)          |
| `google-drive`        | `changes.watch` channel (`google-channel` preset)                                                      | `changes.list` with the page token                                                | the Google grant (L16)          |
| `youtube`             | —                                                                                                      | the channel's uploads playlist, newest `publishedAt`                              | the Google grant or key         |
| `trello`              | board webhook (`trello` preset; needs the BYO key's secret)                                            | board actions `since` the last action id                                          | the token (L16)                 |
| `dropbox`             | app webhook (BYO app only, `dropbox` preset) as a ping, then `list_folder/continue`                    | `list_folder/longpoll` + `continue` (no address needed; latency ≤ 5 s)            | the Dropbox grant               |
| `zoom`                | app webhook with its URL-validation challenge (`zoom` preset)                                          | recordings and meetings by date                                                   | the Zoom grant or S2S           |
| `shopify`             | `webhookSubscriptionCreate` (`shopify` preset: HMAC with the app secret)                               | `updated_at` queries                                                              | the Admin token                 |
| `vercel`              | account webhook (`vercel` preset)                                                                      | deployments `since`                                                               | the access token                |
| `whatsapp`            | webhook only (vendor; `whatsapp` preset with the app secret); shared with the chat bridge              | —                                                                                 | the system-user token           |
| `discord`             | — (stream: Gateway WebSocket, §5.7.2)                                                                  | REST channel messages `after` the last id, to catch up after a Gateway gap        | the bot token                   |
| `postgres`            | — (stream: `LISTEN` on channels the user names, §5.7.2)                                                | — (Postgres keeps no notifications; the picker also offers the precheck schedule) | the connection string           |

Datadog, Cloudflare, Hugging Face, Supabase and Zapier send a fixed header with each webhook. A
fixed header is no signature, and these vendors have no change list to poll, so the picker does not
offer them as event sources (R4137).

L16 §5.13 lists, per integration, the credential and the m5-verify facts (signature header, test
vector, retry window, retention, cursor field, version field); every vendor detail above is gated by
that record.

Built so far: the three forges, Linear, Slack, Sentry, Gmail and Stripe. Every other source is in
`automations.eventCatalog` without events and without a path, so nobody can save a trigger that
never fires (R4242). Jira is polled for the internal `issue.changed` of projects that L17 links, at
least 120 s apart, and has no event for a trigger yet (R4287). Linear gives `issue.changed` for each
change of a linked team, archived issues included.

**Vendor version of an observation** (`event_items.vendor_version`, used only to order
observations in step 3.1 of §5.7.3): GitHub and GitLab use L20's ordering; Linear the issue's
`updatedAt` (ms) together with the newest issue-history entry id; Jira the issue's `fields.updated`
together with the highest `changelog` history id; ClickUp `date_updated`; PagerDuty the incident's
`last_status_change_at`; Asana, Notion, Intercom, HubSpot and Shopify their modification timestamp;
Sentry and the remaining sources give none (`vendor_version` null).

The per-field **change version** used in shared dedup keys is narrower: only a vendor record of
that one field change, the same on every receiver whenever it observes the item — Linear the
issue-history entry id that set the field, Jira the `changelog` history id that set it, PagerDuty
`last_status_change_at` (it changes only with the status). An item modification timestamp is not a
change version: a later edit of any other field moves it, so two receivers that observe the same
status change at different times would key it differently (automations #2). ClickUp, Asana,
Notion, Intercom, HubSpot, Shopify, Sentry and the remaining sources therefore have no change
version: their field-change keys are receiver-scoped and the hand-over compares them by value
(§5.7.3 step 2, §5.13.3). Sources whose events are only creations, messages or immutable vendor
events (Slack, Gmail, Stripe, Discord, YouTube) have no item diff.

Integrations with no vendor event mechanism reachable by Koda (Figma, Docker, MongoDB and Redis,
which are local MCP servers holding their own connection) get change detection through a schedule
trigger with a precheck that queries them and `skip_if_unchanged` (§4.2), which the event picker
offers under that source instead of event names. Telegram, Discord and WhatsApp are also chat
bridges (§5.14).

**Credential for event access.** In order: (1) the account's own token where the vendor API accepts
it (native GitHub and GitLab, Slack `xoxp-`, Stripe `rk_`, Gmail and other BYO OAuth tokens,
PagerDuty, Airtable); (2) for accounts connected through a vendor MCP server's OAuth (Linear, Jira,
Sentry, Notion, ClickUp), the MCP access token is tried once against the vendor API at connect, and
the m5-verify record states whether that vendor accepts it; (3) otherwise an **API credential** on
the same account: a personal API key or token entered in a Secure Form (L16 owns the column and the
form, §5.13), with a guide naming the exact permissions. Until one exists, `eventCatalog.needs =
'api-credential'` and the picker shows the source with "Add an API key to receive events" rather
than leaving it out. API credentials are read-only where the vendor allows it; a write permission is
requested only by L17 two-way sync and Koda-registered webhooks, each listed in the guide.

Jira's API needs a site and an e-mail besides the token. Its API credential is one secret: the JSON
`{ "site", "email", "token" }`, strict, at most 4 KiB, with `site` exactly
`https://<name>.atlassian.net`. Anything else is refused with `integrations.api_credential_invalid`,
which carries no part of the value. The same check runs at each use, and no redirect is followed
(R4281). The form shows three inputs and sends one value.

#### 5.7.2 Delivery paths

| `event_delivery` | Path used                                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `poll`           | polling only                                                                                                                                   |
| `webhook`        | the subscription must be `verified` (§4.5); while it is not, the trigger shows "Waiting for the first delivery" and polls, so no event is lost |
| `auto` (default) | the webhook when the resource's subscription is `verified`, otherwise polling; for stream sources, the stream                                  |
| `stream`         | a persistent connection the Core holds while running (Discord Gateway, Postgres `LISTEN`)                                                      |

- **Poll.** One `event_polls` row per resource (`mode = 'primary'`), interval setting
  `automations.eventPollSeconds` (default 60, 30–900; Jira never below 120), honouring the vendor's
  rate-limit headers and `Retry-After` up to one hour, ×2 backoff on errors up to 15 min. The first poll after a
  trigger or link is enabled stores the cursor and fires nothing (no backfill). For this poll and
  after a gap the intake calls `links.missed(resource)`, and L17 reads the link itself (R4282).
- **Webhook.** Needs a reachable address: `automations.webhookBaseUrl` (a tunnel), relay ingress
  (§5.5), or, for automations installed on a host, that host's address (§5.13.5). Without one,
  `eventSubscriptions.register` fails `automation.no_reachable_address` and the editor offers the
  three ways.
- **Stream.** One connection per (source, account), opened while any enabled trigger needs it and
  the Core runs; reconnect with ×2 backoff up to 5 min. Discord resumes with the Gateway session id
  and sequence and, after a gap the Gateway cannot resume, reads channel messages `after` the last
  stored id through REST, so nothing posted while this computer was off is lost within Discord's
  history. Postgres notifications sent while disconnected are gone (Postgres keeps none): the
  trigger card says so, and a precheck schedule on the same source covers it when the user adds one.
  Latency ≤ 2 s. On an autonomous host the host Core holds the stream for installed automations.
- **Reconcile.** While a webhook is `verified`, the poll row switches to `mode = 'reconcile'` and runs
  every `automations.reconcileMinutes` (default 15, 5–60) from the same cursor. It catches deliveries
  the vendor gave up on while this computer was off; dedup (§5.7.3) drops what the webhook already
  delivered. A reconcile pass that finds a missing event twice in 24 h marks the subscription
  `failing` (§4.5; a pass covering a time this listener answered the subscription 429 does not
  count).
- **Computer off.** Vendor retries cover short outages (their windows are recorded by m5-verify);
  longer ones are caught by the first poll after boot, which reads from the cursor. Events older than
  the vendor's own retention (Gmail history about 7 days, Stripe events 30 days) cannot be read: the
  intake then re-seeds the cursor and records one summary `skipped` (`missed`) row per affected
  trigger, so the gap is visible and nothing is invented.

#### 5.7.3 Normalisation and deduplication

1. The raw item (poll page entry or delivery body) is parsed with the Zod schema of its source and
   event (required ids and enums typed; unknown vendor fields kept in the blob). A failure is counted
   and logged with the source and event name, never the body.
2. It becomes the envelope of §5.7.4 and a **dedup key**, built only from vendor ids and per-change
   vendor records, so it is identical for the same occurrence whether it came from a poll, a webhook
   or a host on its own, except the receiver-scoped field-change keys of the fourth row (work5#1):

   | Kind of event                                                                                                                             | Dedup key                                                                                                              |
   | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
   | creation (`issue.created`, `issues.opened`, `message.received`, …)                                                                        | `<item kind>:<vendor id>:created`                                                                                      |
   | message or comment (`comment.created`, Slack messages, `app_mention`)                                                                     | `msg:<container id>:<vendor message id>`                                                                               |
   | change of a field (`issue.status_changed`, `issue.assigned`, regressed, resolved), source with a change version (Linear, Jira, PagerDuty) | `<item kind>:<vendor id>:<field>:<change version>` (shared)                                                            |
   | change of a field, source with no change version (every other source with an item diff, §5.7.1)                                           | `<item kind>:<vendor id>:<field>:<receiver>:<change_seq>` (receiver-scoped; `receiver` = `desktop` or `host:<hst_id>`) |
   | Stripe events                                                                                                                             | `evt:<Stripe event id>` (the same id in the API and the webhook)                                                       |
   | forge events (GitHub, GitLab, Bitbucket)                                                                                                  | L20's dedup key, one suffix per event (the table of L20 §3.6)                                                          |
   | `issue.changed` (Linear, Jira; internal, read by L17's `task-sync`, any field)                                                            | `issue:<vendor id>:changed:<vendor updatedAt>`                                                                         |

   The **change version** of a field change is the vendor's own record of that one change, the same
   on every receiver (§5.7.1): Linear the id of the issue-history entry that set the field, Jira the
   `changelog` history id that set it, PagerDuty `last_status_change_at`. No item modification
   timestamp is used as a change version. A webhook observation whose body lacks it (a Linear delivery carries
   `updatedFrom` but no history id) reads the item's history once through the poll API (counted in
   the poll budget) before the key is made. `change_seq` is a local counter of the receiver's own
   `event_items` row: it appears only in receiver-scoped keys, which are never copied to or merged
   into another receiver's `event_keys` (§5.13.2, §5.13.3).

   **Caused by a run** (automations #6). A creation or message event whose vendor id has a
   `vendor_writes` row (§2.3, §5.12) for the same source and account is stamped with that row: the
   event's `chain_depth` = the row's `chain_depth` + 1, its payload carries `causedByRunId` and
   `causedByAutomationId`, and the envelope carries `createdByKoda: true` (§5.7.4).

3. **Item diff.** Change events are derived by comparing the observed fields (state, assignee,
   substatus) with the last stored ones in `event_items` (§2.3) inside the write transaction, in this
   order (work4#14): 0. **No stored row** (work5#4). An item with no `event_items` row — first seen after the first
   poll stored only a cursor, on a new host or take-over intake, or after its row was pruned at
   90 days — takes its previous values from the vendor's change record carried with the
   observation: Linear webhook `updatedFrom` or the issue history, Jira `changelog`, or another
   source's change record named by its m5-verify entry (§5.7.1 fetches them). A change event is
   emitted only for a field that record shows changing in this observation, keyed with that
   record's change version; then the row is stored. A source with no change record stores the
   row and emits nothing. `automations.eventCatalog` marks it with `changesFromSecondObservation`
   (Sentry is the only one), and its trigger card then states "Changes start from the second
   observation of an item" (key `automations.changes_from_second_observation`).
   1. **Older than stored.** When both the observation and the stored row carry a vendor version
      (§5.7.1) and the observation's is lower, it is dropped before the diff: no event, no change
      to the row. A vendor retry or a delayed webhook carrying an earlier state therefore never
      moves the item backwards.
   2. **No version to compare.** When the source gives none and a webhook observation differs from
      the stored row, however and whenever that row was stored, the intake does not emit from the
      delivery; it re-reads the item through the poll API once (counted in the poll budget) and
      diffs that read instead, so a late or replayed delivery of an earlier state never moves the
      row backwards or emits a change the item no longer has (automations #4).
   3. **Diff.** A change increments `change_seq`, stores the vendor version and yields one event,
      whose payload carries `previousObservedAt` (the row's `updated_at` as it was before this
      diff, null when there was no row, §2.6);
      observing the same values again — the poll after the webhook, or a late webhook after the
      poll — yields nothing. Rapid A → B → A changes seen only by a poll yield no event; the webhook
      path sees each.
4. `INSERT OR IGNORE` into `event_keys`; only when the row is new are the payload blob and
   `integration.event_received` written, in the same transaction. GitHub, GitLab and Bitbucket items
   are handed to L20 (`EventSource.ingest`), which applies its own key and emits the forge events of
   §2.6. An issue or a pull request that the account cannot read any more yields nothing, and
   the delivery is accepted (R4509).
5. The `triggers` consumer matches each event to enabled triggers the desktop may fire (§4.4) by
   `(source, account, name, scope)` and the filter (§5.6); `trigger_ref = 'ie:<source>:<dedup key>'`,
   unique per automation, so no occurrence runs an automation twice. An event is skipped for an
   automation when a host already handled it there (§5.13.3): its shared dedup key is a `key` row of
   `automation_handled_keys` for that automation, or, for a receiver-scoped key, a `value` row names
   the same source, account, item, field and new value and the desktop's previous stored
   observation of the item (the event's `previousObservedAt`, §2.6; null counts as earlier) is at or
   before that row's `through`. A matching `value` row is deleted in the same transaction (consumed), so a
   later change to the same value fires. The skip touches only that automation: the event itself is
   stored and every other trigger and task link receives it. An event whose `causedByAutomationId`
   is this automation is skipped `loop` (§5.12). **Echo before the write commits** (automations
   #6). A vendor can deliver the echo of a run's own write before the tool result (and its
   `vendor_writes` row) is committed, so for a creation or message event the consumer looks up
   `vendor_writes` again at match time (by vendor id, and by actor for the no-id rows of §5.12): a
   row found then applies as in step 2 (the event counts as caused by that run's automation, with
   the row's `chain_depth` + 1). While an integration tool call of any automation run against that
   source and account is in flight (started, result not yet committed), matching of creation and
   message events of that source and account is deferred for every automation until the call's
   result is committed, at most the call's tool timeout (L08 §4.1), and then made with the same
   lookup, so a second automation also sees the row and starts at the row's `chain_depth` + 1.

#### 5.7.4 Payload shape and taint

The envelope stored in the blob and read by `{{event}}`:
`{ source, event, accountId, occurredAt, actor: { id, name? } | null, resource: { kind, id, key?, url? },
thread: string | null, title?, url?, fields, createdByKoda, raw }` (`thread` per source as listed in
§5.8), where `raw` is the vendor object (≤ 1 MiB; larger is cut with a marker). `occurredAt` is the
vendor's time of the change where its record gives one (history entry, changelog, event or message
time), else the time this receiver observed it; nothing compares it across receivers (§5.7.3 step
5 uses the stored observation time instead). `createdByKoda` is true when the item was created by
a Koda run (§5.7.3 step 2, `vendor_writes`). `{{event.title}}`, `{{event.url}}` and `{{event.author}}` read `title`, `url` and
`actor.name`. Filter aliases (`label`, `status`, `assignee`, `channel`, `project`, `team`, `type`,
`author`, …) are listed per event by `eventCatalog`; JSON Pointers address `raw`.

Every integration event is third-party text, including one written from the user's own account (the
vendor cannot prove who typed it): it is inserted inside untrusted-data delimiters, the run starts
tainted (§5.9, L09 §5.14), and only `local-desktop` may mark the payload as the request. Imported
issue text in L17 follows the same rule (L17 §5.10).

#### 5.7.5 Status and failures

- Each account with an active intake has a `sync_jobs` row `integration-events:<accountId>` (L22
  §2.1): created when the first enabled trigger or task link needs the account, deleted when none
  does; `running` during a poll, `failing` after an error, `idle` otherwise; `next_due_at` = the
  earliest `next_poll_at`; every change emits `sync_job.changed`.
- A poll failing for 30 min, or a subscription entering `failing`, emits
  `integration.events_failing` once per resource per day (inbox `failed`, L25); recovery emits
  `integration.events_recovered`.
- 401/403: L16 marks the account (`integration.account_expired`); triggers pause `integration`
  (§4.1); L17 marks its links `disconnected` (L17 §5.10.7).

### 5.8 Run execution, conversation and delivery

Each automation or routine has one hidden run conversation (L06 `conversations` with
`origin = 'automation'` or `'routine'`, `automation_id`, `hidden = 1`; created on the first run,
not listed in the sidebar); each run opens a new session in it. An automation with
`payload_is_request = 1` starts external-instruction runs. Each such run passes L06
`(accountId, threadOrSenderId)` (L06 §5.3 rule 8) so its session goes to a hidden conversation per
automation and outside thread, never one shared by every sender (R4136): the thread id comes from the event envelope
(§5.7.4 `thread`): Slack `<channel>:<thread_ts or ts>`, Gmail `threadId`, Linear and Jira issue id,
GitHub and GitLab issue or PR, Sentry issue id, Stripe customer id, Discord channel and thread,
WhatsApp sender; the key is `aut:<id>:<acc_id>:<thread id>`, where `<id>` is the automation's or
routine's. Two automations on one thread may have different agents, so they never share a
conversation. A webhook trigger has no account, so its key is `aut:<id>` unless the trigger sets
`thread_path` (a JSON Pointer into the body naming the sender or thread), then
`aut:<id>:path:<value>` with the value percent-encoded. The part after the id has at most 1,024 characters
and no white space. A Run now or test of such an automation that carries a payload is an
external-instruction run too (§5.9): it uses the key its payload yields by the same rules, and
`aut:<id>:test` when the payload names no account and no `thread_path` value (automations #5).
Runs in one thread see that thread's earlier turns and nothing else; they get
no handoff note and `{{last_run}}` = `automation.never_ran`, so one stranger's request never sees
another's result (core3#4). The L06 run has
`trigger = 'automation'` or `'routine'` and `automation_run_id`; its ledger rows carry purpose
`automation` and `automation_run_id` (L21, R22). The run starts from one **synthetic instruction
message** that L18 writes into the new session before queueing the run: `author_kind = 'system'`
(L06 §2.5 `messages`), not a notice, text = the prompt after variable expansion
plus a handoff note (the previous run's summary and final message, ≤ 8,000 chars). It is the run's
`inputMessageId` (L06 `run.queued`), it is the message L07 attaches the run's frozen turn context
to (L07 §5.1.1 step 4), and it is shown in the run conversation as the automation's instruction.
Variables: `{{date}}` and `{{time}}` in the automation `tz`, `{{last_run}}` (previous summary or key
`automation.never_ran`), `{{event}}` (payload, pretty JSON ≤ 16 KB), `{{event.title}}`,
`{{event.url}}`, `{{event.author}}`, `{{precheck}}` (stdout ≤ 8 KB). Payload values are inserted
inside untrusted-data delimiters. `@Agent` tokens make those agents available as `delegate` targets
for the run (L19 §5.4) only in a prompt written by the user (`author_kind = 'user'`); in an
agent-written routine they are plain text, so a model cannot widen its own delegate targets.
`@/skill` preloads the skill (L12).

**Handoff source and taint (R56, work3#5).** The previous run used for the handoff note and
`{{last_run}}` is the newest run of this automation created at or after `handoff_after` whose status
is `success`, `failed`, or `skipped` with reason `no-update`, whose cause is not `test`, and that is
not a `host-dup` row (`dup_of_run_id` null); other skips, cancelled runs and tests never replace
it (automations #12). With none, there is no handoff note and `{{last_run}}` is `automation.never_ran`. Both are model output:
they are always inserted inside untrusted-data delimiters, and when that run has `tainted = 1` the
new run starts tainted under L09 §4.3 (taint follows text; L09 owns the rule). `automation_runs.tainted`
is written from the session's taint state when the run ends. Because a run that starts tainted also
ends tainted, the chain stays tainted until the user breaks it: "Start fresh" in the run history
(`automations.update` / `routines.update` with `resetHandoff: true`, any user principal) sets
`handoff_after = now`, so the next run gets no handoff note; `confirmAuthor` does the same (§5.15).
For an automation installed on a host, `handoff_after` is a copied field (§5.13.2): it bumps `rev`,
the host applies it between runs, and until the host has it the run history shows "Start fresh
applies on <host> at the next link" (key `automations.start_fresh_owed`). On `success`:

| Destination    | Delivery                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation` | a message by the agent in that conversation with the final blocks and a link to the run; a non-member agent joins it with an `agent-joined` notice (L19) |
| `inbox`        | inbox item kind `automation`, coalesced per automation (L25)                                                                                             |
| `none`         | nothing; history only                                                                                                                                    |
| routine        | a message in the agent's DM                                                                                                                              |

`summary` = first line of the final text, ≤ 280 chars. A failed run always yields an inbox `failed`
item (coalesced per automation), whatever the destination.

**Taint of a delivered result** (work4#2). A result posted into a conversation (destination
`conversation`, the routine's DM, and a host-fired run's result at sync, §5.13.4) carries the
delivering run's `automation_runs.tainted`. L18 passes it to L06's message append as
`message.created.data.deliveredBy { runId, taint }` (L06 §5.10); when it is 1 the
message is stored marked untrusted, it enters later contexts wrapped as untrusted content, and the
receiving conversation's session takes the tainted state at least, under L09 §4.3's row for a
message delivered into a conversation from another run. A user who answers "ok, do that" under a
result that read injected mail is therefore in a tainted session, and every sensitive call asks.

### 5.9 What an automation run declares to the guardrails

Every automation and routine run (schedule, event, webhook, catch-up, Run now, test) is
**unattended**. The unattended policy — mode ceiling, classes that always ask, approval expiry,
wall-time limit, `applies_unattended` rules, and which runs start tainted — is L09 §5.14 and §5.8;
this document does not restate it. L18 sets on each run, through `startWorkRun` (L06 §5.3 rule 9,
R4127):

| Run cause                                     | Initiating principal | `unattended` | `instruction_source`                                                                                                                                                           | `chain_depth` (§5.12)         |
| --------------------------------------------- | -------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| schedule, catch-up                            | `system`             | 1            | `owner`; `agent` for an agent-written routine (§5.15)                                                                                                                          | the automation's              |
| event                                         | `system`             | 1            | `owner`; `agent` for an agent-written routine; `external` when `payload_is_request = 1` ¹                                                                                      | the event's                   |
| webhook                                       | `webhook:<id>`       | 1            | `owner`; `agent` for an agent-written routine; `external` when `payload_is_request = 1` ¹                                                                                      | the automation's              |
| Run now, test (a user)                        | the calling user     | 1            | `owner`; `agent` for an agent-written routine; `external` when `payload_is_request = 1` and the run carries a payload (`test` of an event or webhook automation always does) ¹ | the automation's              |
| `routine_run_now` (an agent)                  | `agent:<id>`         | 1            | `agent`                                                                                                                                                                        | the calling run's + 1 (§5.15) |
| event mirrored from a host                    | `system`             | 1            | `owner` (`payload_is_request` ignored)                                                                                                                                         | the event's (§5.13)           |
| any cause, fired by a host on its own (§5.13) | the cause row's      | 1            | the cause row's                                                                                                                                                                | the cause row's               |

¹ `external` wins over `agent`: with `payload_is_request = 1` the payload is the instruction, whoever
started the run, so a user's Run now or test re-runs a stranger's stored message with the same
reduced surface as its real delivery (L09 §5.6.1: mode `ask`, no routine, task or delegation tools,
the per-conversation file root), in the conversation of §5.8; an
agent-written prompt in such a run is inserted inside untrusted-data delimiters like the payload
(work4#1). `agent` holds for every cause of an agent-written routine until `confirmAuthor`.

One function of the automation module turns this table and §5.8 into principal, thread key and
`aut_` or `rtn_` id. The caller passes them on, and the engine checks only their form (R4126).

The audience check of L09 §5.6.1 accepts every row of this table for the routine's own agent: a run
of a routine the agent wrote, and a `routine_run_now` run, are accepted at every audience, because
the protected-write approval or the user's confirmation that let the routine exist is the consent
(L09 §5.6.1 owns the row, work4#20).

Taint at start is decided by L09 §5.14 (row "Tainted at start") and L09 §4.3 (text seeded from a
tainted run, R56) from three facts L18 supplies on the run: whether the run carries a trigger
payload (event, webhook, mirrored event, and Run now or test with a payload — `automations.test` of
an event or webhook automation always carries one: the last stored payload or the catalogue
sample), whether the routine is agent-written (`author_kind = 'agent'`: tainted from the start,
R55), and the `tainted` flag of the handoff source (§5.8). An agent-written routine's run is also
capped at `origin_mode_cap` (§5.15).

The max-time clock (`active_seconds`) counts only time the L06 run spends in `running`; waiting,
held and paused time do not count, and §4.2 bounds them separately. Precheck commands are
user-authored (local-only command), run under the L09 sandbox with the scrubbed env, 60 s, no
network (R4161). A run whose model cannot be reached yet stays `queued` (R4162). While the kill
switch is engaged nothing fires (§4.2, §4.3).

### 5.10 Limits

Per automation: `max_runs_per_hour` (default 20, 1–200). Workspace: 100 runs per hour across all
automations and routines (10–300, setting `automations.maxRunsPerHour`, L26). Queue depth with
overlap `queue`: 3 waiting runs; more are skipped (`overlap`); catch-up runs of a scan are not
counted (§5.2). Rate-limited skips in one hour
collapse into one row with `trigger_ref = 'rate-limit:<hour start>'` and `missed_count`; event and
webhook triggers refused while the kill switch is engaged collapse the same way into
`trigger_ref = 'kill-switch:<hour start>'`, so a sender retrying a 503 neither floods the history
nor collides with the run its accepted retry creates later. Run
history: 1,000 per automation, 50 per routine, oldest pruned. Auto-pause threshold: setting
`automations.autoPauseAfter` (default 5, 2–20, L26).

### 5.11 Event bus and persistence

Producers call `events.emit` inside their own write transaction, so the event and the state change
commit together; the in-process bus delivers after commit. Each durable consumer handles events in
`seq` order, writes its effects and its cursor in one transaction, and is idempotent by `seq`. Several
events share a transaction until 3 ms are over. Each is a part of it that fails alone, and the cursor
moves to the last one that did not (R5682). At
boot every consumer catches up from its cursor before live delivery starts. Payloads carry `v`;
upcasters in `contracts/events` lift old versions on read. Pruning runs daily at low priority.
`events.emit` rejects a name not in §2.6 (`events.unknown_name`); bus-only names cannot be
persisted.

### 5.12 Loops

An automation never triggers on its own events. Events caused by automation runs carry
`chain_depth + 1`; a trigger whose event has depth ≥ 3 is skipped (`loop`). An event caused by a
run of the same automation (`koda` events by `automation_id`, external events by
`causedByAutomationId`) is skipped (`loop`) for that automation at any depth. A change of a task
belongs to the run whose call made it (`events.run_id`), which need not be a run of that task; a move
by a workflow rule belongs to the newest run of the task (R4332).

**Through the vendor** (automations #6). A run that creates a vendor item through an integration
tool (a comment, a message, an issue, a post) leaves a `vendor_writes` row (§2.3): L16 passes
`{ source, accountId, vendorItemId, runId }` from the tool result (L16 §5.9) on the Core that runs
the call, and L18 adds the run's automation (null for a run of no automation) and its `chain_depth`
in the transaction that records the tool result. For a run the desktop dispatched to a host, the
desktop also writes the row from the run's mirrored tool result, which carries the same
`vendorItemId`, so both intakes recognise the item. When that Core's intake later
meets the item as a creation or message event (§5.7.3 steps 2 and 5), the event carries the run's
depth plus 1 and `causedByAutomationId`, so an automation that answers in the thread it watches does
not fire on its own answer, and a chain through vendors stops at depth 3 like an in-process chain.
Rows are kept 30 days. Changes to existing items (status, assignee) are not recorded: their later
changes may be anyone's.

**No id reported** (automations #6). An item-creating MCP tool whose catalogue row has no
`createdIdPath` reports no id (L16 §5.9). For each item-creating call of a source that has event
triggers (§5.7.1) a row is written before the request leaves, with `vendor_id = 'actor:<step_id>'`
and `actor_id` = the vendor user id the account writes as. It goes when the answer names the item
(the named row replaces it) or says that nothing was made. It stays when the answer names no id, when
no answer came, and when the Core died in between (R4245). A creation or message event of that source
and account whose envelope `actor.id` equals `actor_id` and whose `occurredAt` is at or after the
row's `at` (for such a row the start time of the call minus 60 s of clock allowance) and no later
than 2 minutes after the run ends (no upper bound while
the run is not terminal) is treated as caused by that run's automation, with the same chain-depth
rule. This fallback can also stamp an item the user wrote by hand as that account during the
window; it is the price of a tool that names no id.

The depth of an automation run (`automation_runs.chain_depth`, copied to the L06 run's
`chain_depth`) is: the automation's own `chain_depth` (0 when user-written, §5.15 when
agent-written) for schedule, catch-up, webhook and user Run now or test runs; the triggering event's
depth for event runs; the calling run's depth + 1 for `routine_run_now` (§5.15). Events the run
causes carry its depth + 1, and task runs and workers started from it inherit it (L17 §5.13, L19
§5.4), so agent-written routines count in the same chain as agent-created tasks (R55).

### 5.13 Remote hosts (R29, R62)

By default the desktop fires every automation (R29): an automation with `host_id` is fired by the
desktop Core and runs its L06 run on that host, through the `Workspace` port in agentless mode or
from a run bundle in remote-core mode (dispatch, outbox and tombstones: L24b §4.6, §5.25). While the
desktop is off or asleep such an automation does not fire; the missed-run policy applies when it
returns, and the editor says so (key `automations.host_needs_desktop`) unless the automation is
installed on the host. Events mirrored from a host carry `origin = 'host:<id>'`; triggers treat them
per §5.9 (tainted, never the request) and keep their `chain_depth`.

L24b owns everything about a run once it targets a host (R50, R71): dispatch, run ids, tombstones,
credentials in transit, the kill switch over the link (L24b §5.26), offline behaviour, every state of
the host run and its mirror (L24b §4.5, §5.16). L18 adopts only the outcome: the automation run
follows the desktop's L06 run row through §4.2 exactly as for a local run (a run held while the host
is offline is a hold, so §4.2's 24 h stall rule applies), and "Cancel" is `runs.stop`, which L24b
forwards or tombstones.

**Hosts that run on their own (R62).** A remote-core host whose "Run on its own" opt-in is on (L24b
owns the opt-in, its risk statement, the host vault and the boot service) can fire automations
itself, with the desktop off. The rest of this section is the automation side of that design. M7
builds it over a `HostSeam` port and proves it with a fake host that has its own database and clock.
`installOnHost` answers `automation.host_not_autonomous` for a host without the opt-in. `host_installs`
and the `host.*` events stay with L24b, and M10 repeated the criteria with a real host (R4100).

#### 5.13.1 Which automations can be installed

`automations.installOnHost` (local-only) checks, in order, and refuses with
`automation.not_installable` and `params.reason`:

| Condition                                                                                                                                                                                                                                                                                                                                           | `reason` when it fails                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| the host is remote-core with autonomy `on`                                                                                                                                                                                                                                                                                                          | (error `automation.host_not_autonomous` instead; the editor links to Settings → Hosts)                                       |
| trigger is a schedule, a webhook, or an event of an external source (§5.7.1)                                                                                                                                                                                                                                                                        | `desktop_events`: `koda` events happen in this computer's Core, so the desktop fires them; the run can still target the host |
| the agent's runtime runs on the host: native, or an agent CLI signed in there (R59, L05)                                                                                                                                                                                                                                                            | `runtime_unavailable`                                                                                                        |
| the primary model's connection can run on the host (L24b §5.15 provider rules); fallback hops that cannot are dropped from the installed chain and listed                                                                                                                                                                                           | `provider_unreachable`                                                                                                       |
| every integration account the trigger or the agent's grants need can work on the host (L16 §5.11 `allowOnHosts`). For a source that is read with the API credential of the account, that one (L16 §5.13). An account whose tools need this computer anyway (a local MCP server, Postgres) does not keep the automation here: its tools wait (R5135) | `integration_not_allowed_on_host` (the dialog offers to allow it, with L16's warning)                                        |
| `precheck_cwd`, when set, is a path the host reports as existing                                                                                                                                                                                                                                                                                    | `precheck_path`                                                                                                              |
| the automation is enabled and not `needs-confirmation` (§5.15)                                                                                                                                                                                                                                                                                      | `not_confirmed`                                                                                                              |

Every destination is allowed; results are delivered when the runs sync back (§5.13.4).

Two more reasons follow from what other hosts still hold (R4345): `installed_elsewhere` while another
host has the automation, and `removal_owed` while a removal has not reached the last one, which may
still fire.

#### 5.13.2 What is installed

L24b §5.33.4 carries the automation as `AutomationSpecV1` with the template run bundle (agent
snapshot, skills, pinned memory, tools, guardrails, model chain, prices, `credentialRefs`; L24b
§5.15) and stores credentials in the host vault (L24b §5.33.3); budgets run inside L24b §5.33.7's
envelope. L18 defines `AutomationSpecV1`'s content:

| Part             | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| definition       | the §2.1 fields the engine needs (trigger, prompt, destination kind, limits, missed policy, overlap, precheck, filter, `payload_is_request`, `author_kind`, `origin_mode_cap`, `chain_depth`, `handoff_after`), `rev`, the §5.8 handoff source and its `tainted` flag                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| delegate targets | the agent ids an `@Agent` token in a user-written prompt makes `delegate` targets (L19 §5.4); L24b ships their templates (L24b §5.33.2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| memory snapshot  | the agent's active agent-scope entries, untainted or reviewed, for offline `memory_search` (L11 §5.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| knowledge copy   | only with `copyKnowledge` (L13 §5.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| trigger account  | the account whose events it follows, with what the source reads them with: the sign-in, or the separate API credential with the places it may go to (L16 §5.13). No agent gets the account by this                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| repositories     | for a trigger of GitHub, GitLab or Bitbucket: where each repository is that it follows (service, server, path, object format, default branch). The host has no copy of them. When the trigger means every open one, these are the ones that are open at the desktop now, and another one that is opened later is a new content (R5133)                                                                                                                                                                                                                                                                                                                                                                                                                       |
| intake seed      | for event triggers an `AutomationIntakeV1` (§5.13.3) built from the desktop's intake: the `event_polls` cursor and ETag, the `event_items` rows of the scope, and as `handled` `key` entries the shared `event_keys` of the last 30 days (receiver-scoped keys and `dlv:` reservations are not copied, §5.7.3), from which the host's **own** intake starts; the host stores those entries as `automation_handled_keys` of this automation, never in its `event_keys`, so another automation already installed there still receives them; for a webhook trigger the `delivery` entries of the desktop's `webhook_deliveries` rows within retention, written into the host's `webhook_deliveries`; for the webhook path the host's own subscription (§5.13.3) |

The **desired state** (`installed`, `paused` with its reason, `removed`), the lease and the agent's
pause and archive are not part of the definition and do not bump `rev`: they travel through the
reconcile call of §5.13.4 (R78). A desktop edit of a definition field (`handoff_after` included:
"Start fresh" and `confirmAuthor` reach the host this way), of the agent (instructions, model,
grants, permissions), of a skill it uses, or of its memory snapshot inputs bumps `rev` (L24b sends
the update; the host applies it between runs, never inside one).

#### 5.13.3 Hand-over without double fires

The one-side-fires rule and its fence are L24b §4.8 (`resume_after`, `lastScheduledAt`, holding
until the install is confirmed, no desktop fire while a removal is owed). L18 adds what is specific
to triggers:

- **`AutomationIntakeV1`** (owned here; edge4#8, R82, work5#1): `{ automationId,
lastScheduledAt, handled: ({ form: 'key', source, accountId, dedupKey, at } | { form: 'value',
source, accountId, itemId, field, toValue, at } | { form: 'delivery', deliveryId, outcome:
'accepted' | 'filtered', at })[] (≤ 30 days; `delivery`entries within the scheme's`webhook_deliveries` retention), cursors: { resource, cursor, etag?, vendorVersions }[],
firedThrough }`. `handled` lists every event the host ran or filtered for this automation: a
  shared dedup key (§5.7.3) in `key` form, a field change of a source whose keys are
  receiver-scoped in `value` form (its receiver-scoped key is never sent), and each webhook
  delivery id the host's listener accepted or filtered for a webhook trigger in `delivery` form.
  `firedThrough` is the time up to which the host handled events for it: the moment it stopped the
  install. The desktop sends one at install (the seed above); the host returns its own in the
  reconcile answer whenever the desired state is `removed` or the desktop took over, and the
  desktop adopts it in the transaction that moves the record back to the desktop:
  `last_scheduled_at = max(desktop, host)`, every `key` and `value` entry into
  `automation_handled_keys` (`through = firedThrough`), and every `delivery` entry into
  `webhook_deliveries` (`expires_at` = its `at` + the scheme's retention) before the desktop token is
  served again. Nothing is written into the desktop's `event_keys`: that row gates an event for every
  desktop trigger and task link on the resource, and the desktop's intake may not yet have observed
  what the host handled (automations #1). After that a desktop event is skipped for this automation
  only, when its shared key was handled, or when a `value` entry names the same item, field and new
  value and the desktop's previous stored observation of the item (the event's `previousObservedAt`, §2.6) is at or before `firedThrough`
  (the entry is consumed, §5.7.3 step 5); a delivery retried by the sender to the desktop URL
  answers 200 duplicate (§4.3 step 7). Deferred home calls never travel in it; they have their own
  replay step (§5.13.5).
- **Events that nobody fired** (R4642). In the transaction that takes the automation back, the
  desktop looks again at the events it stored between the install and the return, from 15 minutes
  before `firedThrough` on, for this automation only and with the handled keys above. An install the
  host never confirmed counts from the moment it left. When the host had it and returned nothing,
  nobody can say how far it came and no event is looked at again. The desktop remembers earlier
  stays, so an event of one that is still in front of its consumer when the automation leaves again
  stays the host's.
- **Bounds of what comes back** (R4343). The desktop parses it, moves its times to its own clock, and
  leaves out entries that are older than 30 days or more than 15 minutes ahead. The rows of
  `event_items` do not travel in either direction (R4342).
- **Missed runs across the hand-over.** The host applies §5.2 from `resume_after`; occurrences
  held while the install was unconfirmed are the host's to fire or skip, never the desktop's.
- **Event intakes stay separate** (R82). While installed, the host polls and receives with its own
  cursor, its own `event_subscriptions` row (`receiver = 'host:<id>'`, its own token and secret, the
  host's address) and its own `event_keys`. The desktop's intake on the same resource, with its own
  subscription, keeps serving the desktop's triggers and task links (L17) unchanged; its `triggers`
  consumer skips the installed automation while the desktop may not fire it (§4.4). Nothing is
  re-pointed: a Koda-registered vendor hook gets a second registration for the host (every source
  of §5.7.1 accepts several hooks per resource; m5-verify records the limit), and a manual hook shows
  a second URL to paste. When no other desktop trigger or link needs the resource, the desktop's
  intake follows §4.5's 7-day removal.
- **Webhook triggers.** While installed, the trigger's URL is the host's (L24b §5.33.6,
  `autonomy_webhook_base`) with its own token; the desktop listener answers 404 for the desktop
  token. The desktop token is kept, so moving back needs no change at the sender when the user
  points the sender at both URLs (the editor says so). Because such a sender retries the 404s to the
  desktop URL, the host's accepted and filtered delivery ids come back as `delivery` entries and
  reserve those ids on the desktop before its token is live again, so a retry of a delivery the host
  ran starts no second run (automations #3).
- **"Take over now"** (L24b `hosts.takeOverAutomation`, dialog key
  `automations.force_takeover_risk`, which states that both sides may fire until the host
  reconnects, and that events and occurrences the host handled in the meantime are the host's):
  with the host unreachable, the take-over transaction sets `last_scheduled_at = now` and
  recomputes `next_run_at`, as "toggle on" does (§4.1), and the desktop starts matching events for
  the automation from its own intake from the take-over time on (creating that intake if none
  exists; its first poll stores the cursor and fires nothing, §5.7.2; items it then meets without a
  stored row follow §5.7.3 step 3.0). It records one `skipped` (`missed`) summary row with
  `trigger_ref = 'takeover:<at>'` for the interval from the host's last reconcile to the take-over,
  standing for the events only the host saw and for the schedule occurrences in that interval
  (`missed_from`, `missed_to`, and `missed_count` for a schedule); no missed-run policy (§5.2) applies to that interval
  (work5#5). The desktop may fire from the take-over on. At reconnect the host's
  `AutomationIntakeV1` is stored as above (never into `event_keys`);
  a synced host run whose `occurrence_key` equals a desktop run's is stored as a duplicate:
  `scheduled_at = null`, `local_occurrence = null`, `trigger_ref = 'host-dup:<arn>'`,
  `dup_of_run_id` = the desktop run (`AutomationRun.duplicateOf`), shown as "Also ran on <host>";
  nothing is hidden or merged away.

#### 5.13.4 Desired state, reconcile and sync back

L24b §5.28 owns the reconnect sequence and §5.33.9 the transport (R77): one reconcile call per link
carries, per install, the desktop's desired state and the host's observed state, and the run sync
that follows brings host-fired runs (every terminal state, sub-agent and worker runs included),
creates their mirrors and brings their ledger rows. L18's side:

1. **Desired state** (R78). The desktop holds it, derived from the automation's `enabled` and
   `paused_reason` (§4.1) and its agent's state: `installed`; `paused` with the reason (`user`,
   `failures`, `needs-confirmation`, `integration`, `secret`, `import`, `agent-archived`,
   `agent-missing`, or `agent-paused` while the agent is paused, L10 §4.1, where the desktop itself
   only skips occurrences); or `removed`. The lease is the host's (R78, L24b §5.33.4,
   `autonomy_max_offline_days`, chosen when autonomy is turned on: 30 days by default, or "until I
   change it"): every reconcile renews each install's `leaseUntil`. Every change
   is owed until the host confirms it (`controlOwed`). The host stops firing at once when it
   receives `paused` or `removed`, and when its lease ran out without a reconcile.
2. **Observed state.** The host reports `{ state, lastScheduledAt, consecutiveFailures,
pausedReason?, generation }`. Merge: a pause wins from either side — a host auto-pause
   (`failures`) is adopted by the desktop (§4.1) and a desktop pause is owed to the host; re-enabling
   is only the desktop's, so a host report of `installed` never clears a desktop pause.
   `last_scheduled_at` becomes the larger of the two; `consecutive_failures` the host's while the
   host fires. Configuration is always the desktop's (`rev`).
3. **Insert.** Each synced run is validated (Zod; the automation must have an install record for
   that host in any state, a removed record not yet deleted included, L24b §2.8, §4.6 rule 5, §5.27)
   and inserted with the host's `arn_` id, `origin = 'host'`, `host_id` and
   its `occurrence_key`; the unique keys of §2.2 make a re-sync insert nothing, and a duplicate of a
   desktop run is stored as in §5.13.3.
4. **Delivery.** Each terminal run is delivered to its destination now, with the note "Ran on
   <host> on <time>" (key `automations.ran_on_host` `{ host, at }`; `at` is an instant, and the client
   writes it in the zone and clock of its reader, R5734) and the run's taint (§5.8), and `delivered_at`
   is set; failures create the usual inbox `failed` item. Results of runs older than 7 days go to the
   history only (no inbox flood after a long absence) and one inbox notice counts them.
5. **Run now and test.** For an installed automation, `runNow` and `test` are dispatched to the host
   while its link is up (the run is the host's, synced back as above) and refused `host.offline`
   while it is down; the dialog offers "Take over now" instead. This computer checks the kill
   switch, the agent, the overlap and the hourly limit first, exactly as for a run of its own.

`automation.host_runs_synced` is emitted once per sync.

#### 5.13.5 Running while the desktop is off

- **Schedule.** The host Core runs this engine (§4.1–§4.3, §5.1–§5.12) with the automation's `tz`;
  its boot service (L24b §5.33.5) restarts it after a host reboot, and §5.2 covers the host's own
  downtime. The desktop's downtime does not matter, within the install's lease.
- **Events.** Polled by the host with the credentials in its vault through its own intake;
  webhooks reach the host Core's own listener (§4.3, §5.5; L24b §5.33.6) at its own subscription
  (§5.13.3). Relay ingress needs the desktop and is not used for installed automations; the host's
  address is.
- **Home services (R70 4, R77).** For every host run while its Core link is down (dispatched or
  fired by the host), reads use what the host holds: pinned memory, the memory snapshot, the
  knowledge copy, skills. Writes — `remember`, `forget_memory`, `create_skill`, `revise_skill`,
  `task_create`, `task_update`, `task_comment`, the routine tools, `delegate` — are **deferred**: the
  host records each with, at call time, `{ callId, runId, rootRunId, taint, instructionSource,
unattended, mode, chainDepth }` (L24b §5.19), the model receives `{ status: 'deferred' }`, and at the next link they
  are replayed after the run sync (L24b §5.28 step 6) through the same `home.*` procedure. The desktop
  decides each with its own L09 and the owner's rules, using the **caller's recorded provenance**
  with taint = the stricter of the recorded and the desktop-known value (R77, R79); approvals
  included. A replay that is denied or fails is never dropped: it becomes a needs-you item with the
  payload (L25 §5.13, event `host.deferred_needs_user`). Reads only the desktop can answer fail
  with the retryable `host.home_unreachable`. Each owner states its tools' deferred behaviour (L11
  §3.3, L12 §3.3, L13 §5.10, L17 §3.4, L19 §5.4; §5.15 here).
- **Delegation** to installed delegate targets runs on the host (L24b §5.32, L19 §5.4); to any other
  agent it is a deferred write (L19 §5.4 decides what a replay does when the caller has ended).
- **Approvals** wait on the host and follow L09's unattended expiry, then the §4.2 stall rule.
- **Kill switch, lease and orphan timer** are L24b §5.26 and §5.33.8 (`autonomy_max_offline_days`,
  renewed at each reconcile, §5.13.4). A stop at the lease or the orphan timer is an observed state
  the host reports, never adopted as a desired pause (L24b §4.8 rule 2; only a `failures` auto-pause
  is adopted, §4.1). An automation the host stopped firing at the lease resumes at the next
  reconcile, and after the orphan timer at the first reconcile after the vault is re-pushed, as
  "toggle on" (§4.1: `last_scheduled_at = now`), so the stopped period is never replayed.

#### 5.13.6 What the user sees

The editor's host picker shows, for a host with autonomy on, the switch "Run on <host> even when
this computer is off" (`installOnHost`, desktop only) with the host's lease stated ("runs on <host>
for up to <n> days without this computer", or "until you change it"; set on the host's autonomy
panel, L24b). Before the Core has said the lease nothing is promised: the dialog shows that it loads
and takes no yes, and an answer that fails is shown with its reason (R5572). Turning it on first
shows what goes there (`hostCopies`, R5135): the memory with its
count and size; every item of the agent's knowledge, to tick the ones that may be on hosts (L13
§5.10); every account with what it does there (L16 §5.11), with "Allow on hosts" and a sign-in for
the host where that is missing; the MCP servers whose tools wait for this computer; the models that
the host cannot reach and that so do not take over there; and the reason of §5.13.1 when it cannot go
yet. An installed one shows the install state, the error of a version that did not arrive, the
webhook URL on the host, "Last synced <time>" and the lease end. While a desired state is owed the
automation row and editor show it: "Pause will reach <host> at the next link" (key
`automations.pause_owed`), "Start fresh applies on <host> at the next link" (§5.8), "Removal will
reach <host> at the next link"; the editor and the host's card offer "Take over now", which first
says that both can run it until the host is back (`automations.force_takeover_risk`). An install that
never reached its host has "Run on this computer instead", without that risk. For a host with autonomy
off the switch is replaced by a link to turn it on in Settings → Hosts, where L24b states the risk. A
saved routine has the same panel in its dialog, for the hosts that run on their own; it chooses no
other host (§1.1). The status bar
and inbox items are L22 §5.8 and L25 §5.2.

### 5.14 Chat bridges: Telegram, Discord, WhatsApp (L16)

Bridge accounts (L16 kind B) deliver inbound messages to this module's bridge port through
`bridgeUpdates(accountId)`: Telegram by long polling, Discord over its Gateway WebSocket (the
§5.7.2 stream path, resumed after a drop and gaps read back through REST), WhatsApp by webhook to a
reachable address (§5.7.2; without one the bridge is outbound-only and the drawer offers the three
ways to get an address). A gateway connection that is being left sends nothing more, and a heartbeat
that cannot be sent ends the connection, which is then resumed (R5753). Each bridge account is bound to one agent (L16 account access). The rules
below are the same for the three; a "chat" is a Telegram chat (private or group), a Discord channel,
thread or DM, or a WhatsApp conversation; a "sender" is the vendor's user id of who wrote the
message.

1. **Pairing.** `bridge.startPairing` (desktop only) returns an 8-character code valid 10 minutes,
   stored hashed. A user who sends `/pair <code>` to the bot (Telegram, Discord DM) or the WhatsApp
   number is added to `bridge_pairings` with the `isOwner` value chosen when the code was made
   ("This is me" or "Someone else"). Wrong codes are counted; 5 wrong codes in 10 minutes invalidate
   the open code. In a group a code pairs nobody. A right code there was read by everybody, so it
   ends at once and the bot says so in the group (key `bridge.code_exposed`); a wrong one gets no
   answer and is not counted (R4645). Pairings never travel in an archive: the export empties both tables, and `import.sanitize` (L02 §5.10) deletes every
   `bridge_pairings` and `bridge_codes` row and lists the affected bridge accounts in the import
   report ("pair again"), because an archive could otherwise name any sender as an owner
   (storage-secrets #6).
2. **One conversation per account, chat and sender** (R80, work4#6). A message from a paired sender
   becomes a user message in the conversation of `bridge_chats` for `(account, chat, sender)`: a
   `dm` with the bound agent, L06 `origin = 'bridge'`, created on first use through L06 §5.3 rule 8
   with `external_thread_key = '<acc_id>:<chat_id>:<external_user_id>'`. Two paired senders in one
   group chat therefore have two conversations, and an owner pairing never shares a session with
   any other sender: in a group the owner's messages are `owner` instructions in the owner's own
   conversation, and an outsider's are `external` in theirs. The run: principal `system`,
   `unattended = 1`, `instruction_source` `owner` for an owner pairing, `external` otherwise (L09
   §5.6.1 maps a chat-bridge message so; `external` then requires audience `anyone` and applies L09's
   restrictions). A non-owner sender's message to an agent whose audience is not `anyone` starts
   nothing: it is dropped and counted with reason `audience` (`bridge_drops`), and the drawer shows
   the count with a link to the agent's audience setting; `bridge.startPairing { isOwner: false }`
   already returns `hint: 'audience'` for such an agent, so the pairing dialog says so before a code
   is shared (automations #17). A non-owner sender's message to an `anyone` agent whose session
   runtime has an `approval`, `scope` or `denylist` row not covered by an `external_runtime_acks`
   entry (L09 §5.6.1 item 2, L10 §5.5.1; letters recomputed for this message) is dropped the same
   way with reason `audience`; its `bridge.message_dropped` carries `agentId`, `runtime` and
   `target`, from which L25 raises one inbox item whose "Review" opens the `audience = anyone`
   dialog.
3. **What the run sees of the chat.** Its history is its own conversation only. In a chat with more
   than one participant, the run's input also carries the chat's visible messages since this
   sender's previous message (at most 20, ≤ 8,000 chars), inside untrusted-data delimiters with each
   author's display name; they are never stored as turns of the conversation and taint the run (L09
   §4.3). Where they come from depends on the vendor (work5#6): **Discord** reads them through its
   REST channel-history call at the time of the message; **Telegram and WhatsApp** have no history
   call, so the bridge keeps a per-chat buffer of the group updates it itself received
   (`bridge_chat_buffer`, §2.3: the newest 20 messages or 8,000 chars, none older than 24 h, deleted
   with the account) and reads them from there. Buffered messages of unpaired participants are
   context only — untrusted, never a turn, never a trigger — and are still counted as `unpaired`
   drops. On Telegram the bot receives other members' group messages only with its privacy mode off
   (L16 §5); with it on, the buffer holds what the bot was sent. Nothing an owner run produced that
   was not posted to the chat is visible there.
4. **Mentions.** `@Name` in a bridge message is plain text: it never reaches L06 §5.3 rule 6, so a
   sender can address only the bound agent.
5. **Inbound attachments.** Images, files and voice notes are downloaded through the vendor API and
   stored as uploads of the bound agent under L14 §5.11 (limits, MIME checks, quota, retention);
   they are attached to the user message as untrusted content, and one over the limits is replaced
   by a notice naming it. A voice note is transcribed only when the account's
   `bridge_settings.transcribe_voice` is on (R80; L14 §5.11 owns the opt-in, the provider, the
   ledger purpose and the budget check); otherwise it is attached as audio with the notice
   `bridge.voice_not_transcribed`.
6. **Per-sender limits** (work4#7). Each `(account, chat, sender)` accepts at most
   `sender_hourly_limit` messages per rolling hour (default 30) and holds at most `sender_queue_limit`
   messages waiting as queued inputs of its conversation (default 5, L06 FIFO). A message over
   either limit is dropped and counted (`bridge_drops`, reason `rate`), and the sender gets one
   reply "slow down" (key `bridge.slow_down`) per hour at most.
7. **Agent paused or archived; kill switch.** While the bound agent is paused, the message is stored
   and its run is held `agent-paused` (L06), starting on resume within the queue limit. While it is
   archived, the message is dropped and counted (reason `agent-archived`; no run starts for an
   archived agent, L10 §4.1) and the account drawer shows "Agent archived". While the kill switch is engaged, messages
   are dropped and counted (reason `kill-switch`), and each sender gets one notice per engagement
   (key `bridge.paused_notice`); nothing is replayed on release. Each of these is a `dropped` or
   `queued` answer of the engine's delivery port, never an exception (L06 §5.3 rule 8, R4125).
8. **Outbound.** The agent's final reply in that conversation is sent back to the same chat,
   addressed to that sender (Telegram `reply_parameters`, Discord message reference, WhatsApp to
   the sender), split at the vendor's limit (Telegram 4,096, Discord 2,000, WhatsApp 4,096
   characters) with Markdown converted to the vendor's formatting where it has one. **Files**: an
   artifact the reply links or a file the run wrote is sent as an attachment when the vendor
   accepts it (≤ the vendor's size limit), else as its name. Sending is the account's reply tool
   with class `send`; L09 §5.6.4 decides it (R80, work4#7): pre-authorised as a reply in place for
   text and for files the same run created (for an external sender's run they live under
   `<outputDir>/external/<cnv_id>/`, the only file root it has, L09 §5.6.1), and an ask for any
   other file (owner pairing: a normal
   approval; external sender: an approval the owner answers). WhatsApp replies outside its 24-hour
   customer-service window need an approved template; the bridge then sends the template the user
   chose in the account drawer, or holds the reply with an inbox notice.
   **Template (R4303)**: Meta's list of templates gives the status, the text and the variables. Only
   an `APPROVED` one in the chosen language is sent. With no variable it is sent as it is. With
   exactly one variable, in the body, the reply fills it: on one line, because Meta refuses line
   breaks, tabs and more than four spaces in a row, and shortened so that the body keeps 1,024
   characters. A template with other variables cannot be filled, so the reply is held as if none was
   chosen. A reply that was held, or that a template did not carry whole, is sent once the person
   writes again and the window opens, for at most 7 days; choosing a template sends the held ones.
   **State (R4301)**: the drawer shows what the transport last saw. `off`: the account is not
   connected or has no agent. `conflict`: another program reads the same Telegram bot (409).
   `no-address`: WhatsApp cannot reach this computer, so the bridge only sends. `failed`: the vendor
   refused the bot, and only a change of the account starts it again.
   **Waits (R4304, R4308, R4310, R4737)**: a reply whose answer was lost is never sent again; one inbox
   item asks the person to look. An account that was told to wait sends nothing before that time and
   goes on by itself after it, also when the wall clock is a little behind the timer or was set back,
   also no notice of rules 5 to 7: a notice of that time is left out, not kept for later. A
   received message is stored before it is confirmed and waits until its run is queued: at most 500
   for an account, 24 hours and three tries, where a locked vault or an agent without a model uses
   up no try.
9. Disconnecting the account (L16) deletes its pairings and stops polling; conversations stay.
   Unpairing a sender keeps that sender's conversation, archived. When the user deletes the
   conversation of a paired sender, the next message starts a new one (R4700).

Unpaired senders' messages are dropped and counted (`bridge_drops`, reason `unpaired`): they start
nothing and become no turn; in a group chat on Telegram or WhatsApp they may still sit in
`bridge_chat_buffer` as context for rule 3. Every drop reason emits `bridge.message_dropped` at most
once per hour per chat and reason.

The Integrations catalogue's "Webhooks" entry (L16) opens New automation with the webhook trigger.

### 5.15 Agent routine tools (R55, work3#6)

L08 §5.10 registers the schemas of `routine_list`, `routine_create`, `routine_update`,
`routine_delete` and `routine_run_now`; their risk classes, the protected-write ask (persistence
`routine`, L09 step 17 and §5.15 effect 2) and their absence from external-instruction runs are
L09's. This section owns their effect.

| Tool              | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routine_list`    | routines of the calling run's agent: id, name, enabled, trigger, next run, author                                                                                                                                                                                                                                                                                                                                                                  |
| `routine_create`  | `routines.create` as `agent:<id>` for the calling run's own agent only. A schedule trigger `{ cron, tz }` (§5.1 rules) is created **enabled**. An event or webhook trigger is accepted but created paused (`needs-confirmation`): it opens an inbound channel, so it fires only after the user confirms it at the desktop (below). Destination the agent's DM, no precheck, no host, `payload_is_request = 0` (only `local-desktop` sets it, §2.1) |
| `routine_update`  | patch of `name`, `instruction` (the prompt) or the trigger of a routine of the caller's own agent; changing the trigger to an event or webhook, changing an event filter, or changing the prompt of a routine whose trigger is event or webhook pauses it (`needs-confirmation`) as below and bumps `rev`                                                                                                                                          |
| `routine_delete`  | deletes a routine of the caller's own agent                                                                                                                                                                                                                                                                                                                                                                                                        |
| `routine_run_now` | `automations.runNow` on a routine of the caller's own agent, with the rules below                                                                                                                                                                                                                                                                                                                                                                  |

Another agent's routine, a workspace automation or an unknown id is refused `guardrail.denied` with
the reason `routine_owner`: one answer, so the tool does not say which ids exist. On a remote-core host run (R58) the tools call the desktop
through `home.routines.call { rootRunId, runId, callId, tool, input }` (L24b §3.2), which applies
this section on the desktop with the host run as the calling run, decided by the desktop's own L09
(R79). While the link is down `routine_list` fails with the retryable `host.home_unreachable` and
the writes are deferred (§5.13.5: `{ status: 'deferred' }`, replayed with the same `callId` at the
next link and decided by this section with the caller's recorded provenance: its taint, mode and
`chain_depth` at call time, taint the stricter of recorded and known, R77); this holds for every
host run, dispatched or fired by the host on its own.

**Provenance.** `routine_create`, and a `routine_update` that changes the prompt or the schedule,
are provenance writes: they set `author_kind = 'agent'`, `author_run_id` = the calling run,
`origin_mode_cap` = its effective mode and `chain_depth` = its `chain_depth` + 1. Provenance is
monotonic (as for tasks, L17 §5.13): on a routine that already has `author_kind = 'agent'` a
provenance write sets `origin_mode_cap` = the narrower of the current cap and the run's effective
mode and `chain_depth` = the larger of the current depth and the run's depth + 1, so a clean run
that reschedules a routine a tainted run wrote never widens its cap or lowers its depth; only
`confirmAuthor` (below) clears them (automations #11).

**Inbound triggers written by an agent** (R58, work4#1). A routine with an event or webhook
trigger that an agent wrote, or whose trigger, filter or prompt an agent changed, is `paused` with
reason `needs-confirmation` and its `rev` is bumped, so a host copy stops firing the old prompt as
`owner` at its next reconcile (§5.13.4; the pause is owed like any). No webhook token or secret is
generated while a new one is in that state, so no URL exists; a routine that already had a token and
secret keeps them, but the listener answers 404 for them until it is confirmed. "Toggle on" refuses it with `automation.needs_confirmation`; only `confirmAuthor` at
`local-desktop` enables it, after the editor shows the prompt, the trigger, the filter and the
statement (key `automations.confirm_inbound_risk`) that anyone who can reach that event source or
URL can then start this routine. Confirming clears agent provenance (below), sets
`handoff_after = now` (no run made before the review seeds the next; "Start fresh" is the same
action), and generates the webhook token and secret when none exist. A write whose new
depth would exceed L09's chain-depth limit (`guardrails.tasks.maxChainDepth`, L09 §5.6.3) is
refused `guardrail.denied`. Provenance is cleared only at `local-desktop`, where the editor shows
the full prompt and schedule: by `routines.update { confirmAuthor: true }`, or by a user edit of the
prompt of a scheduled routine saved there (which carries `confirmAuthor` implicitly; an event or
webhook trigger needs the explicit one, R4321). Either sets `author_kind = 'user'`,
clears the other three columns and sets `handoff_after = now`. It is a widening, so local-only (`accessFor`, L01): an edit
from a device keeps agent provenance, because the agent's text may still be in the prompt.
`routine_delete` needs no provenance.

**Runs of an agent-written routine** (`author_kind = 'agent'`), whatever the cause (schedule,
event, webhook, Run now; §5.9): `instruction_source = agent`, tainted from the start, effective
mode capped at `origin_mode_cap`, `chain_depth` = the routine's (§5.9, §5.12; R55). They pass the
audience check at every audience (L09 §5.6.1 row for the agent's own routine, work4#20). The DM
delivery and run history are as for any routine.

**`routine_run_now`.** The run's initiating principal is `agent:<id>`, cause `manual`, unattended,
`instruction_source = agent` (L09 §5.6.1 maps `agent:*` to `agent`; accepted at every audience,
work4#20), starts in the calling run's
taint state at least (tainted from the start for an agent-written routine), its mode is capped at
the calling run's effective mode, `chain_depth` = the calling run's + 1 (refused
`guardrail.denied` when that exceeds the chain-depth limit above), and it counts in the per-routine
and the workspace hourly limits (§5.10).

**Limits.** At most 5 routine writes (`routine_create`, `routine_update`, `routine_delete`
together) per run, counted over the run and its workers from the stored calls (R4328), then
`guardrail.denied`; the 20-routine cap per agent (§2.1) applies; the 5-minute
minimum interval of §5.1 applies. `automation.created`/`automation.updated` with `author = agent`
put a notice in the inbox (L25) and a row in the agent's activity (L10), so the user sees every
routine an agent wrote.

**Adopted imports** (R4120). In the transaction of an agent import, and at its start, the automations
module turns the routine manifests that an
earlier version kept in `agent_imports` (L10 §2) into rows, in one transaction: a fresh `rtn_` id,
`enabled = 0`, `paused_reason = 'import'`, `author_kind = 'user'`, `overlap = 'skip'` and
`missed_policy = 'run-once'`. A trigger it cannot parse stays in the import report. It deletes each
manifest it consumed, so the step runs once. Enabling follows the `import` row of §4.1.

### 5.16 Vendor webhook registration

`eventSubscriptions.register` creates one `event_subscriptions` row per watched resource and receiver and then:

| `registration` | Steps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `koda`         | Koda calls the vendor's hook API (GitHub and GitLab through L20 `EventSource.registerHook`; Linear `webhookCreate`; Jira REST webhooks; Stripe `webhook_endpoints`) with the URL `<address>/events/<token>`, only the events the triggers and links need, and a secret: Koda's own 32 random bytes where the vendor accepts one, else the secret the vendor returns, stored in the vault. `vendor_hook_id` is kept to update and delete it. Needs the permission the guide names; without it the call fails `integrations.scope_missing` and the dialog offers `manual`. |
| `manual`       | Koda shows the URL, the events to tick and, where Koda chooses the secret, the secret (local-only reveal, L03); where the vendor generates it (Slack, Sentry, Linear manual hooks), a Secure Form for `setSecret`. Slack gets the updated app manifest to paste. Gmail gets the `gcloud` commands for the topic, the push subscription and the `users.watch` call Koda makes once the topic exists.                                                                                                                                                                      |

Then `verify` asks for the vendor's test delivery where it has one (GitHub ping, Stripe test event,
Slack `url_verification`), or waits for the first real delivery (§4.5). Changing the reachable
address of a receiver updates that receiver's `koda` registrations only (the desktop's address for
`desktop` rows, a host's address for its `host:` rows); `manual` ones go back to `pending` with an
inbox notice listing them. **Host receivers** (R82): `installOnHost` of an event automation whose
desktop subscription is `koda` registers a second vendor hook for the host's address in the same
user command (the host's own token and secret, stored in the host vault through L24b); with a
`manual` desktop subscription the install dialog shows the host's URL to paste as a second hook, and
the host polls until it is verified. A host row is removed once the host confirmed the last
removal that needed it (§4.5). Removing the last trigger and task link that needs a subscription deletes a
Koda-registered vendor hook after 7 days (so a quick edit does not churn the vendor). Agents never
register or remove hooks: only the user's commands above do, and `register` from a device needs an
approval (`remote-with-approval`), because it changes a third-party system.

**A removal that the vendor did not confirm** (R4644). The row goes at once, because nothing in Koda
waits for it, and the address answers 404 from then on. What is needed to remove the hook stays in
`meta` (source, account, resource, `vendor_hook_id`; no secret) and the removal is tried again after
1 minute, then at twice the time up to every 6 hours, for 30 days or until the account is removed.
"Delete everything" tries these too and lists them in its results.

**Delete everything** (storage-secrets #21). L18 offers `EventsPort.removeVendorHooks()`, which
L02 §5.11 step 2 calls before the two `revokeAll()` calls (the hook APIs need the grants): it
deletes every `registration = koda` vendor hook of every receiver through its `vendor_hook_id`
(5 s per hook, best-effort) and returns one result per subscription for the wipe's `results`.
`manual` hooks, which Koda cannot delete, and the WhatsApp webhook set in the user's own Meta app
(L16) are returned as "remove by hand at <vendor>" entries. Koda registers no other chat-bridge webhook (Telegram
long-polls and Discord uses the Gateway, L16 §5.2), so this one call covers every vendor hook and
chat-bridge webhook L02 §5.11 step 2 names.

## 6. Failure and recovery

| Failure                                                              | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                   | User sees                                                               |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Invalid cron/tz on load (data damage)                                | automation paused (`user`) by the first scan that meets it, error logged; it lists no next times and hides no other row; turning it on answers `automation.invalid_tz` or `automation.invalid_cron` until the schedule is edited (R4711)                                                                                                                                                                                                                    | Paused tab                                                              |
| Agent's provider unavailable                                         | run `failed` `provider.*`; counts toward auto-pause                                                                                                                                                                                                                                                                                                                                                                                                         | run row error, inbox `failed`                                           |
| Run exceeds max time                                                 | L06 cancel; `failed` `automation.timeout`                                                                                                                                                                                                                                                                                                                                                                                                                   | run row error                                                           |
| Run held too long                                                    | L06 cancel; `failed` `automation.stalled`; counts toward auto-pause                                                                                                                                                                                                                                                                                                                                                                                         | run row error, inbox `failed`                                           |
| Agent paused                                                         | occurrences `skipped` (`agent-paused`), no runs                                                                                                                                                                                                                                                                                                                                                                                                             | skip rows                                                               |
| Kill switch engaged                                                  | occurrences and deliveries `skipped` (`kill-switch`, collapsed per hour); webhook-trigger deliveries (`/hooks/`) answered 503 without reserving the delivery id; event-subscription deliveries (`/events/`) are stored and their triggers skipped like polled events (§4.3)                                                                                                                                                                                 | skip rows; the sender's retry runs on release                           |
| Agent archived                                                       | its routines and the automations targeting it paused (`agent-archived`); restored on unarchive (§4.1)                                                                                                                                                                                                                                                                                                                                                       | Paused tab with the reason                                              |
| Destination conversation deleted                                     | delivered to inbox instead; destination reset                                                                                                                                                                                                                                                                                                                                                                                                               |                                                                         |
| Listener port in use                                                 | next 10 ports tried; if none, webhook automations show `reachability: 'local'` and `automation.listener_failed` is emitted (inbox `failed`). When `automations.webhookBaseUrl` is set and the bound port differs from `automations.webhookPort`, the tunnel still forwards to the old port: `automation.listener_failed { port, code: 'port_moved' }` is emitted and webhook automations show `reachability: 'local'` until the configured port binds again | inbox item                                                              |
| Poll 401/403                                                         | L16 marks account; automations paused `integration`; L17 links `disconnected`                                                                                                                                                                                                                                                                                                                                                                               | inbox `failed`                                                          |
| Poll 5xx / network                                                   | backoff; no runs lost (watermark not advanced); `sync_jobs` row `failing`                                                                                                                                                                                                                                                                                                                                                                                   | status bar sync item                                                    |
| Desktop off while a host is up                                       | nothing fires, unless the automation runs on the host (R62, §5.13); missed policy on return                                                                                                                                                                                                                                                                                                                                                                 | skip or catch-up rows                                                   |
| Webhook signature failures (5 in 10 min) or vendor disabled the hook | subscription `failing`; triggers fall back to polling at once; no event lost (cursor)                                                                                                                                                                                                                                                                                                                                                                       | inbox `failed` (`integration.events_failing`); "Polling" on the trigger |
| Vendor history older than its retention after a long outage          | cursor re-seeded; one `skipped` (`missed`) summary row per trigger                                                                                                                                                                                                                                                                                                                                                                                          | the gap in the history                                                  |
| Poll schema mismatch (vendor changed its payload)                    | item skipped and counted; after 20 in an hour the source's webhook and poll paths are marked `failing`                                                                                                                                                                                                                                                                                                                                                      | inbox `failed`; L16's catalogue job flags it                            |
| Install not acknowledged (host unreachable)                          | L24b §4.8: occurrences held; after 24 h the inbox offers "Run on this computer instead"                                                                                                                                                                                                                                                                                                                                                                     | inbox item, "Waiting for <host>"                                        |
| Host unreachable at uninstall                                        | removal owed; nothing fires on the desktop until the host confirms or the user takes over (L24b §4.8)                                                                                                                                                                                                                                                                                                                                                       | "Waiting for <host>" with "Take over now"                               |
| Paused (any reason) while the host is unreachable                    | desired state `paused` owed; the host may fire until it reconciles or its lease runs out; zero host runs after it confirms (§5.13.4)                                                                                                                                                                                                                                                                                                                        | "Pause will reach <host> at the next link", "Take over now"             |
| Host auto-paused an installed automation                             | adopted at reconcile: paused (`failures`, `paused_on = host:<id>`); re-enable only from the desktop (§4.1)                                                                                                                                                                                                                                                                                                                                                  | inbox `failed`, Paused tab                                              |
| Host lost an installed automation (reinstalled, data wiped)          | L24b's reconcile re-sends the install; notice `inbox.host_install_lost`; the gap follows §5.2 from `resume_after`                                                                                                                                                                                                                                                                                                                                           | inbox notice                                                            |
| Deferred home write denied or failing on replay                      | never dropped: needs-you item with the payload, "Apply" / "Discard" (§5.13.5, L25 §5.13)                                                                                                                                                                                                                                                                                                                                                                    | needs-you item                                                          |
| Late webhook with an older item state                                | dropped before the diff by its vendor version, or one re-read when the source has none (§5.7.3)                                                                                                                                                                                                                                                                                                                                                             | nothing                                                                 |
| Bridge sender over its hourly or queue limit                         | dropped and counted (`rate`); one "slow down" reply per hour (§5.14)                                                                                                                                                                                                                                                                                                                                                                                        | dropped count in the drawer                                             |
| Host stopped by its autonomy offline limit (L24b §5.33.8)            | resume at the next link without replaying the gap (§5.13.5)                                                                                                                                                                                                                                                                                                                                                                                                 | Hosts item (L22 §5.8), inbox notice at reconnect                        |
| Wake timer cannot be armed (permission revoked)                      | `automations.wakeToRun` stays on, the failure is logged and shown on the setting (`automations.overview` `wakeFailed`, R5660), until the system takes a timer again or Koda ends; schedules follow §5.4's other ways                                                                                                                                                                                                                                        | the setting's error line                                                |
| Relay ingress unreachable                                            | deliveries fail at the vendor and are retried by it; polling catches the rest (§5.7.2 reconcile)                                                                                                                                                                                                                                                                                                                                                            | subscription `failing` after its rules                                  |
| Crash mid-run                                                        | L06 recovery; run stays linked                                                                                                                                                                                                                                                                                                                                                                                                                              | run resumes or ends `failed` `run.interrupted`                          |
| Consumer throws                                                      | the event stays unacknowledged; tried 3 times in all (§2.5), then passed over with a log; other events do not wait                                                                                                                                                                                                                                                                                                                                          | status bar diagnostics (L22)                                            |

## 7. Security

- Webhook bodies, headers, integration events and events mirrored from hosts are
  attacker-controlled: delimited as data, run tainted from the start (§5.9). Raw payloads are stored
  as blobs and shown only on the run's detail. Only `local-desktop` can mark a payload as the
  request.
- Webhook secrets live in the vault; reveal is local-only (L03). Unknown and disabled tokens get the
  same 404 so tokens cannot be probed; responses are timing-uniform for signature checks. The rate
  check runs before the body is read, so a flood cannot make Koda buffer and hash bodies.
- `github` deliveries without an id are refused and ids are kept 90 days, because that scheme has
  no signed timestamp.
- The listener binds to loopback only; outside reach is opt-in through a tunnel the user sets up or
  through relay ingress with its risk stated (§5.5), never a non-loopback bind. Relayed deliveries
  are verified here, so the relay can read and replay but not forge them; replays are caught by the
  timestamp window or the delivery-id reservation (`webhook_deliveries`, `dlv:` rows, §4.3).
- Integration events are third-party text whatever account wrote them (§5.7.4). Vendor signatures
  are verified with secrets held in the vault (L03), constant-time; schemes without a body
  signature (`gitlab`) are declared weaker in the UI and need both the URL token and the shared
  token. Polling and webhook paths share one dedup table and every delivery id is reserved (§4.3),
  so a replayed delivery cannot fire twice, and a source with no version re-reads the item instead
  of trusting a delivery that differs from the stored state (§5.7.3 step 3.2).
- API credentials for event access are read-only where the vendor allows it; Koda-registered vendor
  hooks are created only by a user command (approval from a device) and only for the events in use.
- Installing on a host copies credentials, a memory snapshot and optionally a knowledge copy to that
  machine: the user turned autonomy on after L24b's risk statement and sees the list of what is
  copied (§5.13.6). The host can only send back rows the namespace check accepts (L24b §5.27); a
  host-fired run is attributed to the host and keeps the automation's taint, mode cap and chain
  depth; deferred writes are decided on the desktop by the owners' rules with the provenance the
  host recorded at call time (§5.13.5, R77, R79): the host never decides, and a write it held never
  gets a cleaner provenance on replay than the run had.
- A pause always wins (R78): it is desired state the host must reconcile before it may fire again,
  and a host that cannot be reached stops on its own at the end of the lease (§5.13.4). Re-enabling
  happens only on the desktop.
- Vendor hooks are never re-pointed (R82): the host gets its own subscription and cursor, so a host
  being away never silences the desktop's intake and the desktop never receives a host's deliveries.
- A result delivered into a conversation carries its run's taint (§5.8), so an injected web page read
  by a nightly run cannot reach a direct-message session as clean text.
- The wake timer carries only a time; its OS task names no automation and runs no command other
  than waking the machine.
- Precheck argv is never passed to a shell; it is set only from the local desktop.
- Chat bridges (Telegram, Discord, WhatsApp): only paired user ids reach an agent; pairing codes
  are single-use, hashed and expire; non-owner pairings are `external` instructions under L09 §5.6.
  Each sender has its own conversation (R80), so one sender's text never reaches a run started by
  another as the owner's words; other messages visible in the chat enter as untrusted data (on
  Telegram and WhatsApp the bridge keeps a short buffer of the group messages it received for this —
  at most 20 messages or 8,000 chars per chat, 24 h, deleted with the account, §5.14 rule 3); files
  the agent sends back go through L09 §5.6.4. Voice transcription sends audio to a provider only
  after the per-account opt-in that names it.
- Hourly limits, the loop guard (in process and through vendors, `vendor_writes`, §5.12) and the
  stall rule bound cost; budgets (L09) still apply per run.
- Taint follows text (R56): the handoff note and `{{last_run}}` are delimited model output, and a
  run seeded from a tainted run starts tainted, so a nightly routine that read injected mail cannot
  start the next night clean with that text in its instruction (§5.8).
- A routine an agent wrote is the agent's instruction, not the user's (R55): it runs as
  `instruction_source = agent`, tainted, capped at its author's mode and counted in the chain
  depth; an inbound trigger (event or webhook) an agent writes never fires, and no webhook URL
  exists, until the user confirms it at the desktop with the risk stated (R58); its `@Agent` tokens
  grant nothing; the user sees every agent-written routine in the inbox and confirms it at the
  desktop before it runs as the owner's (§5.15).
- Payload text never reaches logs (L03 redactor); delivery rows store size and outcome, not bodies.

## 8. Performance

| Item                                         | Budget                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Idle scheduler                               | 1 timer, 0 wakeups between occurrences besides the 60 s clock check                                                 |
| Fire to `queued` row                         | ≤ 10 ms                                                                                                             |
| Webhook verify + commit + 202                | ≤ 50 ms p95 at 256 KiB                                                                                              |
| Rejected request (rate or 404)               | ≤ 2 ms, body not read                                                                                               |
| Event emit overhead                          | ≤ 0.2 ms inside the producer transaction                                                                            |
| Consumer lag at 100 events/s                 | ≤ 1 s                                                                                                               |
| `automations.list` (500 automations)         | ≤ 60 ms; runs per automation fetched with one windowed query                                                        |
| Integration delivery verify + dedup + commit | ≤ 30 ms p95 at 256 KiB                                                                                              |
| Polls                                        | one request per resource and interval whatever the number of triggers and task links; 304/empty pages write nothing |
| Item diff (§5.7.3)                           | one indexed `event_items` read per item                                                                             |
| Host sync of 1,000 runs                      | ≤ 5 s on the desktop writer, in pages of 200                                                                        |

## 9. UI mapping

| UI                                       | Fed by                                                                        | Change required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useAutomationsStore`                    | `automations.*` queries and commands; topics `automations`, `automation:<id>` | `runNow` calls the Core; `extras` (tz, filter, model, max time, skip, conversation) become automation fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `AutomationStats`, `UpcomingStrip`       | `automations.overview`, `automations.upcoming`                                | stop computing from local runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ScheduleFields`, `ScheduleSentence`     | `previewSchedule`                                                             | timezone list extends to every IANA zone; add missed-run and overlap selects under Advanced                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `EventFields`                            | `eventCatalog`, `eventSubscriptions.*`                                        | sources from the Core (every source of §5.7.1, none left out); remove the hard-coded `eventSources`; account picker when an integration has several accounts; scope picker (repo, team, project, channels, label); delivery select (Automatic / Polling / Webhook) with the latency line ("Instant" or "Within about a minute"); "Receive instantly" sets up the subscription (§5.16); "Add an API key to receive events" when `needs = 'api-credential'`; "Treat the event as the request" switch (desktop only)                                                               |
| `WebhookFields`                          | `webhook`, `revealWebhookSecret`, `rotateWebhookSecret`, `setWebhookSecret`   | the mock `hooks.koda.dev` URL and `webhookFor` are removed; show reachability hint; add scheme select, filter field, "Use sender's secret", "Send test", "Treat the payload as the request" (desktop only)                                                                                                                                                                                                                                                                                                                                                                      |
| `AdvancedFields`                         | precheck, max time, model, host, `installOnHost`                              | max time from 2 min to L09's unattended wall-time limit; "Check before running" command field (desktop only); host picker with the `automations.host_needs_desktop` note, or for an autonomous host the "Run on <host> even when this computer is off" switch and its panel (§5.13.6)                                                                                                                                                                                                                                                                                           |
| Settings → Automations                   | settings of §5.4, §5.5, §5.7.2; `eventSubscriptions.list`                     | "Wake this computer to run schedules" with its OS note; relay ingress switch with its risk; list of event subscriptions with state, URL, last delivery (R5641) and Remove                                                                                                                                                                                                                                                                                                                                                                                                       |
| Unattended permissions panel (new)       | L09 rules with `applies_unattended`                                           | lists and edits the L09 §5.14 unattended allow rules (commands, recipients) that apply to this automation's agent; desktop only                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `RunsPanel`, `RunItem`, `RunStatusGlyph` | `automations.runs`, L06 session events                                        | statuses `queued` and `cancelled`; skip reason keys including `agent-paused` and `kill-switch`; error keys `timeout`, `stalled`; "Open conversation" goes to `/chat/<run conversation>?session=<id>`; the row shows `billedUsd`, the detail "≈ $x at API prices"; "Start fresh" (`resetHandoff`)                                                                                                                                                                                                                                                                                |
| Automation row, detail header            | `pausedReason`                                                                | show the reason for automatic pauses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Agent Routines cards                     | `routines.*`                                                                  | same engine; Run now enabled; an agent-written routine shows "Written by <agent>" and, on the desktop, "Review and confirm" (`confirmAuthor`)                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Integrations: bridge drawers, Webhooks   | `bridge.*`; Webhooks entry                                                    | one drawer each for Telegram, Discord and WhatsApp: "Pair a user" dialog (code, "This is me / Someone else"), paired list with Unpair, dropped counts by reason (§2.3 `bridge_drops`), per-sender hourly and queue limits, the state of the connection with the way out of `conflict`, `no-address` and `failed`, for Telegram a note while `readsGroupMessages` is false, for WhatsApp the template (name and language) used after 24 hours, "Transcribe voice notes (audio is sent to <provider>)" switch (desktop only, `bridge.setSettings`); Webhooks opens New automation |
| Host install panel (§5.13.6)             | `hostInstall` (`desired`, `observed`, `controlOwed`, `leaseEndsAt`)           | shows desired and observed state side by side; "Pause will reach <host> at the next link" (`automations.pause_owed`) and "Start fresh will reach <host> at the next link" (`automations.start_fresh_owed`) while owed; the lease end (`leaseEndsAt`; the lease is set on the host's autonomy panel, L24b); "Take over now"                                                                                                                                                                                                                                                      |
| Save toast for the first schedule        | L26 §5.7                                                                      | one-time "Launch Koda at login so schedules run"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Saving a draft (R4728): the form edits a copy. A save sends the fields that this person changed and
no others. The contract takes a trigger as a whole, so the save reads the newest row first and lays
the changed fields of the trigger over it. The time of a schedule is one field (preset, hour, days,
cron), and an event with its service, account and what it watches is one when either side changed
the service. If another window gave it a trigger of another kind, nothing is sent: the form says so
and keeps the draft, a second save replaces the trigger, Discard shows the new one. After the answer
the draft is laid over the stored row in the same way, so what was typed while the save was on its
way stays, and the dialog of a routine stays open for it.

Domain changes: `RoutineTrigger.schedule` gains `tz`, `missed`, `catchUpMax`, `overlap`;
`RoutineTrigger.event` gains `accountId?`, `filter`, `payloadIsRequest`; `RoutineTrigger.webhook`
gains `filter`, `scheme`, `payloadIsRequest`; `AutomationRun.status` adds `queued`, `cancelled`,
plus `skipReason?`; `AutomationRun.costUsd` is replaced by `billedUsd: number | null` and
`equivalentUsd: number | null` (L21 §5.3); `Automation` gains `pausedReason?` (including
`agent-archived`), `modelId?`, `maxRunSeconds`, `skipIfUnchanged`, `precheck?`, `hostId?`,
`runsOnHost`, `hostInstall?`, `eventDelivery?`, `destination.conversationId?`, `webhook?` (with
`reachability` gaining `relay` and `host`); `RoutineTrigger.event` gains `scope?` and `delivery`;
`AutomationRun` gains `origin` and `hostId?`; `Automation` and `Routine` gain `author: 'user' | 'agent'`
and `authorRunId?`.

## 10. Acceptance criteria

1. With a fake clock, a `0 9 * * 1-5` schedule in `America/Sao_Paulo` fires once per weekday at
   09:00 local for 30 simulated days and never on weekends.
2. Killing the Core after the `queued` row commits and restarting produces exactly one run for that
   occurrence.
3. Two scheduler loops racing on the same occurrence create one row (unique key).
4. After 3 days closed, with `overlap = skip` (the schedule default), `skip` records one summary row
   (`scheduled_at` null, `missed_from`, `missed_to`, `missed_count`), `run-once` runs once,
   `catch-up(2)` runs two occurrences and `catch-up(5)` five, in `scheduled_at` order one after
   another with none skipped `overlap`, each with the rest in one summary row; the scan sets
   `last_scheduled_at` to the newest listed occurrence, and repeating the scan (or a restart while
   the catch-up runs are still pending) inserts no second summary row and no further run.
5. A `30 2 * * *` schedule in `America/New_York` fires at 03:00 on the spring-forward day; a
   `30 1 * * *` schedule fires once on the fall-back day (the second 01:30 hits the
   `local_occurrence` unique index); `15 * * * *` fires twice in the repeated hour.
6. Moving the fake wall clock back 2 hours does not refire past occurrences; forward 5 hours applies
   the missed policy.
7. Overlap `skip` records a `skipped` `overlap` run while another runs; `queue` keeps at most 3
   waiting and skips the 4th.
8. The 21st run in an hour with the default limit is `skipped` `rate-limit`; further rate-limited
   occurrences in that hour update the same row's `missed_count`.
9. Five consecutive failures pause the automation with `failures` and create one inbox `failed`
   item; re-enabling resets the counter.
10. Pause a schedule for 3 simulated days, enable it, restart the Core: zero catch-up runs and zero
    summary rows (work#5). The same holds after changing `cron` and after creating an automation.
11. A webhook with a valid `koda` signature returns 202 and queues one run; replaying the same
    delivery id returns 200 duplicate; a timestamp 301 s old returns 401; a bad signature 401; an
    unknown token 404; a 300 KiB body 413.
12. `standard` and `github` schemes verify against vectors from their published examples; a
    `github` request without `X-GitHub-Delivery` returns 400; two id-less `koda` deliveries with the
    same body and different signed timestamps are both accepted.
13. The 61st request in a minute to one token returns 429 without the body being read (the test
    server counts bytes read: 0).
14. Filter `label:bug !author:dependabot /pull_request/base/ref:main` accepts and rejects the
    fixture payloads as tabulated in the test.
15. A GitHub poll returning 304 creates no event; a new `issues.opened` creates one run; re-polling
    the same event creates none; the first poll after enabling creates none; the account's
    `sync_jobs` row exists while the trigger is enabled and is removed when it is disabled.
16. A precheck exiting 1 records `skipped` `precheck` and makes no model call (fake provider call
    count 0); exit 0 with the same stdout as the last `success` run and skip-if-unchanged records
    `unchanged`. When the run after a changed stdout fails, `last_fingerprint` is unchanged and the
    next occurrence with the same stdout runs (not `unchanged`); after it ends `success` the next
    one is `unchanged`. Saving `skipIfUnchanged` without a precheck fails
    `automation.precheck_invalid`.
17. A run whose final text starts with `[[no-update]]` is `skipped` `no-update` and delivers nothing.
18. Every automation run is recorded with `unattended = 1` and the principal, instruction source and
    chain depth of the §5.9 table, and starts tainted exactly when L09 §5.14 says so: webhook and
    event runs start tainted; `automations.test` of a webhook automation (stored payload) and of an
    event automation (catalogue sample) start tainted; a schedule test and a Run now without a
    payload start clean (work3#11). A test of a webhook automation with `payload_is_request = 1`
    has `instruction_source = 'external'`, mode `ask`, the external file root
    `<outputDir>/external/<cnv_id>/` and a conversation keyed `aut:<aut_id>:test` (no
    `thread_path`), never `owner`.
19. Destination `conversation` posts exactly one agent message; `none` posts nothing; a failure
    with destination `none` still creates an inbox `failed` item.
20. Every event is persisted with a strictly increasing `seq`; a consumer crashed mid-batch resumes
    and applies each event once; `events.emit` with a name outside §2.6 fails.
21. An automation triggered by `task.status_changed` that changes a task does not retrigger itself;
    a chain of three automations stops at depth 3 with `loop`.
22. `AutomationRun.tokens`, `billedUsd` and `equivalentUsd` equal `usage.costOf({ automationRunId })`
    (M7: L21's `UsageReader`, repeated in M8 with the procedure, R4124);
    for a subscription agent `billedUsd = 0` and `equivalentUsd > 0`; no `AutomationRun` field holds
    their sum (work3#2).
23. Deleting an agent deletes its routines and pauses its automations with `agent-missing`.
24. With the agent paused, three occurrences produce three `skipped` (`agent-paused`) rows and no
    L06 runs; resuming the agent produces no catch-up.
25. A run held `approval-expired` for 30 simulated minutes, or `budget` for 24 hours, ends `failed`
    `automation.stalled` and increments `consecutive_failures`; with overlap `skip`, the next
    occurrence then runs.
26. A run that spends 20 min in `waiting_approval` and 5 min in `running` with `max_run_seconds`
    600 does not time out; 11 min in `running` does.
27. Saving `maxRunSeconds` above L09's current unattended wall-time limit fails
    `automation.max_time_range`.
28. While the kill switch is engaged a webhook delivery gets 503 and one collapsed `skipped`
    (`kill-switch`) row, and a due occurrence records `skipped` (`kill-switch`); the same delivery
    retried after release is accepted and runs once, and a third send of it returns 200 duplicate
    (work3#10).
29. For each of Telegram, Discord and WhatsApp (fake vendor APIs): a message from an unpaired user
    starts nothing and increments the `unpaired` dropped count; after `/pair <code>` with an owner
    code, the next message starts a run with `instruction_source = 'owner'`; with a non-owner code
    the run has `instruction_source = 'external'`.
30. A delivery with a valid signature and a malformed JSON body gets 400 and writes no
    `webhook_deliveries` row; the sender's corrected retry with the same delivery id is accepted.
31. Archiving an agent pauses its enabled routines and the enabled automations targeting it with
    `agent-archived` and leaves an automation paused for `failures` unchanged; a due occurrence
    creates no run; `setEnabled` returns `agent.archived`; unarchiving re-enables exactly the
    `agent-archived` rows with no catch-up runs (work3#8).
32. Taint carry (R56): routine run N reads a tainted fake web page and ends with `tainted = 1`; run
    N+1 starts tainted with the handoff note inside untrusted-data delimiters; after "Start fresh"
    run N+2 has no handoff note, `{{last_run}}` = `automation.never_ran`, and starts clean. For an
    automation installed on an unreachable host, "Start fresh" is owed (`automations.start_fresh_owed`)
    and the host's next run after reconcile has no handoff note.
33. `routine_create` with a schedule trigger creates an enabled routine of the caller's agent with
    `author_kind = 'agent'`, `author_run_id`, `origin_mode_cap` and `chain_depth` = caller + 1, and
    emits `automation.created` with `author = agent` (one inbox notice); for another agent's
    routine it returns `guardrail.denied` and writes nothing. With a webhook trigger it creates a
    routine paused `needs-confirmation` with no webhook token (a POST to any `/hooks/` path for it
    is 404), `setEnabled` returns `automation.needs_confirmation`, and `confirmAuthor` at
    `local-desktop` enables it and generates the token (R58).
34. A scheduled run of that routine has `instruction_source = 'agent'`, starts tainted, runs in at
    most `origin_mode_cap`, and its `@Agent` tokens add no `delegate` target; after `confirmAuthor`
    from `local-desktop`, or a prompt edit saved there, the next run is `owner` and clean;
    `confirmAuthor` from a device returns `rpc.forbidden`, and a prompt edit from a device keeps
    `author_kind = 'agent'`. An agent's `routine_update` of an enabled event or webhook routine's
    prompt pauses it `needs-confirmation`, keeps its token (a POST is 404 until confirmed) and bumps
    `rev`; after `confirmAuthor` the next run is `owner` and clean and starts no seed from before
    `handoff_after`.
35. The 6th routine write in one run returns `guardrail.denied`; a `routine_create` from a run at
    the chain-depth limit returns `guardrail.denied`.
36. `routine_run_now` from a tainted run at depth 1 starts a run with principal `agent:<id>`, cause
    `manual`, `chain_depth = 2`, tainted, counted in the routine's hourly limit; from a run at depth
    2 (limit 2) it is refused.
37. Restoring a backup whose automations last fired 3 days ago produces zero catch-up runs and zero
    summary rows; an event automation's first poll after the restore fires nothing (core3#8).
38. Hosts on their own (R62): an hourly automation installed on a fake autonomous host fires there
    for 3 simulated hours with the desktop Core stopped; after reconnect its three runs appear once
    each with `origin = 'host'`, are delivered once with the `automations.ran_on_host` note, and a
    second sync inserts nothing; `installOnHost` from a device returns `rpc.forbidden`. While the
    host is linked, `runNow` dispatches to it and the run syncs back with `origin = 'host'`; while
    unreachable it returns `host.offline`.
39. Hand-over: across 3 install/uninstall cycles with a fake clock, every occurrence fires exactly
    once on exactly one side; while `installing` or `uninstall_owed` the desktop fires nothing;
    after an acknowledged uninstall the desktop's `last_scheduled_at` is the larger of the two
    (from `AutomationIntakeV1`) and the next occurrence fires on the desktop only; for an event
    automation the desktop fires no item listed in the returned `handled` entries.
40. "Take over now" with the host unreachable: the desktop fires the next occurrence, and no
    catch-up run for occurrences before the take-over — with `run-once` and `catch-up(3)`, a
    restart right after the take-over runs nothing for the host's last-reconcile-to-take-over
    interval; when the host reconnects and syncs a run for the same occurrence (same
    `occurrence_key`), it is stored with `scheduled_at = null`, `local_occurrence = null`,
    `trigger_ref = 'host-dup:<arn>'` and `dup_of_run_id` set; the take-over writes one summary row
    `trigger_ref = 'takeover:<at>'` whose `missed_from`/`missed_to`/`missed_count` cover the
    schedule occurrences of that interval (work5#5).
41. `installOnHost` refuses a `koda`-source event automation with reason `desktop_events`, an agent
    whose integration account is not allowed on hosts with `integration_not_allowed_on_host`, and a
    host with autonomy off with `automation.host_not_autonomous`.
42. A synced host run whose automation has no `host_installs` row for that host, in any state, is
    rejected and nothing from its page is stored; a row whose install is `removed` but not yet
    deleted (L24b §2.8) still accepts its runs: uninstalling while the host is unreachable after
    three host-fired runs makes the three runs and their ledger rows appear once after reconnect
    (edge5#1).
43. Deferred home writes: a host run with the link down calls `remember` and gets
    `{ status: 'deferred' }`; after the link returns the write is applied once under L11's rules,
    and replaying the same `callId` twice writes once. A deferred `remember` recorded by a tainted
    host run is replayed with that taint and its sources and becomes an approval (L09), never an
    auto-applied write; a replay the owner refuses produces one needs-you item via
    `host.deferred_needs_user` carrying the payload, and "Discard" emits
    `host.deferred_resolved` (`discarded`).
44. Autonomy offline limit: after the fake host stops at its limit, the next link resumes its
    installed automations with no catch-up run and no summary row for the stopped period.
45. Dedup across paths: a Linear status change delivered by webhook and then seen by the next poll
    yields one `integration.event_received` and one run; seen by the poll first and by a late
    webhook, also one; a Stripe event seen by both paths is one event keyed `evt:<id>`.
46. With delivery `auto`, verifying a subscription switches the resource's poll row to `reconcile`;
    a reconcile pass that finds an event the webhook missed fires it once; a second miss within
    24 h marks the subscription `failing` and polling resumes at the primary interval.
47. The `gitlab`, `stripe`, `linear`, `slack`, `sentry` and `jira` schemes verify the recorded
    vendor vectors (published example or marked synthetic, §5.5, R4111) and reject a one-byte
    change; `gmail-pubsub` accepts a JWT signed by a fake JWKS with the right audience and rejects a
    wrong `aud` or an expired token; a Slack `url_verification` with a bad signature gets 401.
48. `eventCatalog` lists `linear` with `needs = 'api-credential'` when the fake vendor API rejects
    the MCP token, and without `needs` after an API credential is added; no source of §5.7.1 is
    missing from the catalogue for a connected account.
49. A Gmail poll whose history id has expired (fake 404) re-seeds the cursor, starts no run and
    writes one `skipped` (`missed`) summary row per Gmail trigger.
50. Three triggers and one task link on one Linear team make one poll request per interval and one
    subscription.
51. Relay ingress: a delivery forwarded through a relay (a fake one, and the packed one of M10) is
    verified and accepted; the same delivery with an altered body is refused 401 on the desktop.
52. Wake to run: with the setting on, suspending the fake machine calls `power.scheduleWake` with
    the next desktop-fired occurrence minus 60 s; with none due in 24 h it cancels the timer.
53. A restore keeps automations whose restored `host_installs` row says the desktop may not fire
    unfired on the desktop until L24b reconciles the row at the host's next link.
54. Pause wins (R78): pausing an installed automation while its host is unreachable, then linking
    the host, produces zero host runs after the host confirms the reconcile; runs it fired before
    the reconcile sync back normally. A host auto-pause syncs back as `paused` with
    `paused_on = host:<id>`, and only `setEnabled` on the desktop re-enables it.
55. Lease: with the host's lease at 2 days and the host unreachable for 3 simulated days, the host
    fires for 2 days and then nothing; with "Until I change it" it keeps firing.
56. Delivered result taint: a tainted routine run with destination `conversation` posts one message
    marked tainted, and the next session turn in that conversation starts tainted (L06, L09 §4.3).
57. Vendor version: a Linear webhook carrying an older `updatedAt` than the stored item, arriving
    after a poll saw the newer state, produces zero events; for a source with no version (Sentry)
    the late delivery triggers exactly one re-read and the diff uses the re-read state. Webhook then
    late webhook: Sentry's "unresolved" delivery is stored from a webhook, then a retry of the
    earlier "resolved" delivery arrives; it is re-read (the item is still unresolved), emits nothing
    and leaves the row unchanged, and the next reconcile poll emits no `issue.regressed`. A second
    copy of any `/events/` delivery id answers 200 duplicate and stores nothing.
58. Host receivers (R82): installing an event automation on a host creates a second
    `event_subscriptions` row with `receiver = host:<id>`; the desktop's row and cursor are
    unchanged, and uninstalling removes only the host row and its vendor hook.
59. Bridge senders (R80): two paired senders in one Telegram group get two conversations
    (`<acc>:<chat>:<user>`); the run started by sender B holds sender A's earlier message only as
    untrusted data inside delimiters, never as the request, and a reply goes to sender B only. The
    fake Telegram API offers no history call: the context comes from `bridge_chat_buffer`; an
    unpaired member's group message appears there as context, starts nothing and counts one
    `unpaired` drop; a buffered message older than 24 h or past the 20-message window is not shown;
    for Discord the context comes from the fake's history call (work5#6).
60. Bridge files: an inbound photo and document are stored as blobs on the bound agent within L14
    §5.3 limits; a voice note is transcribed only with the account's opt-in on (else the run gets
    `bridge.voice_not_transcribed`); an outbound reply longer than the vendor's message limit is
    split in order; a file the run created is sent, and a file the run read from elsewhere asks
    first (L09 §5.6.4).
61. WhatsApp's 24-hour window: a reply outside it is sent as the template chosen in the drawer, or,
    with none chosen, held with one inbox notice; Telegram and Discord have no such limit.
62. Bridge limits: the 31st message from one sender in an hour is dropped `rate` with one
    `bridge.slow_down` reply; with the kill switch engaged messages are dropped `kill-switch` with
    one `bridge.paused_notice` reply per sender and engagement; with the bound agent paused they are held
    `agent-paused` and run after resume.
63. Field-change keys across receivers (work5#1): an automation on `issue.status_changed` is
    installed on a fake host; the host, on webhooks, sees a Linear issue go A→B→A→B while the
    desktop's own intake polls and sees A→B; the desktop's key for that change equals the host's
    last one (history entry id). After uninstall the next status change on the desktop fires the
    automation exactly once, and no later change of that issue is dropped. ClickUp (no change
    version): a task's status changes at T1 and the host, on webhooks, runs the automation; its
    description is edited at T2; the desktop's poll first observes the task after T2; after the
    hand-back the desktop's event (receiver-scoped key) matches the returned `value` entry, because
    the desktop's previous stored observation of the task is before `firedThrough`, and is skipped
    once; the entry is consumed and a later change of the status to the same value fires once.
    Sentry (no change version): the same holds with the previous stored observation; a desktop
    whose previous observation is after `firedThrough` fires. No host key ever appears in the
    desktop's `event_keys`. After "Take over now" a Linear change seen by both sides has the same
    key on both and fires once on the desktop.
64. No stored row (work5#4): with the first poll having stored only a cursor, a Linear webhook for a
    never-seen issue whose `updatedFrom` names only `title` emits no status or assignee event and
    stores the row; one whose `updatedFrom` names `stateId` emits one `issue.status_changed`. For a
    source with no change record the first observation of an item stores the row and emits nothing,
    the second observation with a changed status emits one event, and the trigger card shows
    `automations.changes_from_second_observation`.
65. Agent edit of a paused inbound routine (work5#10): an event routine paused `user` (or
    `failures`) whose prompt an agent changes becomes paused `needs-confirmation`; "toggle on" then
    returns `automation.needs_confirmation`, and only `confirmAuthor` at `local-desktop` enables it.
66. Hand-back leaves other consumers whole (automations #1): automation A on Linear team T is
    installed on a fake host; automation B on `issue.created` of T and a two-way L17 task link on T
    stay on the desktop. A is uninstalled while the host is unreachable; the host handles ten new
    issues and their comments for A (some `filtered`); the host reconnects and hands back before the
    desktop's poll has paged past those items. The poll then meets them: B fires once per issue, the
    task link imports every comment, and A fires for none of them; the desktop's `event_keys` holds
    only keys its own intake wrote (`via` never `host`).
67. Webhook deliveries across the hand-over (automations #3): a delivery the host accepted for an
    installed webhook automation, retried by the sender to the desktop URL after the uninstall
    returned, answers 200 duplicate and starts no run; a new delivery id runs once.
68. Vendor loop (automations #6): an automation on Linear `comment.created` that replies in the
    issue's thread (fake Linear echoes the comment as a webhook and in the next poll) runs once;
    the echoed event is stored with `createdByKoda: true` and `causedByAutomationId` = A, and a
    second automation on the same team fires on it with `chain_depth` = A's run depth + 1. With the
    fake Linear echoing the comment as a webhook before the tool result commits (the fake holds the
    result), A still runs once: its match of the echo waits for the call's result and then finds the
    `vendor_writes` row; the second automation's run has depth + 1. With an MCP comment tool whose
    catalogue row has no `createdIdPath`, the echo (actor = the account's `external_id`) within the
    run, or within 2 minutes after it ends, is skipped `loop` for A; a comment by another actor
    fires A.
69. Local-only inputs (automations #8): `automations.create` or `update` carrying `precheck` from a
    `device:` principal returns `rpc.forbidden` and stores nothing; `setEnabled { enabled: true }`
    from a device on a row paused `import` returns `rpc.forbidden`, and from `local-desktop` enables
    it; `setEnabled` from a device on a row paused `user` succeeds.
70. Return scan (automations #9): an hourly `run-once` automation whose host's answer carries a
    `lastScheduledAt` 5 hours old returns to the desktop; in the hand-back transaction the desktop
    runs the latest missed occurrence once and writes one summary row for the other four.
71. Toggle on re-checks every cause (automations #10): an automation paused `user` whose agent is
    then deleted returns `automation.agent_missing` on "toggle on" and is recorded `agent-missing`;
    one paused `user` whose event account then expires returns `integrations.account_expired` and
    is recorded `integration`.
72. Monotonic routine provenance (automations #11): a routine written by a tainted `ask` run at
    depth 2 and later rescheduled by a clean `auto-edit` run at depth 0 keeps `origin_mode_cap =
ask` and `chain_depth = 3`; `confirmAuthor` clears both.
73. Handoff source (automations #12): after a `success` run R1, a `skipped` (`unchanged`) run, a
    test run and a `host-dup` row, the next run's handoff note and `{{last_run}}` come from R1; a
    `skipped` (`no-update`) run after R1 becomes the source.
74. Kill switch on subscriptions (automations #14): with the kill switch engaged, an `/events/`
    delivery answers 202 and is stored, the L17 task link imports it, and each matching trigger
    records one collapsed `skipped` (`kill-switch`) row; an `/hooks/` delivery still answers 503.
75. Run outcome events (automations #15): a `success` run emits only `automation.run_finished`, a
    `failed` run only `automation.run_failed` (one inbox `failed` item), a `skipped` (`overlap`)
    run only `automation.run_skipped`, a `cancelled` run none of the three; a `webhook.received`
    event queues no second run.
76. Audience drop (automations #17): with the bound agent's audience `only-me`, a message from a
    non-owner paired sender starts nothing and counts one `audience` drop with
    `bridge.message_dropped { reason: 'audience' }`; `bridge.startPairing { isOwner: false }` returns
    `hint: 'audience'`.
77. Subscription throttling (automations #18): 600 deliveries in one minute to one `/events/` token
    are all accepted; the 601st is 429 and sets `last_throttled_at`; a reconcile pass that then
    finds the throttled events fires them once and does not count toward `failing`.
78. Port moved (automations #19): with `webhookBaseUrl` set and the configured port taken, the
    listener binds the next port, emits `automation.listener_failed { code: 'port_moved' }` and
    webhook automations report `reachability: 'local'`.
79. Import drops pairings (storage-secrets #6): a fixture archive with an owner `bridge_pairings`
    row and an open `bridge_codes` row imports with neither row; the report lists the bridge
    account as "pair again"; after the bot token is reconnected, a message from that sender is
    dropped `unpaired`.
80. Wipe removes hooks (storage-secrets #21): with two `koda` subscriptions (one desktop, one host
    receiver) and one `manual`, `EventsPort.removeVendorHooks()` deletes both vendor hooks on the
    fake vendor before the grants are revoked, and returns three results, the `manual` one as
    "remove by hand"; a vendor timeout is recorded and does not stop the wipe.
81. Unacknowledged external runtime (L09 §5.6.1, L10 §5.5.1): an `anyone` agent on a fake `codex`
    adapter whose `scope` row is `N` and whose `external_runtime_acks` is `[]`: a non-owner bridge
    message starts no run, counts one `audience` drop and emits `bridge.message_dropped
{ reason: 'audience', agentId, runtime: 'codex', target: 'local' }`; a webhook automation with
    `payload_is_request = 1` on that agent records a `skipped` (`audience`) run with no L06 run and
    emits `automation.run_skipped { reason: 'audience', runtime, target }`; each produces the L25
    item. With an only-me agent the automation run is `skipped` (`audience`) without `runtime`. After
    the entry is written at `local-desktop` both start an external-instruction run.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied in the closing pass and removed: L05 §11 item 8 (`runtime.full_access_acknowledged`,
`runtime.full_access_revoked`, `runtime.bridge_rejected`, `hostId` on `runtime.detected`), L09 §11
item 7 (`egress.blocked` `context`), L15 §11 (`mcp.runtime_installed`, `mcp.runtime_failed`), L24b
§11 (the four `host.*` rows; §5.13.3 links the hand-over rule of L24b §4.8), and rows for names other
documents use that had none (`profile.changed`, `onboarding.completed` from L26 §3;
`update.available`, `update.downloaded`, `update.failed`, `app.started` from L29 §3), all in §2.6.
L06 §11 item 2 is §5.8. This document's requests are satisfied: L08 (deferred results and the
"Host runs" table, L08 §5.10), L02 (sealing and `import.sanitize` rows, L02 §4.4, §5.10), and
earlier L09, L06, L24b, L16, L20, L24, L01, L29 and L26.

L24b's round-6 requests (`AutomationIntakeV1`, `occurrence_key`, receiver-keyed subscriptions, the
reconcile step references, and the events `host.link_auth_failed`, `host.deferred_needs_user`,
`host.abandoned`, `host.vault_orphan_deleted`) are applied in §2.3, §2.6 and §5.13.

Round 6 requests answered by their owners: L24b emits `host.deferred_resolved` (L24b §5.19); L06
stores the delivering run's taint on a delivered message (L06 §5.10) and keys bridge conversations
per sender (L06 §2.1); L09 §4.3 seeds taint from a delivered message, §5.6.1 lists the agent-written
routine and chat-bridge audience rows, §5.6.4 the bridge file send; L16 §5.13's m5-verify record
states the hooks per resource and receiver (§5.16).

Round 8 (adversarial review 06): automations #1–#19, tasks-usage #17 (the `sync_job.changed`
owners), code-remote-release #4 (forge dedup suffixes link L20 §3.6), storage-secrets #6 (§5.14
rule 1) and #21 (§5.16). The blocker automations #1 is fixed in §2.3 and §5.13.3: another
receiver's keys are never written into `event_keys`; they live in `automation_handled_keys`.
Requests: L24b §5.33.4 and its AC to say the hand-over keys are "stored in the host's
`automation_handled_keys`" (not merged into `event_keys`) and that `AutomationIntakeV1` carries
`delivery` entries written into `webhook_deliveries`; L24b §5.17 to store a mirrored usage key as
`host:<hst_id>:<key>` (L21 §5.12); L02 §2.3 index to add `vendor_writes` and the column
`event_subscriptions.last_throttled_at`; L02 §5.10 to list the `bridge_pairings`/`bridge_codes`
deletion and §5.11 step 2 to call `EventsPort.removeVendorHooks()`; L01's widening test list to
add `automations.create`/`update` with a precheck and `automations.setEnabled` on an
import-paused row (local-only). L16 §5.9 already passes `{ source, accountId, vendorItemId, runId }`
(§5.12).

### Contracts (coordinator, at the owning milestone)

- Round 8: the `vendor_writes` table (with `actor_id`) and `event_subscriptions.last_throttled_at` (migration);
  `event_keys.via` without `host` and `dlv:` reservations (§4.3); `AutomationIntakeV1` `delivery`
  form (§5.13.3); `integration.event_received` payload `causedByRunId?`, `causedByAutomationId?`,
  `previousObservedAt?`
  and the envelope's `createdByKoda` (§5.7.4); `bridge.message_dropped` reason `audience`;
  `bridge.startPairing` result `hint?: 'audience'`; `automation.listener_failed` code `port_moved`;
  `EventsPort.removeVendorHooks()`. Closing pass: `automation_runs.skip_reason` adds `audience`
  (§4.2, unacknowledged external runtime, L10 §5.5.1); `automation.run_skipped` gains `runtime?`,
  `target?` and `bridge.message_dropped` gains `agentId?`, `runtime?`, `target?`; event
  `storage.backup_deleted` and the `storage.restored` payload (§2.6).
- `views/agent.ts` `RoutineTrigger` and `views/work.ts` `Automation`, `AutomationRun` changes (in
  `src/contracts`; new DTOs go to `entities/`, R4118) of §9 (R18), including
  `billedUsd`/`equivalentUsd`, `author`, `hostInstall`, `eventDelivery`, `origin`;
  `AutomationSpecV1` content per §5.13.2. Error codes (R17): `automation.no_reachable_address`,
  `automation.subscription_not_found`, `automation.subscription_unverified`,
  `automation.host_not_autonomous`, `automation.not_installable`, `automation.not_installed`,
  `integrations.api_credential_required`, `bridge.transcription_unavailable`; message keys
  `inbox.host_install_lost`, `automations.pause_owed`, `automations.start_fresh_owed`,
  `bridge.slow_down`, `bridge.paused_notice`, `bridge.voice_not_transcribed`,
  `bridge.code_exposed`.
- `AutomationIntakeV1` (§5.13.3, with the round-7 `handled` union and `firedThrough`) and the `hostInstall` fields of §3.1; `bridge.setSettings` (§3.2); message key `automations.changes_from_second_observation` (§5.7.3); events of §2.6 added in round 6 (`worker.deferred_waiting`,
  `host.deferred_needs_user`, `host.deferred_resolved`) and the widened payloads of
  `task.push_pending`, `task.push_resolved`, `bridge.message_dropped`, `worker.started`,
  `usage.mirror_flagged`, `automation.paused`, `event_subscription.changed`.
