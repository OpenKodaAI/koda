# L17 — Tasks and workflow

Milestone M7. Modules `core/work/board`, `task-runs`, `development` and `sources` (R4113). Depends
on L06 (runs), L09 (guardrails), L10 (agents), L18 (domain events), L20 (git, worktrees, forges),
L25 (search, inbox).

## 1. Purpose and scope

Covers tasks (create, read, update, board order, `KODA-n` keys, status, priority, due date, labels,
assignee, subtasks, links, comments, history), the team's workflow (states, labels, rules), what
fires every `WorkflowTrigger`, the run started when a task is assigned to an agent, who may start
such a run and with which provenance, parallel task execution, the `TaskDevelopment` projection
kept in sync with L20, external task sources (GitHub and GitLab issues; Linear and Jira issues with
import, links, state, assignee and comment mapping, and opt-in two-way sync per linked team or
project, §5.10), list views and filters, and the `task` chat block.

Not covered: the run lifecycle and queue (L06), tool registry, tool schemas and risk classes (L08),
approvals, the fan-out guardrail and what an instruction source allows (L09), git and forge
mechanics (L20), indexing, inbox rendering and the needs-you projection (L25), automations that act
on tasks and the integration event intake that delivers upstream changes (L18 §5.7), account
connection and API credentials (L16). Tasks are never deleted in M7 (§5.9).

Screens: `/tasks` board and list, `/tasks/:taskId` drawer, new-task dialog, `/tasks/workflow`
(Statuses, Labels, Automations tabs), home Tasks column (15-home), quick search task rows (08),
the `task` chat block (04), sidebar Tasks dot.

## 2. Data model

All tables live in `koda.db` (L02). Times are UTC ms; IDs follow L00 §4.1. `status` is
denormalised from the state's `category` and written in the same statement.

### 2.1 `tasks`

| Column                      | Type    | Null | Default   | Notes                                                                                                                                                          |
| --------------------------- | ------- | ---- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | TEXT    | no   |           | PK, `tsk_`                                                                                                                                                     |
| `key_n`                     | INTEGER | no   |           | UNIQUE; shown as `KODA-<key_n>`                                                                                                                                |
| `title`                     | TEXT    | no   |           | 1–200 chars after trim                                                                                                                                         |
| `description`               | TEXT    | no   | `''`      | markdown, ≤ 50,000 chars                                                                                                                                       |
| `state_id`                  | TEXT    | no   |           | FK `workflow_states.id` ON DELETE RESTRICT                                                                                                                     |
| `status`                    | TEXT    | no   |           | category of `state_id`; CHECK in the seven kinds                                                                                                               |
| `pre_wait_state_id`         | TEXT    | yes  |           | state to return to when a needs-you wait ends (§5.4)                                                                                                           |
| `rank`                      | TEXT    | no   |           | fractional index; board order inside a state                                                                                                                   |
| `priority`                  | TEXT    | no   | `'none'`  | `urgent·high·medium·low·none`                                                                                                                                  |
| `assignee_agent_id`         | TEXT    | yes  |           | FK `agents.id` ON DELETE SET NULL                                                                                                                              |
| `waiting_reason`            | TEXT    | yes  |           | ≤ 500 chars; model text; cleared when leaving needs-you                                                                                                        |
| `repo_id`                   | TEXT    | yes  |           | FK `repos.id` ON DELETE SET NULL (L20)                                                                                                                         |
| `host_id`                   | TEXT    | yes  |           | execution target, inherited from the repo (L00 §4.8)                                                                                                           |
| `source`                    | TEXT    | no   | `'koda'`  | `koda·github·gitlab·linear·jira` (§5.10)                                                                                                                       |
| `external_ref`              | TEXT    | yes  |           | immutable upstream id: `<repo_id>#<number>`, `linear:<organizationId>:<issueId>`, `jira:<siteId>:<issueId>`                                                    |
| `external_key`              | TEXT    | yes  |           | the key people see (`#412`, `ENG-123`, `PROJ-7`); updated when the issue moves                                                                                 |
| `external_url`              | TEXT    | yes  |           | https URL of the issue (validated as `task_links.href`)                                                                                                        |
| `external_link_id`          | TEXT    | yes  |           | FK `task_source_links.id` ON DELETE SET NULL; null for a one-off import                                                                                        |
| `external_account_id`       | TEXT    | yes  |           | FK `integration_accounts.id` ON DELETE SET NULL                                                                                                                |
| `external_updated_at`       | INTEGER | yes  |           | upstream `updated_at` watermark                                                                                                                                |
| `external_state_id`         | TEXT    | yes  |           | upstream state or status id last seen                                                                                                                          |
| `external_assignee`         | TEXT    | yes  |           | JSON `{ id, name }` of the upstream assignee last seen; display only                                                                                           |
| `external_hashes`           | TEXT    | yes  |           | JSON: SHA-256 per synced field (title, description, state, priority, due, labels, assignee) at the last agreed sync (§5.10.6)                                  |
| `external_field_times`      | TEXT    | yes  |           | JSON: per synced field, the upstream time of its last change (Linear issue history, Jira changelog; §5.10.4, §5.10.6)                                          |
| `due_at`                    | INTEGER | yes  |           | display only (§5.2)                                                                                                                                            |
| `origin_principal`          | TEXT    | no   |           | principal of the last provenance write (§5.13), L00 §4.2                                                                                                       |
| `origin_source`             | TEXT    | no   | `'owner'` | `owner·agent`: instruction source given to runs of this task (§5.13)                                                                                           |
| `origin_run_id`             | TEXT    | yes  |           | run whose agent made the last provenance write                                                                                                                 |
| `origin_root_run_id`        | TEXT    | yes  |           | root of that run's tree (L19); counts toward the L09 fan-out cap                                                                                               |
| `origin_tainted`            | INTEGER | no   | 0         | 1 once any agent provenance write came from a tainted run, for imported issues, and after any inbound sync; never cleared by an agent or sync write (§5.13)    |
| `origin_mode_cap`           | TEXT    | yes  |           | lowest effective mode of the agent runs that made provenance writes (`auto-edit` for imports); never widened by an agent or sync write; caps runs of this task |
| `chain_depth`               | INTEGER | no   | 0         | §5.13: 0 for user-created; agent-written = the highest writing run's depth + 1; never lowered                                                                  |
| `routing_principal`         | TEXT    | yes  |           | principal that requested `'lead'` routing; cleared when routing ends                                                                                           |
| `version`                   | INTEGER | no   | `1`       | bumped on every write; optimistic concurrency                                                                                                                  |
| `created_at` / `updated_at` | INTEGER | no   |           |                                                                                                                                                                |
| `closed_at`                 | INTEGER | yes  |           | set when status enters `done`/`cancelled`, cleared on leave                                                                                                    |

Indexes: `(state_id, rank)`, `(status, updated_at DESC)`, `(assignee_agent_id, status)`,
`(source, external_ref)` UNIQUE where `external_ref` not null (the dedup key of an imported issue:
importing it again returns the existing task), `(external_link_id)` where not null, `(due_at)` where
not null, `(origin_root_run_id)` where not null.

### 2.2 Satellite tables

| Table                   | Columns (type, null)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Keys and indexes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `task_labels`           | `task_id` TEXT FK CASCADE, `name` TEXT (normalised, §5.6), `position` INTEGER, `origin` TEXT `koda·upstream`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | PK `(task_id, name)`; index `(name)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `task_subtasks`         | `id` TEXT `sub_`, `task_id` FK CASCADE, `title` TEXT 1–200, `done` INTEGER 0/1, `position` INTEGER, `created_at` INTEGER                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | index `(task_id, position)`; max 100 per task                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `task_links`            | `id` TEXT, `task_id` FK CASCADE, `kind` TEXT `conversation·pull-request·issue·url`, `label` TEXT ≤ 120, `href` TEXT ≤ 2,048, `position` INTEGER                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | UNIQUE `(task_id, href)`; max 50 per task                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `task_events`           | `id` TEXT `tev_`, `task_id` FK CASCADE, `at` INTEGER, `actor_kind` TEXT `user·agent·system·external`, `actor_agent_id` TEXT null, `external_author` TEXT null (upstream display name ≤ 80, for `external`), `external_id` TEXT null (upstream comment id), `code` TEXT (§5.7), `text` TEXT null (comment markdown ≤ 10,000), `mentions` TEXT JSON array of agent ids, `via` TEXT null (a `WorkflowTrigger` or `external`), `dedup_key` TEXT null (§4.1), `cause_event_seq` INTEGER null (L18 `events.seq`, audit only), `from_state_id` TEXT null (state before a move), `undone_at` INTEGER null, `push_state` TEXT null (`koda-only·pending·awaiting-user·sending·sent·discarded`, two-way links, §5.10.5; a comment never has `conflict`, §4.6)                                                                                                   | index `(task_id, at)`; UNIQUE `(task_id, via, dedup_key)` where `via` not null; UNIQUE `(task_id, external_id)` where not null                                                                                                                                                                                                                                                                                                                                                                                           |
| `task_runs`             | `run_id` TEXT PK FK `runs.id`, `task_id` FK CASCADE, `agent_id` TEXT, `conversation_id` TEXT, `started_by` TEXT (principal, §5.13), `started_at` INTEGER, `ended_at` INTEGER null, `outcome` TEXT null (`finished·failed·stopped`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | index `(task_id, started_at DESC)`; index `(agent_id, ended_at)`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `task_conversations`    | `task_id` FK CASCADE, `agent_id` FK CASCADE, `conversation_id` FK CASCADE                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | PK `(task_id, agent_id)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `task_link_suggestions` | `id` TEXT, `task_id` FK CASCADE, `repo_id` TEXT, `kind` TEXT `branch·pull-request`, `ref` TEXT (branch name or PR number), `found_in` TEXT `branch·title·body`, `state` TEXT `pending·accepted·dismissed`, `created_at` INTEGER                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | UNIQUE `(task_id, repo_id, kind, ref)`; index `(task_id, state)`; max 20 pending per task (oldest dropped)                                                                                                                                                                                                                                                                                                                                                                                                               |
| `task_key_counter`      | `id` INTEGER PK CHECK (id = 1), `last_n` INTEGER                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | single row; keys are never reused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `task_sync_outbox`      | `id` TEXT `tso_`, `task_id` FK CASCADE, `link_id` FK CASCADE, `field` TEXT `state·title·description·priority·due·labels·assignee·comment`, `value` TEXT JSON (the Koda value, or the `task_events.id` of a comment), `value_hash` TEXT (SHA-256 of the canonical value), `base_hash` TEXT (the field's `external_hashes` value when the write was made), `author` TEXT (`user`, `agent:<id>`, `system`), `tainted` INTEGER (the writer's taint), `hold_reason` TEXT null (`held_text·other_issue·agent_comment`, §5.10.5), `koda_at` INTEGER (time of the Koda write, for §5.10.6), `marker` TEXT null (comments: the idempotency marker, §5.10.5), `remote_id` TEXT null (the upstream comment id once known), `state` TEXT (§4.6), `conflict_since` INTEGER null, `attempts` INTEGER, `last_error` TEXT null, `created_at`, `sent_at` INTEGER null | index `(link_id, state, created_at)`; index `(task_id, state)`; one non-final row per `(task_id, field)` (a newer write replaces it, §4.6; comments excepted); UNIQUE `marker` where not null; max 1,000 non-final rows per link: at 1,000 the link pauses pushes of new writes — the write applies in Koda and gets no row, the task shows the `pending` chip, and `task-sync:<tsl_id>` is `failing` with `tasks.outbox_full`; the first sync after rows drain compares hashes (§5.10.4 step 2) and queues what differs |
| `task_field_holds`      | `task_id` FK CASCADE, `field` TEXT (as `task_sync_outbox.field`, comments by `task_events.id`), `value_hash` TEXT, `reason` TEXT `held_text·other_issue·agent_comment`, `sources` TEXT JSON (taint sources of the writing run, L09 §4.3, shown to the user), `since` INTEGER                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | PK `(task_id, field)`; the value that may not leave Koda without the user (§5.10.5, R81)                                                                                                                                                                                                                                                                                                                                                                                                                                 |

### 2.2.1 `task_source_links` (Linear teams and Jira projects linked to the board)

| Column                      | Type    | Null | Default    | Notes                                                                                                                                                    |
| --------------------------- | ------- | ---- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | TEXT    | no   |            | PK, `tsl_`                                                                                                                                               |
| `source`                    | TEXT    | no   |            | `linear·jira`                                                                                                                                            |
| `account_id`                | TEXT    | no   |            | FK `integration_accounts.id` ON DELETE CASCADE (L16); its tasks keep their data (§5.10.7)                                                                |
| `scope_kind`, `scope_id`    | TEXT    | no   |            | `linear-team` + team id, or `jira-project` + project id                                                                                                  |
| `scope_name`                | TEXT    | no   |            | display (team or project name and key), refreshed at each sync                                                                                           |
| `transport`                 | TEXT    | no   |            | `api·mcp` (§5.10.1); `mcp` = import and one-way refresh only                                                                                             |
| `import_mode`               | TEXT    | no   | `'manual'` | `manual` (only issues the user imports) · `auto` (every new issue matching `filter`)                                                                     |
| `filter`                    | TEXT    | no   | `''`       | `auto` only: Linear `{ labels?, assignee: me·anyone, stateTypes? }` JSON; Jira a JQL clause ≤ 500 chars appended with `AND` (no `ORDER BY`)              |
| `two_way`                   | INTEGER | no   | 0          | 1 = Koda writes back (§5.10.5); set only by `local-desktop`, with `two_way_ack_at`                                                                       |
| `two_way_ack_at`            | INTEGER | yes  |            | when the user accepted the statement of §5.10.5                                                                                                          |
| `push_agent_comments`       | INTEGER | no   | 0          | 1 = comments written by agents are posted upstream (§5.10.5)                                                                                             |
| `push_agent_text`           | INTEGER | no   | 0          | 1 = "Send agents' text without asking": text written by tainted runs is pushed without a hold (§5.10.5); set only by `local-desktop`, with its statement |
| `assign_upstream`           | INTEGER | no   | 1          | with `two_way`: assigning an agent sets the upstream assignee to the account's user                                                                      |
| `state_map`                 | TEXT    | no   |            | JSON `{ in: { <upstream state id>: <workflow_states.id> }, out: { <workflow_states.id>: <upstream state id> \| null } }`, filled from §5.10.3 defaults   |
| `assignee_map`              | TEXT    | no   | `'{}'`     | JSON `{ <upstream user id>: <agent id> }` (§5.10.3)                                                                                                      |
| `default_assignee_agent_id` | TEXT    | yes  |            | FK `agents.id` ON DELETE SET NULL; assigned (no run) to auto-imported issues                                                                             |
| `state`                     | TEXT    | no   | `'active'` | §4.5                                                                                                                                                     |
| `paused_reason`             | TEXT    | yes  |            | `user·account·scope_missing·schema`                                                                                                                      |
| `last_synced_at`            | INTEGER | yes  |            |                                                                                                                                                          |
| `created_at`, `updated_at`  | INTEGER | no   |            |                                                                                                                                                          |

UNIQUE `(source, account_id, scope_id)`. Max 50 links. GitHub and GitLab issues keep the L20 forge
connector and `tasks.importIssue` (§5.10.2); they get no row here, and their events are deduplicated
by L20 §3.6's dedup table (the only definition; §4.1).

### 2.3 `task_development` (projection)

Rebuilt from L20 events and `task_runs`; `tasks.rebuildDevelopment` recomputes it from scratch and
moves no task. `reviewer_agent_id` and `last_run_id` stay empty: the run shown is read from
`task_runs`, which holds it already (R4225).

| Column                         | Type    | Null | Notes                                                  |
| ------------------------------ | ------- | ---- | ------------------------------------------------------ |
| `task_id`                      | TEXT    | no   | PK, FK CASCADE                                         |
| `repo_id`                      | TEXT    | yes  |                                                        |
| `branch_name`                  | TEXT    | yes  |                                                        |
| `worktree_id`                  | TEXT    | yes  | FK `worktrees.id` ON DELETE SET NULL                   |
| `branch_commits`               | INTEGER | yes  | commits ahead of base, from L20                        |
| `pr_number`                    | INTEGER | yes  | the pull request shown (§5.5)                          |
| `pr_title`, `pr_href`          | TEXT    | yes  | `pr_href` is the in-app route `/code/<repo>/pulls/<n>` |
| `pr_stage`                     | TEXT    | yes  | `PullStage`                                            |
| `pr_checks`                    | TEXT    | yes  | `passing·failing·running·none`                         |
| `pr_head_sha`                  | TEXT    | yes  | 40 or 64 hex chars (SHA-256 repos)                     |
| `pr_additions`, `pr_deletions` | INTEGER | yes  |                                                        |
| `reviewer_agent_id`            | TEXT    | yes  | L20 owns its meaning                                   |
| `last_run_id`                  | TEXT    | yes  | latest row of `task_runs`                              |
| `updated_at`                   | INTEGER | no   |                                                        |

### 2.4 Workflow

| Table             | Columns                                                                                                                                                  | Constraints                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `workflow_states` | `id` TEXT, `name` TEXT null (≤ 40), `category` TEXT, `hue` INTEGER null (0–359), `description` TEXT null (≤ 200), `position` INTEGER, `built_in` INTEGER | PK `id`; index `(category, position)`; max 50 rows, 20 per category, exactly 1 `needs-you` |
| `workflow_labels` | `id` TEXT `lbl_`, `name` TEXT normalised ≤ 40, `hue` INTEGER 0–359, `description` TEXT null ≤ 200, `group_name` TEXT null ≤ 40                           | UNIQUE `name`; max 200 rows                                                                |
| `workflow_rules`  | `trigger` TEXT PK (13 values), `state_id` TEXT null FK ON DELETE SET NULL                                                                                | exactly 13 rows                                                                            |

Built-in states keep the ids `backlog`, `needs-you`, `planned`, `in-progress`, `in-review`, `done`,
`cancelled` so that old `::status:<kind>` codes still resolve; states a team adds get `wfs_` ids.
Seed on first run: the seven built-in states (no names, hues as in the mock), no labels, rules
`agent-started→in-progress`, `agent-question→needs-you`, `agent-finished→in-review`,
`agent-failed→needs-you`, `branch-created→in-progress`, `pr-opened→in-review`,
`review-requested→in-review`, `changes-requested→in-progress`, `pr-merged→done`,
`pr-closed→cancelled`, the other three `null`.

## 3. Contract

Principal rules: R = `remote-allowed`, A = `remote-with-approval`, L = `local-only`. Agents act
on tasks only through the tools in §3.4, never through these commands. "User" below means a
`local-desktop` or `device:*` principal.

### 3.1 Queries

| Name                   | Input                                                                                              | Output                                                                                                                                       | Rule |
| ---------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `tasks.list`           | `{ filters?, query?, showClosed?, sort?: 'rank'·'updated', cursor?, limit? (1–500, default 200) }` | page of `Task` with `events: []`                                                                                                             | R    |
| `tasks.get`            | `{ id }`                                                                                           | `Task` with the latest 50 events and pending link suggestions                                                                                | R    |
| `tasks.events`         | `{ taskId, cursor?, limit? (1–200, default 50) }`                                                  | page of `TaskEvent`, newest first                                                                                                            | R    |
| `tasks.counts`         | `{}`                                                                                               | `{ byState: Record<id, n>, byLabel: Record<name, n>, openByAgent: Record<agt_, n>, needsYou: n, open: n }`                                   | R    |
| `tasks.byKey`          | `{ keys: string[] (≤ 50) }`                                                                        | `Record<key, { id, title, status, stateId }>`                                                                                                | R    |
| `workflow.get`         | `{}`                                                                                               | `TaskWorkflow`                                                                                                                               | R    |
| `taskSources.list`     | `{}`                                                                                               | `TaskSourceLink[]` with `pendingPushes`, `conflicts`, `lastSyncedAt`, `state`                                                                | R    |
| `taskSources.scopes`   | `{ source, accountId }`                                                                            | `{ id, key: string \| null, name }[]` (≤ 500, by name): the teams or projects that the account can see (R4661)                               | R    |
| `taskSources.preview`  | `{ source, accountId, scopeId }`                                                                   | `{ scopeName, upstreamStates: { id, name, type }[], users: { id, name }[], defaultStateMap, transport, needs? }` (`needs`: `api-credential`) | R    |
| `tasks.searchExternal` | `{ source, accountId, query (key, URL or words, ≤ 200), scopeId? }`                                | `{ ref, key, title, url, state, imported: taskId \| null }[]` (≤ 25)                                                                         | R    |

`filters` = the UI's `TaskFilters` (`states`, `assignees` with `'unassigned'`, `priorities`,
`labels`, `sources`); semantics in §5.8. Errors: `tasks.not_found`, `rpc.invalid_input` (R4116).
An unknown source link answers `rpc.not_found` (R4123).

Device scopes for §3.2 and §3.3 (R4119): `chat` creates, comments on, starts and stops a task,
`approve` resolves a held push, and every other command needs `manage`.

`tasks.counts.needsYou` is the number of open tasks in the `needs-you` state. It is a task count,
named as such in the UI (sidebar Tasks dot, Home Tasks column); it is not L25's needs-you
projection of pending approvals and inputs, which drives the inbox badge and the status bar (L25
§5.13). `openByAgent` counts the tasks that are neither done nor cancelled for each assigned agent
and leaves out an agent without one (R4511). The side panel of Tasks and the Tasks tab of an
agent's panel read it.

### 3.2 Task commands

| Name                                                                                        | Input                                                                                                                                                                                 | Output               | Rule                                                                                                                                                                     | Errors                                                                                                                             |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `tasks.create`                                                                              | `{ title, description?, stateId? , status?, priority?, labels?, assigneeAgentId? or 'lead', dueAt?, repoId?, start?: boolean, idempotencyKey? }`                                      | `Task`               | R                                                                                                                                                                        | `tasks.invalid_state`, `tasks.agent_not_found`, `tasks.limit_reached`, `agent.no_lead`                                             |
| `tasks.update`                                                                              | `{ id, expectedVersion?, patch: { title?, description?, stateId?, status?, priority?, labels?, assigneeAgentId?: id·null·'lead', dueAt?: iso·null, waitingReason?: null, repoId? } }` | `Task`               | R                                                                                                                                                                        | `db.conflict`, `tasks.invalid_state`, `tasks.agent_not_found`, `agent.no_lead`                                                     |
| `tasks.move`                                                                                | `{ id, stateId, beforeId: id·null }`                                                                                                                                                  | `Task`               | R                                                                                                                                                                        | `tasks.invalid_state`                                                                                                              |
| `tasks.comment`                                                                             | `{ id, text, reopenAndStart?: boolean, idempotencyKey? }`                                                                                                                             | `TaskEvent`          | R                                                                                                                                                                        | `tasks.comment_too_long`, `tasks.no_assignee` (with `reopenAndStart`)                                                              |
| `tasks.addSubtask` / `renameSubtask` / `toggleSubtask` / `removeSubtask` / `reorderSubtask` | `{ id, subtaskId?, title?, beforeId? }`                                                                                                                                               | `Task`               | R                                                                                                                                                                        | `tasks.subtask_limit`                                                                                                              |
| `tasks.addLink` / `removeLink`                                                              | `{ id, kind, label, href }` / `{ id, linkId }`                                                                                                                                        | `Task`               | R                                                                                                                                                                        | `tasks.link_limit`, `tasks.bad_link`                                                                                               |
| `tasks.acceptLinkSuggestion` / `dismissLinkSuggestion`                                      | `{ id, suggestionId }`                                                                                                                                                                | `Task`               | R                                                                                                                                                                        | `tasks.suggestion_not_found`                                                                                                       |
| `tasks.start`                                                                               | `{ id }`                                                                                                                                                                              | `{ runId }`          | R                                                                                                                                                                        | `tasks.no_assignee`, `tasks.already_running`                                                                                       |
| `tasks.stop`                                                                                | `{ id }`                                                                                                                                                                              | `{ ok }`             | R                                                                                                                                                                        | `tasks.not_running`                                                                                                                |
| `tasks.undoTransition`                                                                      | `{ eventId }`                                                                                                                                                                         | `Task`               | R                                                                                                                                                                        | `tasks.undo_expired`, `tasks.undo_stale`                                                                                           |
| `tasks.createBranch`                                                                        | `{ id, repoId?, base? }`                                                                                                                                                              | `{ branch: string }` | A                                                                                                                                                                        | `tasks.repo_required`, L20 git errors                                                                                              |
| `tasks.importIssue`                                                                         | `{ repoId, number, assigneeAgentId? }`                                                                                                                                                | `Task`               | R                                                                                                                                                                        | `tasks.already_imported`, `tasks.agent_not_found`, L20 forge errors                                                                |
| `tasks.unlinkExternal`                                                                      | `{ id }`                                                                                                                                                                              | `Task`               | R                                                                                                                                                                        | `tasks.not_external`                                                                                                               |
| `tasks.importExternal`                                                                      | `{ source: 'linear'·'jira', accountId, ref (key, URL or id), assigneeAgentId?, linkId? }`                                                                                             | `Task`               | R                                                                                                                                                                        | `tasks.already_imported` (params `taskId`), `tasks.external_not_found`, `tasks.external_unparseable`, `integrations.not_connected` |
| `tasks.resolvePush`                                                                         | `{ id, outboxIds?: string[] (default: every held row of the task), action: 'push'·'discard', edited?: { field, value } }` (pushes held for the user, §5.10.5)                         | `Task`               | A                                                                                                                                                                        | `tasks.push_not_found`                                                                                                             |
| `tasks.resolveConflict`                                                                     | `{ id, field, keep: 'upstream'·'koda' }`                                                                                                                                              | `Task`               | R; `accessFor` (L00 §4.2, L01 §3.2): A when `keep = 'koda'` and a `task_field_holds` row exists for the field (sending held text, like `tasks.resolvePush`), R otherwise | `tasks.no_conflict`                                                                                                                |
| `taskSources.create`                                                                        | `{ source, accountId, scopeId, importMode, filter?, stateMap?, assigneeMap?, defaultAssigneeAgentId? }`                                                                               | `TaskSourceLink`     | R                                                                                                                                                                        | `tasks.source_exists`, `tasks.source_limit`, `tasks.invalid_filter`, `integrations.api_credential_required` (for `auto`)           |
| `taskSources.update`                                                                        | `{ id, patch: { importMode?, filter?, stateMap?, assigneeMap?, defaultAssigneeAgentId?, assignUpstream?, paused? } }`                                                                 | `TaskSourceLink`     | R                                                                                                                                                                        | as above                                                                                                                           |
| `taskSources.setTwoWay`                                                                     | `{ id, enabled, pushAgentComments?, pushAgentText? }` (turning on two-way or `pushAgentText` requires `acknowledge: true` after its statement, §5.10.5)                               | `TaskSourceLink`     | L                                                                                                                                                                        | `integrations.scope_missing` (no write permission), `tasks.transport_read_only`                                                    |
| `taskSources.remove`                                                                        | `{ id }`; its tasks stay, unlinked (§5.10.7)                                                                                                                                          | `{ ok }`             | A                                                                                                                                                                        |                                                                                                                                    |
| `taskSources.syncNow`                                                                       | `{ id }`                                                                                                                                                                              | `{ ok }`             | R                                                                                                                                                                        |                                                                                                                                    |
| `tasks.rebuildDevelopment`                                                                  | `{}`                                                                                                                                                                                  | `{ ok }`             | L                                                                                                                                                                        |                                                                                                                                    |

`tasks.createBranch` writes to a repository, hence `remote-with-approval` (L24).
`tasks.importIssue` and `tasks.importExternal` never start a run; the user starts it (§4.3).
`taskSources.setTwoWay` is local-only because it lets Koda write to a third-party system as the user
(the same reason as the other widenings, L01 §3.2).

Internal port for L20 (not RPC): `work.importIssue({ repoId, number, assigneeAgentId?,
conversationId? })` does what `tasks.importIssue` does and, with `conversationId`, records that
conversation (a coding session created by `code.assignIssue`, L20 §5.10) as the task conversation
for `(task, assignee)` instead of creating a DM. `code.assignIssue` is a user command, so the run it
starts there is started by that user (§5.13). This port creates no worktree and starts no run. One
composition adapter runs the order of L20 §5.10 around it. A retry finds the imported task, and a
second assignment of the same issue reassigns that task (R4129).

### 3.3 Workflow commands

| Name                                | Input                                      | Rule | Errors                                                                                              |
| ----------------------------------- | ------------------------------------------ | ---- | --------------------------------------------------------------------------------------------------- |
| `workflow.addState`                 | `{ category, name, description?, hue }`    | R    | `workflow.state_limit`, `workflow.duplicate_name`, `workflow.state_reserved` (category `needs-you`) |
| `workflow.updateState`              | `{ id, name?, description?, hue? }`        | R    | `workflow.duplicate_name`, `workflow.state_reserved`                                                |
| `workflow.reorderState`             | `{ id, beforeId: id·null }`                | R    | `workflow.cross_category`                                                                           |
| `workflow.removeState`              | `{ id, moveToId }`                         | A    | `workflow.last_state_of_kind`, `workflow.state_reserved`, `workflow.cross_category`                 |
| `workflow.addLabel` / `updateLabel` | `{ id?, name, hue, description?, group? }` | R    | `workflow.label_duplicate`, `workflow.label_limit`                                                  |
| `workflow.removeLabel`              | `{ id }`                                   | A    |                                                                                                     |
| `workflow.setRule`                  | `{ trigger, stateId: id·null }`            | R    | `workflow.unknown_trigger`, `tasks.invalid_state`                                                   |

Every command returns the updated `TaskWorkflow`. Removal moves tasks and switches rules off in
one transaction (§5.6).

### 3.4 Agent tools

The tools, their input schemas and risk class `write` are registered in L08 §5.10. This document
owns their effect:

| Tool                    | Effect                                                                                                                                                                                                                                                                                      | Limits                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `task_create`           | `tasks.create` as `agent:<id>`; may set an assignee but never starts a run, from any run including the lead's routing run (§4.3, R55); records agent provenance (§5.13)                                                                                                                     | 20 per run, counted from its tool calls, one of unknown outcome included (R4149); refused `tasks.chain_limit` when the new depth would exceed `guardrails.tasks.maxChainDepth` |
| `task_get`, `task_list` | read                                                                                                                                                                                                                                                                                        |                                                                                                                                                                                |
| `task_update`           | state, priority, labels, due, subtasks, title, description, `waitingReason` (only when moving to needs-you); assignee only on a task assigned to the caller (hand-off) or from the lead's routing run for the task it routes; title, description or assignee writes record agent provenance | needs-you requires `waitingReason`; refusals are `guardrail.denied`                                                                                                            |
| `task_comment`          | comment as the agent; mentions parsed; starts no run (§5.11)                                                                                                                                                                                                                                | 10,000 chars                                                                                                                                                                   |

How many tasks one run tree may get started (the fan-out cap) and what an `agent` instruction
source allows are L09's rules (L09 §5.6, §5.12); this document supplies the counts
(`origin_root_run_id`) and the provenance (§5.13). The lead's routing run only assigns the task it
routes (R55): its `task_create` calls start nothing, and its `task_update(assignee)` on any other
task is refused `guardrail.denied`, so text inside a routed task cannot start work elsewhere.

On a task with a two-way link (§5.10.5), an agent's write is applied in Koda at once and reaches
upstream only through the outbox; text written by a tainted run, a closed value written on another
task than the run's own, and an agent comment when `push_agent_comments` is off are held for the
user (§5.10.5); closed values on the run's own task are pushed.

**Host runs** (R29, R70 4). In M7 a fake host proves this paragraph over the `HostSeam` port, and
M10 repeats it with a real one (R4100). These tools reach the desktop through home services (L24b
§5.19, inputs `{ rootRunId, runId, callId }`); the desktop applies this section with the calling
run's agent (`runId`); `rootRunId` is used only for the fan-out count (work5#13). While the Core
link is down, `task_get` and `task_list` fail with the retryable `host.home_unreachable`, and
`task_create`, `task_update` and `task_comment` are deferred (L18 §5.13.5): the model receives `{
status: 'deferred' }`, and at the next link the write is replayed with its `callId` and decided by
this section then, against the task as it is then (a `task_update` whose task moved in between is
applied field by field; `expectedVersion` is not used for replays). The replay is decided with the
caller's recorded provenance (R77, R79): the taint, instruction source, effective mode and chain
depth the host stored with the call, taint being the stricter of the recorded and the desktop-known
value of the run (L24b §5.19, replayed at §5.28 step 6). A replayed write from a tainted run
therefore records tainted agent provenance (§5.13) and its text is held under §5.10.5 like a live
one; a replay the desktop refuses becomes a needs-you item with the payload (L18 §5.13.5, L25).

### 3.5 Domain events

Emitted (catalogue and payloads in L18 §2.6): `task.created`, `task.updated`,
`task.status_changed` (`{ taskId, fromStateId, toStateId, via?, actor }`), `task.assigned`
(`{ taskId, agentId?, actor, startsRun }`), `task.commented` (`{ taskId, eventId, actor,
mentions[] }`), `task.run_linked`, `task.routing_failed` (`{ taskId, runId?, reason }`),
`task.external_linked` (`{ taskId, source, externalRef, linkId? }`), `task.sync_conflict`
(`{ taskId, linkId, field, kept }`), `task.push_pending` (`{ taskId, linkId, outboxId, field,
reason }`, reason `held_text·other_issue·agent_comment·send_failed`), `task.push_resolved` (`{ taskId, linkId,
outboxId, outcome: pushed·discarded·replaced, expired: boolean }`, `expired` true only for the 30-day
expiry),
`task_source.changed` (`{ linkId, source, accountId, from, to, reason? }`).

Consumed: `run.started`, `run.waiting`, `run.resumed`, `run.completed`, `run.failed`,
`run.cancelled` (L06); `git.branch_created`, `pr.opened`, `pr.ready_for_review`,
`pr.review_requested`, `pr.review_submitted`, `pr.updated`, `checks.completed`, `pr.merged`,
`pr.closed`, `issue.updated` (L20, stored); `checks.updated` (L20, bus-only: it only sets the live
`pr_checks = 'running'`; the stored `checks.completed` sets the final value, so a missed bus event
never leaves a wrong state after a restart) (L20); `integration.event_received` for Linear and
Jira through the durable consumer `task-sync` (L18 §5.7), `integration.account_expired`,
`integration.account_error`, `integration.account_removed`, `integration.account_reconnected`
(L16). Change-feed topics: `tasks`, `task:<id>`, `workflow`, `taskSources`.

**Port offered.** `SearchSource.document('task', id)` (L25 §2.1) returns the fields of the L25
`task` row (title; description and comments; key, labels, assignee name) from this module's tables,
with `hidden = false`; it never returns `null` (no deletion, §5.9).

**Port offered.** `HeldPushSource.list()` (L25 §2.4 rebuild) returns `{ taskId, linkId, count,
oldestAt }` for every task with `awaiting-user` outbox rows, so a rebuilt needs-you projection keeps
one `push:<tsk_id>` row per task. `HeldPushSource.forTask(taskId)` returns the same entry for one
task, or none, read by L25 on each `task.push_resolved` (§4.6).

**Port offered.** `taskSync.onAccountRemoving(accountId)` (internal, called by L16 §5.7 step 4 in
its removal transaction; §5.10.7).

## 4. State machines

### 4.1 Trigger sources

What fires each `WorkflowTrigger` in `work.ts`. Only runs linked to the task (`task_runs`) and
branches or PRs linked to it (§5.5) count. Runs of agents that were only mentioned in a comment
are not `task_runs` and fire nothing (§5.11).

| Trigger             | Fired when                                                                 | Source event                                           | `dedup_key`                               |
| ------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------- |
| `agent-started`     | a linked run enters `running` for the first time                           | `run.started`                                          | `run:<runId>`                             |
| `agent-question`    | a linked run enters `waiting_approval` or `waiting_input`                  | `run.waiting`                                          | `wait:<runId>:<waitSeq>`                  |
| `agent-finished`    | a linked run ends `completed`                                              | `run.completed`                                        | `run:<runId>`                             |
| `agent-failed`      | a linked run ends `failed` (not `cancelled`, not `interrupted`)            | `run.failed`                                           | `run:<runId>`                             |
| `branch-created`    | a branch linked to the task is created (§5.5)                              | `git.branch_created`                                   | `branch:<repoId>:<branch>`                |
| `pr-draft`          | a linked PR is opened as draft                                             | `pr.opened` with `draft`                               | `pr:<repoId>#<n>:draft`                   |
| `pr-opened`         | a linked PR is opened ready, or a draft is marked ready                    | `pr.opened` without `draft`, `pr.ready_for_review`     | `pr:<repoId>#<n>:open`                    |
| `review-requested`  | a reviewer is requested on a linked PR                                     | `pr.review_requested`                                  | `pr:<repoId>#<n>:rr:<reviewer>:<headSha>` |
| `changes-requested` | a review with state `changes_requested` is submitted                       | `pr.review_submitted` with `state = changes_requested` | `review:<repoId>:<reviewId>`              |
| `pr-approved`       | the forge's review decision becomes approved                               | `pr.review_submitted` with `reviewDecision = approved` | `pr:<repoId>#<n>:approved:<headSha>`      |
| `checks-failed`     | the combined checks of the PR head turn `failing`                          | `checks.completed` with `state = failing`              | `pr:<repoId>#<n>:checks:<headSha>`        |
| `pr-merged`         | the linked PR is merged                                                    | `pr.merged`                                            | `pr:<repoId>#<n>:merged`                  |
| `pr-closed`         | the linked PR is closed without merge and no other linked PR is still open | `pr.closed`                                            | `pr:<repoId>#<n>:closed`                  |

The key is built from the event payload, not from `events.seq`, so a forge event that L20 re-polls
and emits again with a new `seq` maps to the same key and is ignored. Forge events themselves are deduplicated
before they are emitted by L20's dedup key, whose per-event suffixes are defined only in L20 §3.6
(L18 §5.7.3 links the same table); the `dedup_key` here is this module's per-task trigger key and
adds no second definition of a forge event's identity.

### 4.2 Rule application

For each fired trigger: look up `workflow_rules[trigger]`. If `state_id` is null, or equals the
task's state, or the task's kind is `cancelled` and the trigger is not `pr-merged`, nothing
happens. Otherwise, in one transaction: set `state_id`/`status`, write a `task_events` row with
`via = trigger`, `dedup_key`, `cause_event_seq`, `from_state_id`, actor = assignee agent (or
`system` when unassigned); emit `task.status_changed`. A state change made by a rule never fires
another rule and never starts a run (§4.3). A trigger whose `(task_id, via, dedup_key)` already
exists is ignored (UNIQUE on `task_events`).

### 4.3 Assignment and linked run

Only these start a task run: a user assignment, move, `tasks.start`, `tasks.create { start }` or
user comment as listed below, and the lead's routing run assigning the task it routes (the only
thing a routing run can start, R55). Moves and assignments by `system` (rules, external sync, undo,
imports) and by any other agent never start one. No run of any kind starts for an archived agent
(L10 §4.1): every row below that would start a run refuses with `agent.archived` instead when the
assignee is archived, and the task stays as it was. The kill switch (L09 §5.16) has the same effect on
these rows (R4641): a start or an assignment that would start a run is refused with
`guardrail.killed`, a move or a comment is applied, and no run starts for it later.

| State                 | Event                                                                                      | Next                                                                                                                           | Who                    |
| --------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| unassigned            | assign agent, task kind ∈ `planned·in-progress·in-review·needs-you`                        | running (run queued)                                                                                                           | user, lead routing run |
| unassigned            | assign agent, kind ∈ `backlog·done·cancelled`                                              | assigned-idle                                                                                                                  | user, lead routing run |
| unassigned            | assign agent                                                                               | assigned-idle (`task.assigned` with `startsRun: false`)                                                                        | other agent, system    |
| unassigned            | assign agent that is archived                                                              | refused `agent.archived`; unchanged                                                                                            | user, lead routing run |
| unassigned            | assign `'lead'`                                                                            | routing (lead run queued, `routing_principal` = the requester)                                                                 | user                   |
| routing               | the routing run calls `task_update(assignee)` on this task                                 | as "assign agent" by the user in `routing_principal`                                                                           | lead routing run       |
| routing               | routing run ends without assigning, or `'lead'` has no agent (`agent.no_lead`, L10 §5.11)  | unassigned; `task.routing_failed` (inbox `failed`, L25)                                                                        | system                 |
| routing               | user assigns an agent, unassigns, `tasks.stop`, or moves the task into a `cancelled` state | the routing run is cancelled; then the row for that event from `unassigned` applies (an unassign or stop leaves it unassigned) | user                   |
| assigned-idle         | `tasks.start`, or a move into `planned·in-progress`                                        | running                                                                                                                        | user                   |
| assigned-idle         | `tasks.start`, a user move or a user comment, assignee archived                            | `tasks.start` refused `agent.archived`; a move or comment is applied, no run                                                   | user                   |
| assigned-idle         | move into any state                                                                        | assigned-idle (no run)                                                                                                         | system, agent          |
| running               | run `completed` / `failed`                                                                 | assigned-idle                                                                                                                  | system                 |
| running               | `tasks.stop`, or any move into a `cancelled` state                                         | assigned-idle (run cancelled, outcome `stopped`)                                                                               | user, system           |
| running               | reassign to B                                                                              | running (A's run cancelled; B's run starts with A's handoff summary)                                                           | user, lead routing run |
| running               | the running agent hands the task to B (`task_update(assignee)`)                            | running until A's run ends, then assigned-idle with B (B starts on a user Start)                                               | assignee agent         |
| running               | unassign                                                                                   | unassigned (run cancelled)                                                                                                     | user                   |
| any assigned          | assign `'lead'`                                                                            | as unassign (an active run is cancelled), then routing from `unassigned`                                                       | user                   |
| running (handed to B) | user comment, while A's run is still active                                                | comment stored and queued for B; B's run starts with it when A's run ends (one active linked run per task)                     | user                   |
| any assigned          | user comment, task kind not `done`/`cancelled`                                             | running (comment queued as input)                                                                                              | user                   |
| any assigned          | user comment on a `done`/`cancelled` task                                                  | unchanged; comment stored and `task.commented` emitted; no run                                                                 | user                   |
| any assigned          | user comment with `reopenAndStart`                                                         | moved to the first `planned` state, then running with the comment as input                                                     | user                   |
| any                   | assignee agent deleted                                                                     | unassigned (L10 cascade)                                                                                                       | system                 |

"Running" covers every non-terminal run state of L06 (`queued`, `running`, `held`, `paused`,
`waiting_*`, `interrupted`). One active linked run per task at a time. An assignment by an agent
that does not start a run shows a Start button in the drawer and an inbox `notice` (L25 §5.2).

A run that has to end first is settled before the next one starts, and each step can be found
again after a crash: the cancelled run names no successor, the task does. A comment that waits for
such a run stays on the task. When the next run cannot start because no model is reachable (a
locked vault at boot), it is tried again when the vault opens or a connection comes back (R4226).

A restore or an import ends the runs of the backup without an event (L02 §4.4). The first boot
closes their rows as `stopped`, and a task that waited for an answer of such a run returns to
where it was (§5.4, R4709). Nothing starts by itself: the task shows Start. A comment of the copy
that waited for another run, or for a model, stays on the task and is part of the next run (R4739).

### 4.4 `TaskDevelopment.run.state` mapping

| L06 run state                       | `state`                   | `waiting`     | What the task says                                               |
| ----------------------------------- | ------------------------- | ------------- | ---------------------------------------------------------------- |
| `queued`                            | `waiting`                 | `queued`      | it starts when its turn comes                                    |
| `held`                              | `waiting`                 | `held`        | it is on hold, and the conversation says why (`runs.holdReason`) |
| `paused`                            | `waiting`                 | `paused`      | it is paused                                                     |
| `interrupted`                       | `waiting`                 | `interrupted` | it was interrupted                                               |
| `waiting_approval`, `waiting_input` | `waiting`                 | `answer`      | the agent is stopped until the person answers                    |
| `running`                           | `working`                 | —             | the agent works on it now                                        |
| `completed`                         | `finished`                | —             | `summary`: first line of the final message, ≤ 140 chars          |
| `failed`                            | `failed`                  | —             | it stopped with an error                                         |
| `cancelled`                         | `stopped` (new value, §9) | —             | it was stopped before it finished                                |

`at` is the last state change; `href` is `/chat/<conversation_id>`.

`summary` holds only text a model wrote, which is the finished row. In every other state it is
empty and the client writes the line from `state` and `waiting` (R4225, R5677). Only `answer` tells
the person that something waits for them.

### 4.5 Task source link (`task_source_links.state`)

| State          | Event                                                                                                                               | Next                                                                                                                                                             | Who    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| —              | `taskSources.create`                                                                                                                | `active`; the first sync stores the cursor and imports nothing (§5.10.2)                                                                                         | user   |
| `active`       | `taskSources.update { paused: true }`                                                                                               | `paused` (`user`); no polls, no pushes; the outbox keeps its rows                                                                                                | user   |
| `active`       | account expired or errored (L16 events)                                                                                             | `disconnected` (`account`); §5.10.7                                                                                                                              | system |
| any            | account removed (L16 §5.7 step 4 calls `taskSync.onAccountRemoving(accountId)` before the account row and, by cascade, the link go) | removed, as `taskSources.remove`: tasks unlinked, outbox rows `dropped`, `task_source.changed`, one inbox notice naming how many changes were not sent (§5.10.7) | system |
| `active`       | the vendor refuses the scope (team or project gone, permission removed)                                                             | `paused` (`scope_missing`)                                                                                                                                       | system |
| `active`       | 20 upstream items in an hour fail their schema (vendor change)                                                                      | `paused` (`schema`); L16's catalogue job flags the source                                                                                                        | system |
| `paused`       | `taskSources.update { paused: false }`, cause resolved                                                                              | `active`; sync resumes from the cursor; the outbox drains (§5.10.5)                                                                                              | user   |
| `disconnected` | `integration.account_reconnected`                                                                                                   | `active`; first sync reconciles every task of the link (§5.10.7)                                                                                                 | system |
| `disconnected` | 30 days pass                                                                                                                        | stays `disconnected`; its `pending` outbox rows are `dropped` (§4.6)                                                                                             | system |
| any            | `taskSources.remove`                                                                                                                | removed; tasks unlinked, outbox rows `dropped` (§5.10.7)                                                                                                         | user   |

A workspace import (L02 §5.10) sets every link `paused` (`import`) with `two_way = 0` and its open
outbox rows `dropped`, before the first start; a comment among them becomes `koda-only`. The user
resumes the link and turns two-way on again (R4130, R4289).

Every change emits `task_source.changed`.

### 4.6 Outbox row (`task_sync_outbox.state`, two-way links)

Rewritten to match §5.10.6 (R81, work4#9, #11). Final states: `sent`, `dropped`. A field is
**auto-resolvable** when §5.10.6 decides it without the user (state, priority, due date, assignee,
labels); title and description are not. "Upstream changed" means the upstream field's hash differs
from the row's `base_hash` in the whole-issue read taken before the push (§5.10.5).

| State                          | Event                                                                                                                                                                           | Next                                                                                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —                              | a Koda write to a synced field of a task whose link has `two_way = 1` (§5.10.5)                                                                                                 | `awaiting-user` when §5.10.5 holds the value (a `task_field_holds` row), else `pending`                                                                                                                                                                                                  |
| `pending`·`sending`·`conflict` | the whole-issue read before a push (or the read after a lost answer, or any sync of a `conflict` row) shows the upstream field's hash equal to the row's `value_hash` (work5#8) | `sent`; `external_hashes[field]` and `external_updated_at` advanced as after an accepted push; no conflict, no history entry; a hold of the field is deleted (the value is already upstream)                                                                                             |
| `awaiting-user`                | `tasks.resolvePush { push }` (optionally with an edited value, which replaces the Koda field value in the same transaction as a user write, §5.10.5)                            | `pending`; the hold row is deleted; `task.push_resolved` (`pushed`)                                                                                                                                                                                                                      |
| `awaiting-user`                | upstream changed (§5.10.4 step 2 or the pre-push read), auto-resolvable field or labels (work5#7)                                                                               | as the matching `pending` rows below (re-based, merged, or `dropped` with the upstream value applied, which ends the hold, §5.10.4 step 2); a row that stays non-final stays `awaiting-user`                                                                                             |
| `awaiting-user`                | upstream changed, title or description (work5#7)                                                                                                                                | `conflict` with the hold kept (`conflict_since` = now); the upstream value is applied in Koda and the held text is kept in history (`::external:conflict:<field>`); `task.sync_conflict` and `task.push_resolved` (`replaced`)                                                           |
| `awaiting-user`                | `tasks.resolvePush { discard }`, or 30 days pass                                                                                                                                | `dropped` (`task.push_resolved` `discarded`, `expired` on the timeout); the Koda value stays in Koda and so does the hold                                                                                                                                                                |
| `pending`                      | link `active`, upstream unchanged                                                                                                                                               | `sending` (written before the call), then `sent` when the vendor accepts it; the issue is re-read and §5.10.4 step 2 applied (§5.10.5)                                                                                                                                                   |
| `pending`                      | upstream changed, auto-resolvable field, Koda's write later (§5.10.6)                                                                                                           | stays `pending`, re-based: `base_hash` = the upstream hash just read; then as the row above                                                                                                                                                                                              |
| `pending`                      | upstream changed, auto-resolvable field, upstream later or tie                                                                                                                  | `dropped`; upstream value applied in Koda; `::external:conflict:<field>` records Koda's value                                                                                                                                                                                            |
| `pending`                      | upstream changed, labels                                                                                                                                                        | stays `pending` with the merged set of §5.10.6 as its value and the upstream hash as `base_hash`                                                                                                                                                                                         |
| `pending`                      | upstream changed, title or description                                                                                                                                          | `conflict` (`conflict_since` = now); upstream value applied in Koda; `task.sync_conflict`                                                                                                                                                                                                |
| `pending`·`sending`            | transient vendor error (429, 5xx, network)                                                                                                                                      | `pending`, retried with ×2 backoff up to 1 h; 10 attempts then `conflict` with `last_error` (a comment: `awaiting-user`, below)                                                                                                                                                          |
| `pending`·`sending`            | permanent vendor error (403, 404, validation, Jira `tasks.no_transition`), field write                                                                                          | `conflict` with `last_error`                                                                                                                                                                                                                                                             |
| `pending`·`sending`            | permanent vendor error, or the 10th transient one, comment (work5#9)                                                                                                            | `awaiting-user` with `last_error`, no hold row; "Not sent — Retry / Discard" through `tasks.resolvePush`; `task.push_pending` (`send_failed`)                                                                                                                                            |
| `sending`                      | the vendor's answer is lost (crash, timeout) — field write                                                                                                                      | `pending`; the write is repeated (a field write is idempotent). A restore leaves every open push in this state (L02 §4.4, R4130)                                                                                                                                                         |
| `sending`                      | the vendor's answer is lost — comment                                                                                                                                           | the marker is looked up upstream (§5.10.5): found → `sent`, `remote_id` adopted; not found → `pending` and retried                                                                                                                                                                       |
| `sending`                      | a newer Koda write to the same field (not comments)                                                                                                                             | the in-flight row is not touched; the new row is created `pending` (or `awaiting-user` when held) and waits behind it — the one exception to one non-final row per field — and is decided by the rows above once the in-flight row is final (it is re-based on the read after that push) |
| `conflict`                     | `tasks.resolveConflict` keep `koda`                                                                                                                                             | `pending` with `base_hash` = the current upstream hash; a hold of the field is deleted (the user chose to send that text)                                                                                                                                                                |
| `conflict`                     | `tasks.resolveConflict` keep `upstream`                                                                                                                                         | `dropped`; the upstream value stays in Koda; a hold of the field is deleted (§5.10.4 step 2: the held text is gone from Koda)                                                                                                                                                            |
| `conflict`                     | upstream changes the field again                                                                                                                                                | stays `conflict` (`conflict_since` kept); the new upstream value is applied in Koda and `external_hashes[field]` updated; the row's Koda text stays in history                                                                                                                           |
| `conflict`                     | a newer Koda write to the same field                                                                                                                                            | the old row is `dropped` (`replaced`); the new row inherits `conflict` and `conflict_since` (held if §5.10.5 holds it, then `awaiting-user`)                                                                                                                                             |
| `conflict`                     | 30 days pass                                                                                                                                                                    | `dropped` with an inbox notice (`task.push_resolved`, `expired`)                                                                                                                                                                                                                         |
| `pending`                      | a newer Koda write to the same field (not comments)                                                                                                                             | the old row is `dropped` (`replaced`); the new row starts as in the first row                                                                                                                                                                                                            |
| `awaiting-user`                | a newer Koda write to the same field (not comments)                                                                                                                             | the old row is `dropped` (`replaced`); the new row is `awaiting-user` while the field's hold exists (§5.10.5), whoever wrote it                                                                                                                                                          |
| `pending`                      | the link has been `disconnected` for 30 days (§5.10.7)                                                                                                                          | `dropped` with an inbox notice; `task.push_resolved` (`discarded`, `expired`)                                                                                                                                                                                                            |
| any non-final                  | link removed (`taskSources.remove`, account removed) or `two_way` turned off                                                                                                    | `dropped`; `task.push_resolved` (`discarded`) for a row that was `awaiting-user`                                                                                                                                                                                                         |

**Leaving `awaiting-user`** (tasks-usage #1). Every transition that takes a row out of
`awaiting-user` emits `task.push_resolved` for it in the same transaction: `pushed` on
`resolvePush { push }`; `discarded` on `resolvePush { discard }`, the 30-day expiry (with
`expired`), link removal and `two_way` turned off; `replaced` on a newer write, on an upstream value
applied, and on the move to `conflict`. L25 re-reads `HeldPushSource` for the task on each one
(L25 §5.13), so the task's `push:<tsk_id>` needs-you row goes with its last held row.

Only one non-final row exists per `(task_id, field)` except for comments and the row waiting behind
an in-flight `sending` row. Comments never conflict
(§5.10.6) and `conflict` is never a comment state: a comment row goes `pending → sending → sent`,
`awaiting-user` first when held, and `awaiting-user` (with `last_error`) when the vendor refuses it.
The upstream-changed rows apply to field writes only.

## 5. Rules and limits

### 5.1 Keys

`KODA-<n>` comes from `task_key_counter`, incremented in the create transaction. Keys are never
reused or renumbered; imported issues get Koda keys too. The prefix `KODA` is fixed in M7.

### 5.2 Creation

Missing `stateId` → first state of `status` (default `planned`; a closed kind falls back to
`planned` as in the dialog). `start: true` (user only) moves to the first `in-progress` state and
starts the run. New tasks rank first in their state, and so does a task whose state changes without
a named place (R4141). While no module that starts runs is composed, `start: true`, `'lead'` and
`reopenAndStart` answer `rpc.not_found` and write nothing (R4140). `version` counts edits and moves
between states; a comment and a change of order leave it alone (R4142). Limits: 100,000 tasks per workspace
(`tasks.limit_reached`). `due_at` is displayed and filtered only: M7 has no due-date reminder,
notification or rule. A due date is a day: every screen reads it, and stores a picked one, in the zone
of the setting `timezone`, and a task is overdue once that day is over (R4746).

### 5.3 Run start

The Core finds or creates the task conversation for `(task, agent)`: a `dm` conversation with
`task_id` set (L06 §2.1) and title `KODA-n · <title>`; it is reused for later runs of the same pair.
The run has `trigger = 'task'` and `task_id` (L06 §2.3), and its ledger rows carry `task_id` with
the purpose of the call (L21 §5.1): `chat` for the assignee's run, `routing` for the lead's routing
run (R36). The run input is built from: key, title, description, state name,
priority, due date, labels, subtasks, links, `TaskDevelopment`, and the last 20 comments; untrusted
parts (imported issue bodies, text written by agents, comments by agents) are delimited as data
(L09). The run gets the task tools of §3.4 scoped to this task, and `repo_id`/`host_id` decide its
execution target (L00 §4.8). Initiating principal, instruction source, taint and mode cap follow
§5.13.

Concurrency is L06 §5.4: over the agent's `taskLimit` the run is `held` with reason `agent-busy`;
over the global, provider-connection or host limit it is `held` with `task-limit` (L00 §5.1, R5);
the drawer shows `waiting`. Many tasks may run in parallel across agents and, up to `taskLimit`,
on one agent. Reassignment passes L06's handoff summary (≤ 8,000 chars) inside untrusted-data
delimiters, and B's run starts in A's run's taint state at least (R56: taint follows text; L09 §4.3
owns the rule), whatever the task's own provenance. "Let Nova decide" (`'lead'`) starts a run of the
workspace lead (L10 §5.11) with the roster of non-archived agents and the task tools; the mock
`pickAssignee` is removed.

### 5.4 Needs you

A task enters needs-you by the `agent-question`/`agent-failed` rules, by `task_update` from an
agent with a `waitingReason`, or by a user move (reason stays empty). On entry the previous state
is saved in `pre_wait_state_id`. When the wait that caused it ends (`run.resumed` for the same run,
or approval answered), the task returns to `pre_wait_state_id` if it is still in needs-you; the
return is logged with `via` of the original trigger, `dedup_key` `resume:<runId>:<waitSeq>` and
code `::resumed`. A linked run that ends (completed, failed or stopped by `tasks.stop`) while the
task is in needs-you because of that run's wait also returns the task to `pre_wait_state_id`, logged
the same way with `dedup_key` `end:<runId>`, so stopping a run that waited on an approval never
leaves the task waiting on nothing. Leaving needs-you any other way clears `waiting_reason` and
`pre_wait_state_id`.

### 5.5 Development sync with L20

Link resolution for a branch or PR, first match wins:

1. The branch recorded by `tasks.createBranch` or by a worktree created with `taskId` (L20).
2. A PR whose head branch equals the task's linked `branch_name`.
3. The key regex `\bkoda-(\d+)\b`, case-insensitive, in the branch name, then the PR title, then
   the PR body (first 4 KB) — only for a PR authored by one of the user's connected forge accounts
   (L16) or a branch pushed from a Koda worktree. Any other match (another contributor, another
   Koda workspace using the same numbers) creates a `task_link_suggestions` row instead; it links
   only when the user accepts it, and fires no trigger before that.

A PR from a fork never links by its branch name or its author: it is a suggestion, whoever wrote it.
`task_link_suggestions` is also where a link lives: an `accepted` row is a link, written at once for
the matches above and by the user for the others. A dismissed row stays dismissed. A task keeps its
20 newest pending ones (R4224).

A PR links to at most 5 tasks. The PR shown is the newest open one; with none open, the most
recently merged or closed. `pr-closed` fires only when no other PR linked to the task is open, so
closing a superseded duplicate does not cancel the task. `pr_checks`: `failing` if any check on the
head SHA failed, else `running` if any is pending, else `passing` if any exist, else `none`.
`repo_id` is set from the first linked branch when the task has none. `tasks.createBranch` names
the branch `<owner>/<key>-<slug>` (owner = assignee slug, else setting `git.branchPrefix` without
its trailing slash; slug from the title, ASCII, total ≤ 48 chars, as `lib/development.ts`), creates
it from `base` (default: repo default branch) without checkout, and lets `git.branch_created` fire the
rule. With several trusted repos and no `repoId` it fails with `tasks.repo_required`.

### 5.6 Workflow edits

State names: trimmed, single spaces, 1–40 chars, unique case-insensitively against the displayed
names (an unnamed built-in state compares by its translated name in every shipped locale, en and
pt-BR, kept as a constant table in the tasks module and compared with the locales by a test, R4146;
comparing is not producing text). `needs-you`
cannot be added to, renamed, recoloured, moved or removed. `removeState` requires `moveToId` of the
same category; in one transaction it moves the tasks (one `::status:` event each, actor user),
sets rules that pointed at the state to `null`, points `pre_wait_state_id` of waiting tasks at
`moveToId`, and deletes it. The dialog says that automations that point to the state are turned
off, whatever its number of tasks (R5762). Labels are normalised exactly as
`normalizeLabel` (lowercase, spaces → `-`, only letters, digits, `_`, `-`); renaming updates
`task_labels` rows in the same transaction (merging duplicates); removing deletes them. Tasks may
carry names that are not in the catalogue (imports).

### 5.7 History codes

`task_events.code` uses the UI's `::` codes; new codes are added and rendered by `parseEvent`:

| Code                                              | Meaning                                         |
| ------------------------------------------------- | ----------------------------------------------- |
| `::created`                                       | task created (`::created:<source>` for imports) |
| `::status:<stateId>`                              | moved                                           |
| `::assigned:<agentId>` / `::assigned:`            | assigned / unassigned                           |
| `::priority:<p>`                                  | priority set                                    |
| `::due:<iso>` / `::due:`                          | due date set / cleared                          |
| `::labels:+a,-b`                                  | labels added/removed                            |
| `::title`                                         | title edited                                    |
| `::comment`                                       | comment; markdown in `text`                     |
| `::run:<started·finished·failed·stopped>:<runId>` | linked run milestones                           |
| `::branch:<name>` / `::pr:<number>`               | development linked                              |
| `::resumed`                                       | returned from needs-you                         |
| `::external:<updated·closed·reopened>`            | upstream change applied                         |
| `::external:deleted`                              | issue deleted or archived upstream              |
| `::external:conflict:<field>`                     | both sides changed a field (§5.10.6)            |
| `::external:pushed:<field>` / `::external:held`   | outbox row sent / waiting for the user          |
| `::external:linked` / `::external:unlinked`       | joined or left a source link                    |
| `::routing-failed`                                | the lead did not assign the task                |

Edits of description, subtasks and links are not logged. Every move stores `from_state_id`. Undo
(`tasks.undoTransition`) applies to `via` moves only, within 10 minutes, and only while the task is
still in the state the move put it in and no later move happened, even one that brought it back; it
sets `undone_at` and restores `from_state_id` without a new event, and the undone move leaves the
history (R4147). A label change too long for one code is split over several entries (R4148). Undo is a `system` move: it starts no run (§4.3).

### 5.8 Views and filters

Server-side filtering matches `lib/filters.ts` exactly: AND across filter keys, OR within a key;
labels match any; `query` matches title, key and labels case-insensitively (substring); closed
kinds are left out unless `showClosed` or their state is in `filters.states`. Board order is
`(state position, rank)`; list grouping is done by the client from the same page. The board loads
all open tasks (`limit` 500 per page, pages until done); "Show closed" loads closed tasks of the
last 90 days by `closed_at`, older ones through search or a closed state named in `filters.states`
(R4143). A page of tasks or events also ends at 512 KiB, with a cursor (R4145). View state (board/list, group by, filters,
collapsed columns) stays a device preference in `view-store`.

### 5.9 No deletion

There is no delete command: cancelling is the way to drop a task (reason: inbox items, links and
history point at tasks, and the UI offers no delete). Workspace erase (L02) removes everything.

### 5.10 External sources

#### 5.10.1 Sources and transports

| `source`           | Transport                                                                                                                                                                                                                         | Sync                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `koda`             | native                                                                                                                                                                                                                            | —                                              |
| `github`, `gitlab` | `tasks.importIssue` through L20's native forge connector; upstream changes arrive as L20's `issue.updated` on every forge poll or webhook (L18 §5.7)                                                                              | one way: title, body, labels, open/closed      |
| `linear`, `jira`   | `api`: the vendor's API with the L16 account's API-capable credential (L18 §5.7.1 "Credential for event access"); changes arrive through the L18 intake (poll with cursor, or the vendor webhook when a reachable address exists) | one way by default; two way per link (§5.10.5) |
| `linear`, `jira`   | `mcp`: when the account has no API-capable credential, import and refresh use the vendor MCP server's issue fetch tool (§5.10.8)                                                                                                  | one way, refresh every 15 min                  |

The `api` transport is the default and the only one that can write: MCP tool output has no stable
schema and no change feed (finding 30), so it serves import and one-way refresh only, and the link
editor offers "Add an API key to sync both ways" (L16 API credential) instead of hiding two-way
sync.

The credential of Jira is one secret with the site, the e-mail and the token (R4281, L18 §5.7.1).
`external_ref` starts with the site, and a link compares it before each read and write: a credential
for another site pauses the links with `scope_missing` and nothing is written there.

#### 5.10.2 Import and links

- **One issue.** `tasks.importExternal` (or `tasks.importIssue` for forges) accepts a key
  (`ENG-123`), a URL or an id, fetches the issue, and creates a task with `source`, `external_ref`,
  `external_key`, `external_url`, its mapped fields (§5.10.3) and the latest 20 upstream comments as
  `external` events. Importing an issue already imported returns `tasks.already_imported` with the
  existing `taskId` (dedup on `(source, external_ref)`; for a forge `external_ref` is
  `<repoId>#<number>` and `external_key` is `#<number>`, R4228). When the issue's team or project has a link,
  the task joins it (`external_link_id`); otherwise it is a one-off import that still refreshes one
  way through its account. A task whose link or account is gone (§5.10.7) counts as not imported:
  importing its issue again gives the same task back to the issue, with the values of the tracker
  (R4706).
- **Linked team or project.** `taskSources.create` links one Linear team or Jira project, which the user
  picks from `taskSources.scopes` or types as an id or key (the list is empty over an MCP server that
  lists none). With
  `import_mode = 'auto'` every issue created upstream after the link that matches `filter` becomes a
  task (≤ 200 per sync, the rest on the next one); issues that existed before the link are imported
  only by the user ("Import existing", up to 500 through `tasks.searchExternal`). With `manual` only
  issues the user imports join it.
- **Assignment on import.** An imported issue is unassigned in Koda unless the user picks an agent,
  `assignee_map` maps its upstream assignee, or the link has `default_assignee_agent_id`; the last two
  are `system` assignments: they start no run (§4.3) and put a Start button in the drawer and an
  inbox notice (L25 `task_handoff`).
- **Provenance.** Every import is a `system` provenance write with `origin_tainted = 1` and
  `origin_mode_cap = 'auto-edit'` (§5.13): the issue text comes from a third party, so runs of an
  imported task start tainted, are capped at `auto-edit` when the routing lead starts them, and
  its text is delimited as data (L09).

#### 5.10.3 Field mapping

| Field                        | Upstream → Koda                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Koda → upstream (two-way only)                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| state                        | `state_map.in[upstream state]`; defaults: Linear `triage`, `backlog` → first `backlog`; `unstarted` → first `planned`; `started` → first `in-progress` (a started state named like "review" → first `in-review`); `completed` → first `done`; `canceled` → first `cancelled`. Jira status category `To Do` → `planned` (status named "Backlog" → `backlog`), `In Progress` → `in-progress` (named like "review" → `in-review`), `Done` → `done` (resolution "Won't Do", "Duplicate", "Cancelled" → `cancelled`) | `state_map.out[Koda state]`: the first upstream state of the matching type; `needs-you` maps to `null` (Koda-only; nothing pushed). Jira moves use the issue's available transitions; a state with no transition from the current one is a `conflict` with `last_error = 'no_transition'`                                                |
| title                        | replaces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | replaces                                                                                                                                                                                                                                                                                                                                 |
| description                  | Linear Markdown as is; Jira ADF converted to Markdown (tables, panels and mentions kept as text)                                                                                                                                                                                                                                                                                                                                                                                                                | pushed only after a Koda edit of the description; Markdown → ADF; the drawer says the conversion is lossy for Jira. Hashes of a Jira description (`value_hash`, `base_hash`, `external_hashes`) are taken over the canonical form `adfToMarkdown(markdownToAdf(text))` on both sides, so a pushed value and its read-back hash are equal |
| labels                       | Linear labels / Jira labels → `task_labels` with `origin = 'upstream'` (normalised, §5.6); Koda-only labels (`origin = 'koda'`) stay                                                                                                                                                                                                                                                                                                                                                                            | upstream labels only (`origin = 'upstream'` added or removed in Koda); `koda` labels are never pushed                                                                                                                                                                                                                                    |
| priority                     | Linear 1 urgent, 2 high, 3 medium, 4 low, 0 none; Jira Highest → urgent, High → high, Medium → medium, Low and Lowest → low                                                                                                                                                                                                                                                                                                                                                                                     | the inverse; Jira `low` → Low                                                                                                                                                                                                                                                                                                            |
| due date                     | Linear `dueDate`, Jira `duedate` → `due_at` (00:00 in the workspace time zone)                                                                                                                                                                                                                                                                                                                                                                                                                                  | the date part                                                                                                                                                                                                                                                                                                                            |
| assignee                     | `external_assignee` always; `assignee_map[upstream user]` → a `system` assignment of that agent (no run); otherwise the Koda assignee is unchanged                                                                                                                                                                                                                                                                                                                                                              | with `assign_upstream`: assigning any agent in Koda sets the upstream assignee to the account's own user (the agent works for the user); unassigning in Koda changes nothing upstream                                                                                                                                                    |
| comments                     | each upstream comment → `task_events` `::comment` with `actor_kind = 'external'`, `external_author`, `external_id`; never queued as input to a running agent (they are third-party text); included, delimited, in the input of the next run (§5.3)                                                                                                                                                                                                                                                              | user comments always; agent comments only with `push_agent_comments`, prefixed `[<agent name>]`; each push carries the outbox marker (§5.10.5) and the created comment's id is stored as `remote_id` and `external_id`, so a retry adopts it and the next sync does not import it back                                                   |
| subtasks, links, development | not synced (Koda-only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —                                                                                                                                                                                                                                                                                                                                        |

`taskSources.preview` returns the upstream states and the default map; the user may change any entry
before or after creating the link. A `state_map.in` entry for an upstream state created later
defaults by its type at first sight and is shown as "new" in the link editor.

#### 5.10.4 Inbound sync

The `task-sync` consumer reads `integration.event_received` events of Linear and Jira resources that
have a link or a one-off import (the L18 intake watches them with the internal event `issue.changed`,
dedup key `issue:<id>:changed:<updatedAt>`; triggers use the finer Linear and Jira events of L18 §5.7.3) and `issue.updated` for forges.
The consumer only notes the issue in its transaction; the issue is read after it, and the note goes in
the transaction that merges what was read (R4280). The first poll of a resource and a gap name no
issue, so the link reads all its tasks and its newest issues (R4282). For each issue, in one
transaction:

1. Skip only when upstream `updatedAt` < `external_updated_at`, or when it is equal and every
   synced field's upstream hash equals `external_hashes` (R81, work4#8). Applying an equal snapshot
   is idempotent, so a change made upstream just before Koda's own push (same issue-level
   `updatedAt` after the push) is still applied, and a poll and a webhook carrying the same change
   apply once.
2. Per synced field, compare three hashes: upstream, `external_hashes[field]` (last agreed) and
   Koda's current value. Upstream unchanged → nothing. Upstream changed and Koda unchanged, or the
   link one-way → **upstream wins**: the field is replaced, `external_hashes[field]` and
   `external_field_times[field]` updated, and any `task_field_holds` row of the field deleted (the
   held text is gone from Koda). Both changed → the field's non-final outbox row decides by §4.6;
   with no such row (a two-way field changed in Koda while the link was paused, a push that expired
   after 30 days, an edit on a one-way link), §5.10.6 decides for a title or a description: the
   upstream value is applied and Koda's text stays in the history (`::external:conflict:<field>`,
   R4704).
   Per-field change times come from the vendor (Linear issue history, Jira `changelog`, both
   fetched by the intake with the issue; L18 §5.7.1); when a time is missing the field's time is
   taken as the issue's `updatedAt`.
3. State changes are `system` moves with `via = 'external'` (`::external:updated`, or `closed`,
   `reopened`); they never start a run (§4.3) and never fire workflow rules (§4.2 applies only to
   the triggers of §4.1).
4. New upstream comments become `external` events (a list of forge issues carries none, so they are
   read for the changed issue after the transaction; when that fails the next change brings them,
   R4228); a comment whose `external_id` exists, or that
   carries the marker of one of this link's outbox rows (Linear: its id equals a row's `marker`;
   Jira: comment property `koda.outbox` names a row), is not imported: it is linked to the Koda
   comment instead (`external_id` and `remote_id` set). `@Name` in it is plain text (§5.11).
5. An issue deleted or archived upstream moves the task to the first `cancelled` state
   (`::external:deleted`) unless it is `done`; the task keeps its data and its `external_updated_at`,
   so an issue that is readable again, unchanged, opens the task again (R4705). Jira does not list a deleted or
   moved issue as changed, so the next read of the whole issue finds it (R4288).
6. Applying upstream values never creates an outbox row: inbound changes are not echoed back.

After the transaction, `external_updated_at` is set to the snapshot's `updatedAt` when it is
larger. Inbound sync is a provenance write of its own kind (§5.13): it sets `origin_tainted = 1`
and `origin_mode_cap` = min(current, `auto-edit`), and changes no other `origin_*` value.

Latency follows the intake (L18 §5.7.1): webhook ≤ 10 s, poll about one interval. The `sync_jobs`
row of the account is L18's (`integration-events:<accountId>`). The link's intake is always the
desktop's: installing an automation on a host never re-points a vendor hook (L18 §5.7, R82).

#### 5.10.5 Two-way sync (opt-in per link)

`taskSources.setTwoWay` is local-only and shows the statement (`settings:taskSources.risk.twoWay`): Koda will
change issues in <team or project> as <account user>, including changes agents make, and those
changes are visible to everyone with access there. It needs the API transport and the vendor write
permission listed by L16's guide. Neither vendor tells what a key may write, so the first refused
push shows it: its row becomes a `conflict` with `last_error = 'integrations.scope_missing'` (R4284).

A label that the tracker does not have stays a Koda label and is not created there (R4283).

With `two_way = 1`, every Koda write to a synced field of a linked task (by a user, an agent through
§3.4, a workflow rule or an undo) is applied in Koda at once and queued in `task_sync_outbox` with
`base_hash` = the field's `external_hashes` value; the outbox drains in creation order per task while
the link is `active` (§4.6). Before each push the whole issue is read (R81, work4#8): §5.10.4
step 2 is applied to every field from that snapshot in one transaction, then the row is decided by
§4.6 (unchanged since `base_hash` → pushed; changed → §5.10.6). After the vendor accepts the push
the issue is read again (or taken from the mutation's answer when it returns the whole issue), step
2 is applied to that snapshot with the pushed field as agreed, and only then are
`external_hashes[field]` (the hash of the value read back, in the canonical form of §5.10.3 for a
Jira description) and `external_updated_at` advanced; Koda keeps its own text (a lossy Jira round
trip does not rewrite it, and the next poll sees no change because the hashes agree); so the next poll does not see Koda's
own write as an upstream change and does not hide a change someone made upstream just before it.

**Comment idempotency** (R81, work4#11). A comment row gets `marker` = a value derived from its id
when it is created: Linear, a UUID v5 of the `tso_` id, sent as the client-supplied comment `id`;
Jira, the comment property `koda.outbox = <tso_id>` sent in the create request. The row is
`sending` before the call. When the answer is lost, the outbox reads the marker upstream before any
retry (Linear: the comment by that id; Jira: the issue's comments newer than `created_at` with
their properties) and adopts a found comment. The upstream comment id is stored as `remote_id` and
on the Koda comment as `external_id` in the same transaction as `sent`. The vendor facts (Linear
accepts a client id, Jira accepts comment properties on create) are recorded in L16's m5-verify
spike.

A link with `two_way = 1` or `transport = 'mcp'` owns the `sync_jobs` row `task-sync:<tsl_id>`
(L22 §2.1, §5.6), created with the link and removed when it is unlinked: `running` while the outbox
drains or an MCP refresh pass (§5.10.8) runs, `idle` with `last_success_at` after it, `failing` with
`last_error` while pushes or the pass fail; each change emits `sync_job.changed`. "Sync now" marks
the outbox and the next refresh pass due at once.

**Pushes held for the user** (R81, work4#10). Taint belongs to the value being pushed, not to the
writer. A value is **held** when a `task_field_holds` row exists for its field, and an outbox row
for a held field is `awaiting-user`. A hold is created, with the writing run's taint sources, by:

| Write                                                                                                                                                                   | Hold reason     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| free text — title, description, a comment, a label name that does not exist upstream — written by an agent run that was tainted when it wrote, unless `push_agent_text` | `held_text`     |
| any field written by an agent run on a task other than the one the run works on (its own `task_id`)                                                                     | `other_issue`   |
| an agent comment while `push_agent_comments` is off (the comment shows "Not sent to <source>" with "Send" in its menu)                                                  | `agent_comment` |

Closed values — state, priority, due date, labels that already exist upstream, assignee set to the
account's own user — written by any run on its own task are pushed without asking, even from a
tainted run: they carry no text and reach no other issue. User writes, workflow-rule moves and
undos are pushed as the user chose when turning two-way on.

The holds of a title and a description are also made while nothing is sent: on a one-way link and
on a task imported without a link. The words are still in the text when the user turns two-way on
later (R4702). Such a hold ends when the text of the tracker is back in the field.

While a field is held, every later Koda write to it is held as well, whoever makes it (a user's
one-word fix from a phone keeps the agent's text around it): its value may contain the held text,
so the replacement is not an untainted value. The hold ends only when the user sends at the task
(`tasks.resolvePush { push }`, where the value can also be edited before sending: an edited value
replaces the Koda field value in the same transaction, as a user write, so Koda and upstream agree
after the push), when the user keeps upstream's value in a conflict, or when an upstream value
replaces the Koda value (§5.10.4 step 2). Discarding keeps the Koda value and its hold.

Held rows of one task are one needs-you row `push:<tsk_id>` and one inbox decision item coalesced
per task (`task-push:<tsk_id>`, "N changes waiting to be sent to <source>", L25 §2.4, §5.2); each
held row emits `task.push_pending` with its reason. "Send" without `outboxIds` sends every held
row of the task.

`push_agent_text` ("Send agents' text without asking", local-only) lifts the `held_text` hold for
the link knowingly; turning it on shows the statement (`settings:taskSources.risk.text`): text an
agent wrote after reading untrusted content, including an injected issue, will be posted to
<team or project> as <account user> without review. It does not lift `other_issue` or
`agent_comment`.

Turning `push_agent_text` or `push_agent_comments` off also counts for what is already waiting: a
`pending` row that the switch allowed becomes `awaiting-user` with its reason (R4703).

A field with nothing to send any more (the task was unassigned) ends its waiting row (`dropped`,
`replaced`). A hold ends with a push only when no newer value of the field waits behind it.

#### 5.10.6 Conflicts

A conflict is a field that both sides changed since the last agreed sync. Rules:

| Field                               | Rule                                                                                                                                                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| comments                            | never conflict: both sides' comments are kept                                                                                                                                                                                                                           |
| labels                              | merged: added on either side are added, removed on either side are removed                                                                                                                                                                                              |
| state, priority, due date, assignee | the later change wins by timestamp (`external_field_times[field]` from Linear issue history or the Jira `changelog` vs the outbox row's `koda_at`); ties, or no upstream field time → upstream; the losing value is recorded in history (`::external:conflict:<field>`) |
| title, description                  | upstream wins in the task; Koda's text is kept as a history entry with "Push mine" and "Keep theirs" (`tasks.resolveConflict`), `task.sync_conflict` (inbox notice)                                                                                                     |

A resolved conflict updates `external_hashes[field]` to the agreed value. Conflicts never block other
fields or other tasks. The outbox transitions for each rule are §4.6; a `conflict` row nobody
resolves ends `dropped` after 30 days with an inbox notice.

#### 5.10.7 Disconnection, removal and unlinking

- **Account expired or errored** (L16 events): the link becomes `disconnected`, polls and pushes
  stop, tasks keep their last values and show "<Source> disconnected — not syncing" in the drawer,
  outbox rows stay `pending` (kept 30 days, then `dropped` with an inbox notice and
  `task.push_resolved` (`discarded`, `expired`), §4.6). Runs of those tasks are unaffected.
- **Account removed** (L16 §5.7 step 4): before the account row is deleted, and in the same
  transaction, L16 calls this module's port `taskSync.onAccountRemoving(accountId)`, which applies
  the effect of `taskSources.remove` to every link of the account (below): tasks unlinked, outbox rows
  `dropped`, `task_source.changed`, and one inbox notice per link naming how many changes were not
  sent. Only then does the foreign-key cascade remove the link rows, so no unsent change disappears
  without a `dropped` record. A later sign-in is a new account; the user links again. The account
  events are bus only (L18 §2.6), so a link also compares its state with the account at boot and at
  every `sync_jobs` wake-up. The event only makes that faster (R4110).
- **Reconnected:** the first sync re-reads every task of the link (not only changes after the
  cursor) and applies §5.10.4 and §5.10.6, then drains the outbox; nothing is pushed blindly.
- **`taskSources.remove`:** the link is deleted, its tasks keep `source`, `external_key` and
  `external_url` (so the history and the link to the issue remain) but lose `external_link_id` and
  sync; outbox rows are dropped. **`tasks.unlinkExternal`** does the same for one task and sets
  `source = 'koda'`.
- **A link made again** for the same team or project of the same workspace or site takes back the
  tasks that an earlier link, also of a removed account, left behind, and reads them whole (R4706).
  Tasks that the user unlinked are Koda's and stay so. A task that an MCP server named by its key
  alone names no site: it comes back when the user imports its issue again.
- **Another credential** of the same account can be of another person. The sync asks again who the
  account is when the credential changed, and what waits to be assigned to the account goes to who it
  is now (R4707).
- The account removal never deletes tasks (§5.9).

#### 5.10.8 The MCP transport

With `transport = 'mcp'`, import and refresh call the vendor MCP server's issue fetch and search
tools through L15 as `system`, read-only, with the tool names recorded by L16's m5-verify spike. The
tool result is parsed with the Zod schema of that recorded shape; a result that does not parse fails
the import with `tasks.external_unparseable` (nothing partial is stored). Refresh fetches each linked
task's issue every 15 min (≤ 100 per link per pass) and applies §5.10.4 steps 1–6. Auto-import on
this transport calls the recorded search tool each pass with the link's filter and a "created after
the last pass" condition (the recorded tool's date filter; when the server's tool has none, the
pass lists the newest 50 issues and imports those not yet known). The link editor shows the longer
latency and offers adding an API credential for webhook speed and two-way sync.
Atlassian's server needs the `cloudId` of the site in every call. The sync asks for it with
`getAccessibleAtlassianResources` and keeps it while the calls work; an account with several sites
answers `integrations.api_credential_required` (R4662).
Each refresh pass is reported on the link's `task-sync:<tsl_id>` row (§5.10.5). The answers name no
organization, so `external_ref` holds the key until the first read over the API replaces it (R4286).

### 5.11 Mentions and comments

`@Name` is resolved only in comments whose actor is a user principal (`local-desktop`,
`device:*`), by current name, case-insensitive, longest match first (work4#12). In `external`
comments, imported or upstream-synced descriptions and titles, and agent comments, `@Name` is plain
text and `task_events.mentions` is empty, so a Linear or Jira commenter, an issue body or an agent
cannot start a run of any agent by writing its name. A user comment on an assigned open task is
queued as input to the assignee's task conversation (L06 FIFO). Each other mentioned agent receives
the comment in its own task conversation for this task; those runs are ordinary conversation runs
(`trigger = 'user'`), not `task_runs`, so they do not count as the task's linked run and fire no
workflow trigger. Agent comments start no runs (loop guard).

### 5.12 Task chat block

`{ type: 'task', taskId }` is resolved by the client with `tasks.get` (cached per change feed). The
Core emits it when `task_create` succeeds and when an agent refers to a task by tool. A missing or
inaccessible id renders the block's unavailable state.

### 5.13 Provenance of task runs

This section is the single definition of task provenance and chain depth (work3#1); L09 §5.6.3
keeps only the policy that reads it (instruction source, taint, mode cap, the two limits) and uses
these column names.

A **provenance write** is the creation of a task, or a write to its title, description or assignee.
Each one sets the `origin_*` columns from its principal:

| Writer                                                                                                          | `origin_source`               | `origin_tainted`        | `origin_mode_cap`                         | `chain_depth`              |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------- | ----------------------------------------- | -------------------------- |
| user (`local-desktop`, `device:*`)                                                                              | unchanged (`owner` on create) | unchanged (0 on create) | unchanged (null on create)                | unchanged (0 on create)    |
| agent run R (`task_create`, `task_update`)                                                                      | `agent`                       | max(current, R's taint) | min(current when set, R's effective mode) | max(current, depth(R) + 1) |
| lead routing run assigning the task it routes                                                                   | unchanged                     | unchanged               | unchanged                                 | unchanged                  |
| `system` import (`tasks.importIssue`, `work.importIssue`, `tasks.importExternal`, auto-import of a link, §5.10) | `owner`                       | 1                       | `auto-edit`                               | 0                          |
| inbound sync of an imported or linked task (§5.10.4)                                                            | unchanged                     | 1                       | min(current, `auto-edit`)                 | unchanged                  |

**depth(R)** is R's own `chain_depth` (L06 `runs.chain_depth`), fixed when R starts: a task run
takes its task's `chain_depth`; an automation or routine run takes L18 §5.12's value (so a routine an
agent wrote counts in the same chain, R55); a worker or delegated run takes its caller's (L19 §5.4);
every other run — a person's message in a conversation, a channel request — has 0. A user edit
never clears agent provenance: text an agent wrote may still be in the description. **No write by
an agent or by sync ever clears taint, widens the cap or lowers the depth of a task** (work4#13,
work5#2): an upstream edit of an issue keeps the depth and cap an agent's earlier write put on the
task, and a clean `full-access` run that renames or reassigns an imported or tainted task leaves it
tainted, capped and as deep as before (its text may still be in the description). Other words of a
tainted run on a task (a comment, a label, a subtask, a waiting reason) set `origin_tainted = 1` and
change nothing else, because the next run reads them too (R4144). `origin_run_id`
and `origin_root_run_id` follow the latest agent write, for the fan-out count. An imported task is the user's
instruction about third-party text: `origin_source = owner` (the user chose to import or link it),
`origin_tainted = 1` (its text is delimited data), and `origin_mode_cap = 'auto-edit'` so a run the
user did not start on it cannot run in `full`.

A task run records, at start, through `startWorkRun` (L06 §5.3 rule 9, R4127):

- initiating principal = the user who started it (`task_runs.started_by`), or `routing_principal`
  for a run started by the lead's routing assignment; the run is attended or unattended per L09
  §5.14 from that principal;
- `chain_depth` = the task's;
- tainted from the start when `origin_tainted = 1`, and when it receives a reassignment handoff from
  a tainted run (§5.3), whoever starts it (L09 §4.3);
- started by a person (`local-desktop`, `device:*`): `instruction_source = owner` and the assignee's
  mode with L09 §5.1's device cap applied, the Start being the consent. On an imported task the mode
  is at most `auto-edit` as well, because a third party wrote the instruction (AC 54, R4227);
- started by the lead's routing assignment on a task with `origin_source = owner` (a user-created
  or imported task): `instruction_source = owner`, run as the user in `routing_principal` (attended
  or not per L09 §5.14 from that principal), mode = min(the assignee's mode, `origin_mode_cap` when
  set), tainted when `origin_tainted = 1`;
- started by the lead's routing assignment on a task with `origin_source = agent`:
  `instruction_source = agent`, mode = min(the assignee's mode, `origin_mode_cap`), `unattended`
  inherited from the origin root run (1 when that run no longer exists). L09 §5.6.1 accepts this
  run at every audience when the user requested the routing (`routing_principal` set) (work4#20).

Rules, external sync, imports and agents other than the routing lead never start a task run (§4.3),
so the routing assignment is the only system start. The question to the lead itself is a run of the
user who asked, limited by the task's `origin_mode_cap` and taint. Chain and fan-out limits are L09's (§5.6.3): it
refuses a system start when the task's `chain_depth` exceeds setting
`guardrails.tasks.maxChainDepth`, or when the origin root run (`origin_root_run_id`) already caused
`guardrails.tasks.maxSystemStartsPerRootRun` system-started task runs. The task then moves to
needs-you with `waiting_reason = 'chain_limit'`, a reserved value: the card and the task show the
sentence of the key `waiting.chainLimit` in its place.

## 6. Failure and recovery

| Failure                                             | Behaviour                                                                                           | User sees                                                                                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `expectedVersion` mismatch                          | `db.conflict`, not applied                                                                          | drawer refetches, toast "Task changed elsewhere"                                                                                |
| Assignee deleted mid-run                            | run cancelled by L10 cascade; task unassigned                                                       | `::assigned:` by system                                                                                                         |
| Run start fails (no provider, budget, cap)          | task stays assigned-idle; `agent-failed` does not fire; inbox `failed`                              | drawer run row `failed` with the error key                                                                                      |
| Lead routing fails, or no lead                      | unassigned; `task.routing_failed`; inbox `failed`                                                   | `::routing-failed` in the history                                                                                               |
| L20 event for unknown task key                      | ignored                                                                                             | nothing                                                                                                                         |
| Key match on a PR by someone else                   | suggestion row, no link, no trigger                                                                 | "Suggested link" in the drawer                                                                                                  |
| Forge unreachable                                   | `TaskDevelopment` keeps last values; L20 marks sync state                                           | stale checks until next poll                                                                                                    |
| Crash between run event and rule                    | the rule consumer resumes from its `events` cursor (L18 §5.11); dedup keys prevent double moves     | nothing                                                                                                                         |
| Task tool called from a host run, link down         | reads: retryable `host.home_unreachable`; writes deferred and replayed at the next link (§3.4)      | "Will apply when <host> reconnects" in the run                                                                                  |
| Vendor API unreachable or 5xx (two-way push)        | outbox row stays `pending`, retried ×2 backoff up to 1 h, 10 attempts (§4.6)                        | drawer chip "Not synced yet"                                                                                                    |
| Vendor rejects a push (403, 404, validation)        | row `conflict` with `last_error`; resolved by the user ("Push mine", "Keep theirs")                 | inbox notice, drawer chip                                                                                                       |
| Comment push answer lost (crash, timeout)           | row stays `sending`; the marker is looked up before any retry and an existing comment adopted       | nothing; one comment upstream                                                                                                   |
| Conflict nobody resolves                            | `dropped` after 30 days with an inbox notice (§4.6)                                                 | inbox notice                                                                                                                    |
| Held push nobody answers                            | `dropped` after 30 days (`expired`); Koda value and hold kept                                       | needs-you row until then                                                                                                        |
| Deferred task write from a host refused on replay   | needs-you item with the payload, "Apply" / "Discard" (§3.4, L18 §5.13.5)                            | needs-you item                                                                                                                  |
| Credential expired or errored                       | link `disconnected` (§5.10.7); outbox kept 30 days                                                  | Settings → Tasks sources and drawer banner                                                                                      |
| Account removed                                     | links removed as `taskSources.remove` before the cascade; unsent rows `dropped` (§5.10.7)           | inbox notice with the count of unsent changes                                                                                   |
| Outbox full (1,000 non-final rows on a link)        | new writes apply in Koda without a row; `task-sync:<tsl_id>` `failing` (`tasks.outbox_full`) (§2.2) | `pending` chip, status bar sync item                                                                                            |
| Jira workflow has no transition to the mapped state | conflict `tasks.no_transition`; Koda keeps its state                                                | the drawer says that the workflow there has no step to this status, with a link to the statuses of the link in Settings (R5661) |
| MCP tool result does not parse                      | `tasks.external_unparseable`; nothing stored                                                        | import dialog error                                                                                                             |
| Upstream state or user unknown to the map           | state: mapped by type and marked new; user: `external_assignee` only                                | "New state" in the link editor                                                                                                  |
| Projection drift                                    | `tasks.rebuildDevelopment`                                                                          |                                                                                                                                 |
| Counter row missing (corruption)                    | recreated from `MAX(key_n)` at boot                                                                 |                                                                                                                                 |

## 7. Security

- Task text from imported issues, PR bodies and agents is untrusted; it enters runs as delimited
  data. Runs inherit the provenance of §5.13: agent-written tasks never start on their own, carry the
  creator's taint, system starts of them carry `instruction_source = agent` and the creator's mode
  cap, and L09 limits their chain depth and fan-out (L09 §5.6.3), so one
  injected run cannot fan out into full-mode runs on other agents (work#1). Runs started by rules or
  automations do not exist: rules and system moves never start runs (§4.3). The lead's routing run
  can start only the task it routes, by assigning it (R55).
- A reassigned run inherits the previous run's taint with its handoff summary (R56, §5.3); no run
  starts for an archived agent (§4.3).
- Agents cannot edit the workflow, delete anything, or start work on arbitrary agents (§3.4).
- Branch and PR links by key match are limited to the user's own PRs and Koda branches; strangers
  get a suggestion, never a link, so a PR titled "koda-41" by an outside contributor cannot move a
  task (§5.5).
- Imported issue text, upstream comments and upstream assignee names are third-party data: tasks
  from Linear and Jira are `origin_tainted = 1` (§5.13), comments are never queued into a running
  agent's input, and they enter later runs delimited as data (L09).
- Two-way sync is local-only to turn on and states its risk (§5.10.5); text written by a tainted
  run, and any write an agent makes to another task, wait for the user, and the hold belongs to
  the value, so a later write that keeps the text cannot release it (R81): an injected issue cannot
  use an agent to rewrite other issues or post its text upstream. Closed values on the run's own
  task go through because they carry no text. Lifting the text hold is a local-only per-link
  choice with its risk stated.
- Mentions are resolved only in user comments (§5.11): upstream comments, imported text and agent
  comments start no runs. Imported tasks are capped at `auto-edit` for runs the user did not start,
  and inbound sync never lowers a task's chain depth or widens its cap (§5.13). Pushes act
  as the account's user and only on the linked team or project; a write to any other upstream
  resource is refused at the outbox (`linkId` scope check before every call; the row ends
  `conflict` with `last_error = 'tasks.issue_moved'` and no vendor call is made).
- The vendor credential stays in the vault and is used only by the Core (L16); webhook bodies are
  verified by L18 §5.5 before the intake reads them.
- `href` of links: only `https:`, `http:` and in-app routes; others are rejected (`tasks.bad_link`).
- Remote devices need approval for `createBranch`, `removeState`, `removeLabel` (L24), and for
  `resolvePush` and a `resolveConflict { keep: 'koda' }` that sends held text (§3.2).
- Branch names are validated with `git check-ref-format` rules before any git call (L20).

## 8. Performance

| Operation                      | Budget (10,000 tasks, 200k events) |
| ------------------------------ | ---------------------------------- |
| `tasks.list` first page (200)  | ≤ 40 ms p95 in the read worker     |
| `tasks.move` / `update` commit | ≤ 5 ms writer time                 |
| Rule application per trigger   | ≤ 3 ms                             |
| `tasks.counts`                 | ≤ 15 ms (indexed `GROUP BY`)       |

Techniques: prepared statements, list rows without events, labels and subtasks fetched with one
`IN` query per page, fractional ranks (rebalance a state when a rank exceeds 32 chars), and the
change feed instead of polling.

## 9. UI mapping

In a task draft, a chosen assignee exposes its saved model, runtime,
safeguards and account controls. Indicate a disabled or missing model
without discarding the draft. The draft holds the assignment. It
does not create a separate model or credential override.

| Screen / store                                                 | Fed by                                                              | Change required                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `use-board-tasks.ts`, `use-open-task.ts`, `task-commands.ts`   | `tasks.list/get/counts`, commands, change feed `tasks`, `task:<id>` | one paged `tasks.list` per shown state (100 cards); a closed state is read only when shown. A change not yet confirmed lies over the lists and goes away when the lists have it or the Core refuses it (R4360). Text and labels carry `expectedVersion`, a single choice does not (R4361). `applyTrigger` is removed: rules run in the Core                                                                                                                                                 |
| `use-team-workflow.ts`, `workflow-commands.ts`                 | `workflow.get`, workflow commands, topic `workflow`                 | `removeState` always passes `moveToId`; cross-store task rewrites removed                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `TaskDrawer`, `DevelopmentSection`                             | `tasks.get`, `TaskDevelopment`                                      | no simulate menu; Create branch calls `tasks.createBranch` and asks for a repo on `tasks.repo_required`; suggested links with Accept / Dismiss; a Start button for assigned-idle tasks, Stop while a run is live                                                                                                                                                                                                                                                                            |
| `DevRunRow`                                                    | `development.run`                                                   | handle `state: 'stopped'` (idle mood); every state but `finished` has no summary, so the client writes the line from `state`                                                                                                                                                                                                                                                                                                                                                                |
| `TaskActivity`, `lib/meta.ts parseEvent`                       | `tasks.events`                                                      | render the new codes of §5.7 and `actor: { kind: 'system' }`                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Comment box on a closed task                                   | `tasks.comment`                                                     | "Reopen and start" option                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `TasksToolbar` Source filter, `SourceGlyph`                    | `meta.sources`                                                      | all five sources: `koda`, `github`, `gitlab`, `linear`, `jira`                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `TaskDrawer` header                                            | `Task.external*`, outbox state                                      | upstream key as a link, sync chip (`synced`, `pending`, `held`, `conflict`, `disconnected`), "Unlink"; conflict entries with "Push mine" / "Keep theirs"; held pushes listed per field with the reason and the run's taint sources, "Send all", "Edit and send", "Discard"                                                                                                                                                                                                                  |
| `NewTaskDialog` "Import"                                       | `tasks.importExternal`, `tasks.searchExternal`                      | a source picker (GitHub, GitLab, Linear, Jira) and a search or key field                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Settings → Tasks → Sources (`features/settings/task-sources/`) | `taskSources.*`, topic `taskSources`                                | list of links with state and its reason, last sync, changes not sent and conflicts; Pause, Resume, Remove, and "Sync now" for a link with a pass of its own (§5.10.5); an editor for import mode, filter, default agent, assignee map and state maps (a state with no entry is "New"), saved together and only where changed; the switches that write to the tracker act at once, two-way and "Send agents' text without asking" after their statement, and only in the desktop app (R4369) |
| `NewTaskDialog`                                                | `tasks.create`                                                      | "Let &lt;lead&gt; decide" sends `'lead'`; hidden when no workspace lead exists (L10 §5.11)                                                                                                                                                                                                                                                                                                                                                                                                  |
| Home Tasks column, search, sidebar Tasks dot                   | `tasks.list`, `tasks.counts`                                        | the dot uses `tasks.counts.needsYou` (task count, §3.1)                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Domain change: `TaskDevelopment.run.state` gains `'stopped'`; `Task` gains optional `repoId`,
`version` and `linkSuggestions?`; `TaskEvent` gains optional `undoable: boolean`, and
`TaskEvent.actor` gains `{ kind: 'system' }` and `{ kind: 'external', name }`; `Task` gains optional
`external?: { key, url, linkId?, sync: 'synced'·'pending'·'held'·'conflict'·'disconnected' }`; new
type `TaskSourceLink`.

## 10. Acceptance criteria

1. Creating 3 tasks concurrently yields keys `KODA-n`, `n+1`, `n+2` with no gaps or duplicates;
   a key is not reused after a restart.
2. `tasks.update` with `stateId` sets `status` to the state's category in the same row write.
3. `tasks.update` with a stale `expectedVersion` returns `db.conflict` and changes nothing.
4. `tasks.move(beforeId)` places the task immediately before `beforeId` in board order; 1,000
   random moves never produce two equal ranks.
5. For each of the 13 triggers, a fake source event moves a linked task to the rule's state and
   writes one event with `via` and `dedup_key` set; replaying the same source event, and emitting a
   second event with a different `seq` but the same payload key, moves nothing.
6. A rule with `stateId: null`, or one targeting the current state, writes no event.
7. A task in a `cancelled` state is not moved by any trigger except `pr-merged`.
8. A rule-made move never fires a second rule (chain test with all rules enabled).
9. `tasks.undoTransition` restores `from_state_id` within 10 minutes and fails with
   `tasks.undo_stale` after a later move.
10. Assigning an agent to a `planned` task as `local-desktop` creates one task conversation and one
    queued run; a second assignment of the same agent reuses the conversation.
11. Assigning to a `backlog` task starts no run; a user move to `planned` starts it.
12. With `taskLimit` 2, three tasks assigned to one agent give two running and one
    `held:agent-busy` run; the third starts when one finishes. With the global limit full, the
    held reason is `task-limit`.
13. Reassigning from A to B cancels A's run and starts B's with a handoff summary in its input.
14. `agent-question` stores `pre_wait_state_id`; answering the approval returns the task to it.
15. A run that ends `cancelled` shows `development.run.state = 'stopped'` and fires no rule.
16. A PR titled `Fix KODA-41 tap` authored by the user's connected forge account links to task 41;
    checks failing on its head SHA set `pr_checks = 'failing'` and fire `checks-failed` once per
    SHA.
17. `workflow.removeState` moves its tasks to `moveToId`, nulls rules pointing to it, and is
    refused for the last state of a kind and for `needs-you`.
18. Renaming a label renames it on every task in one transaction; duplicates merge.
19. `tasks.list` returns the same set as `filterTasks` for 200 generated filter combinations.
20. An imported GitHub issue closed upstream moves its task to the first `done` state with
    `::external:closed`; reopened upstream it moves to `planned` and starts no run.
21. A user comment on an assigned open task appears as a queued input in the task conversation; an
    agent comment mentioning another agent starts no run. An upstream comment containing `@Nova`
    starts no run and stores `mentions = []`; so does an imported description containing it.
22. An agent `task_update` setting assignee on a task not assigned to it fails with
    `guardrail.denied` unless it comes from the lead's routing run for that task.
23. After killing the Core between a `run.completed` event and its rule, a restart applies the rule
    exactly once.
24. Fan-out (work#1): a run calling `task_create` 20 times with `assignee_agent_id` set starts zero
    runs; each task has `origin_source = 'agent'`, the run's taint and mode cap, and
    `chain_depth = 1`; a user Start on one of them gives a run that is tainted with
    `instruction_source = 'owner'`; a routing start of a task whose `chain_depth` exceeds
    `guardrails.tasks.maxChainDepth` starts no run and moves the task to needs-you with
    `waiting_reason = 'chain_limit'`.
25. A lead routing run (R55) that calls `task_create` three times with assignees starts zero runs;
    its `task_update(assignee)` on a task other than the one it routes returns `guardrail.denied`;
    assigning the routed task starts exactly one run.
26. A PR by another forge user whose title contains `koda-41` creates a pending suggestion, no
    link, and fires no trigger; accepting it links the PR.
27. Two PRs linked to one task: closing one while the other is open fires no `pr-closed`; closing
    the second fires it.
28. A rule move, an upstream reopen and an undo into `planned` start no run; a user move does.
29. A user comment on a `done` task stores the comment and starts no run; with `reopenAndStart` the
    task moves to `planned` and a run starts with the comment as input.
30. An upstream label update replaces only `origin = 'upstream'` labels; a label added in Koda
    stays.
31. `'lead'` routing that ends without an assignment leaves the task unassigned and emits one
    `task.routing_failed`.
32. Archived assignee (work3#8): `tasks.start` returns `agent.archived`; a user move into `planned`
    and a user comment are applied and start no run; assigning an archived agent returns
    `agent.archived`; the routing roster omits archived agents.
33. Reassignment taint (R56): A's run is tainted, the task has `origin_tainted = 0`; reassigning to
    B starts B's run tainted with the handoff summary inside untrusted-data delimiters.
34. Depth: a run of an agent-written routine with `chain_depth = 1` calls `task_create`; the task
    has `chain_depth = 2`; a run of that task (depth 2) calling `task_create` is refused
    `tasks.chain_limit` at the default limit of 2.
35. Linear import: `tasks.importExternal` with `ENG-12` against a fake Linear API creates a task with
    `source = 'linear'`, `external_key = 'ENG-12'`, mapped state, priority and labels
    (`origin = 'upstream'`), `origin_source = 'owner'`, `origin_tainted = 1`,
    `origin_mode_cap = 'auto-edit'`, `chain_depth = 0`, and its 20 latest comments as `external` events;
    importing it again returns `tasks.already_imported` with the same `taskId`.
36. Jira import maps status categories and ADF to Markdown; an issue in a "Won't Do" resolution
    lands in the first `cancelled` state.
37. Auto import: a link with `import_mode = 'auto'` imports an issue created upstream after the link
    once, whether it arrives by poll, by webhook or by both; an issue created before the link is not
    imported.
38. Default assignee: an auto-imported issue gets the link's default agent as a `system` assignment
    and no run starts.
39. One-way: an upstream title change replaces the Koda title even after a Koda edit; nothing is
    pushed.
40. Two-way: with `two_way = 1`, a user move to `in-review` pushes the mapped upstream state once;
    the issue is re-read after the push; the next poll does not re-apply it and writes no event.
41. Conflict: Koda and upstream change the title between syncs; upstream wins in the task, a
    `::external:conflict:title` entry holds Koda's text, `task.sync_conflict` fires, and "Push mine"
    pushes it.
42. Later-wins: Koda changes priority at t1 and upstream at t2 > t1 (fake Linear issue history);
    the outbox row ends `dropped`, upstream's value is kept and Koda's recorded as
    `::external:conflict:priority`; with t1 > t2 the row is re-based and Koda's value pushed with no
    user action; with no upstream field time, upstream wins.
43. Tainted push (R81): a tainted run's `task_update` of the description on its own two-way task
    applies in Koda, creates an `awaiting-user` row and a `task_field_holds` row, and one
    `push:<tsk_id>` needs-you item; nothing is pushed until "Send". A later user edit of that
    description from a device is also `awaiting-user` (the old row ends `replaced`) and the task
    still has one needs-you item. The same run's state and priority changes on its own task are
    pushed without asking; its state change on another linked task is held (`other_issue`). With
    `push_agent_text` on, the description is pushed without asking. An upstream title change that
    replaces held Koda text deletes the hold.
44. Agent comments: with `push_agent_comments` off an agent comment is not pushed and shows "Not
    sent"; with it on it is pushed as `[<agent name>] …` and not imported back.
45. Disconnection: expiring the account sets the link `disconnected`, keeps tasks and pending rows;
    reconnecting re-reads every task, applies upstream changes first and then drains the outbox
    with the conflict check.
46. Deleted upstream: a deleted issue moves its open task to `cancelled` with
    `::external:deleted`; a `done` task stays.
47. MCP transport: with no API credential, import uses the recorded MCP tool shape; a result that
    fails the schema stores nothing and returns `tasks.external_unparseable`; two-way is offered
    with "Add an API key" and refused `tasks.transport_read_only` until one exists.
48. Host deferral: a host run's `task_comment` while the link is down returns
    `{ status: 'deferred' }`; at reconnect the comment is written once even if the replay is sent
    twice (same `callId`). A deferred `task_update` of a description recorded by a tainted host run
    is replayed with that taint: the task gets tainted agent provenance and the push is held.
49. Upstream before push (work4#8): upstream changes priority at T1; Koda pushes state at T2 before
    the next poll; after one poll both fields are right on both sides (the pre-push whole-issue read
    or the post-push re-read applies the priority).
50. Comment idempotency (work4#11): a fake Linear and a fake Jira accept a comment and drop the
    response; after restart the outbox finds the marker, adopts the comment, posts nothing again,
    and the webhook for that comment imports nothing.
51. Conflict lifecycle (work4#9): a title row in `conflict` followed by a newer Koda title write
    leaves one row, in `conflict`; a `conflict` row unresolved for 30 days ends `dropped` with an
    inbox notice; a labels conflict re-bases to the merged set and is pushed.
52. Provenance of imports (work4#13): a routing start of an imported task runs as the
    `routing_principal` user, `instruction_source = 'owner'`, tainted, in at most `auto-edit`; an
    agent-written task with `chain_depth = 2` and `origin_mode_cap = 'ask'` keeps both after an
    upstream edit of its issue.
53. Needs-you rebuild: after L25's `needs-you.rebuild`, a task with two held pushes still has one
    `push:<tsk_id>` row (`HeldPushSource`).
54. Monotonic provenance (work5#2): a clean `full-access` run edits the title of an imported
    task (`origin_tainted = 1`, cap `auto-edit`); the task keeps `origin_tainted = 1` and
    `origin_mode_cap = 'auto-edit'`, and the next task run (user Start or routing) still starts
    tainted and capped at `auto-edit`. A clean run at depth 0 reassigning a task with
    `chain_depth = 2` leaves `chain_depth = 2`.
55. Held row and upstream change (work5#7): a held description (`awaiting-user`) whose upstream
    text changes ends `conflict` with the hold kept, the upstream text in Koda and the held text in
    history; a held state whose upstream changes later than Koda's write is `dropped` with the
    upstream value applied and the hold deleted; one whose Koda write is later stays
    `awaiting-user`, re-based. On the `conflict` row whose hold was kept, "Push mine"
    (`tasks.resolveConflict { keep: 'koda' }`) from a `device:` principal needs a desktop approval
    (`remote-with-approval`) and sends nothing before it; from `local-desktop` it sends; on a
    `conflict` row with no hold it is `remote-allowed` (tasks-usage #3).
56. Lost answer, write applied (work5#8): the fake vendor applies a title push and drops the
    answer; the retry's pre-push read finds the upstream hash equal to the row's `value_hash`; the
    row ends `sent` with no `conflict`, no `task.sync_conflict` and no `::external:conflict` entry.
    The same holds for a Jira description whose Markdown does not survive the ADF round trip
    unchanged (a table with a merged cell): the canonical-form hashes are equal, the row ends
    `sent`, and after the accepted push the next poll neither rewrites Koda's Markdown nor reports a
    change (tasks-usage #7).
57. Refused comment (work5#9): a comment push answered 403 ends `awaiting-user` with `last_error`
    and one `task.push_pending` (`send_failed`), never `conflict`; "Retry" through
    `tasks.resolvePush` sends it, "Discard" drops it.
58. Host caller (work5#13): a host worker of agent B under root run of agent A calls
    `task_update(assignee)` on a task assigned to B; the desktop accepts it as B's hand-off, and the
    same call on a task assigned to A is refused `guardrail.denied`; a `task_comment` replay is
    authored by B.
59. Held push leaves cleanly (tasks-usage #1): a held description whose upstream text changes ends
    `conflict`, emits `task.push_resolved` (`replaced`), and leaves no `push:<tsk_id>` needs-you row
    and an inbox item that can be marked read; the same holds after `resolvePush { push }`
    (`pushed`), after a held state is `dropped` by a later upstream change (`replaced`), and after
    `two_way` is turned off (`discarded`).
60. Outbox rows not in the old table (tasks-usage #5): a Koda title write while the previous title
    row is `sending` creates a second row that waits and is pushed after the first ends; a
    `sending` row answered 503 returns to `pending` with backoff; a `conflict` title row whose
    upstream text changes again stays `conflict` with the newest upstream text in Koda; "Keep
    theirs" on a `conflict` row with a hold deletes the hold, and the next Koda write of that field
    is `pending`, not held; a `pending` row of a link `disconnected` for 30 days ends `dropped` with
    `task.push_resolved` (`discarded`, `expired`) and one inbox notice.
61. Account removal (tasks-usage #6): removing an account with one linked team, three linked tasks
    and two `pending` rows unlinks the tasks (history and `external_url` kept), records both rows
    `dropped`, emits `task_source.changed` and one inbox notice naming 2 unsent changes; no task is
    deleted.
62. Outbox limits and edits (tasks-usage #8): with 1,000 non-final rows on a link, a further Koda
    write applies in Koda, creates no row, shows the `pending` chip and sets `task-sync:<tsl_id>`
    `failing` with `tasks.outbox_full`; after rows drain the next sync pushes the field whose hash
    differs. "Edit and send" with an edited title sets the Koda title to the edited text in the same
    transaction, and the next poll changes nothing. A discarded held comment has `push_state =
'discarded'`.
63. Assignment rows (tasks-usage #9): assigning agent C while the lead's routing run is active
    cancels the routing run and starts C's run; a user comment on a task the running agent A
    handed to B is stored, and B's run starts with it only when A's run ends (never two active
    linked runs); `tasks.stop` on a run waiting on an approval returns the task from needs-you to
    `pre_wait_state_id`.
64. Link pauses (tasks-usage #17): a fake vendor answering 404 for the team pauses the link
    `scope_missing`; 20 schema failures in an hour pause it `schema`; neither polls nor pushes until
    `taskSources.update { paused: false }`.
65. Unlinking (tasks-usage #17): `tasks.unlinkExternal` sets `source = 'koda'`, keeps the task's
    history and `external_url`, and drops its outbox rows; `taskSources.remove` does the same for
    every task of the link and keeps `source` and `external_key`.
66. Held push expiry (tasks-usage #17): an `awaiting-user` row unanswered for 30 days ends
    `dropped` with `task.push_resolved` (`discarded`, `expired`) and the Koda value and hold kept.
67. Scope check (tasks-usage #17): an outbox row whose target issue is not in its link's team or
    project (a crafted row in the test) is refused before any vendor call and ends `conflict` with
    `last_error`.
68. `push_agent_text` scope (tasks-usage #17): with it on, a tainted run's state change on another
    linked task is still held `other_issue`, and an agent comment with `push_agent_comments` off is
    still held `agent_comment`.
69. Sync job states (tasks-usage #17): a two-way link's `task-sync:<tsl_id>` row is `running` while
    the outbox drains, `idle` with `last_success_at` after, `failing` with `last_error` while pushes
    fail, emits `sync_job.changed` on each change, and is removed when the link is.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Satisfied and removed: L16 (API credential, permission guides, `integrations.scope_missing`, L16
§5.13), L25 (needs-you push rows and the inbox notices, L25 §5.2, §5.13), L09 (§5.6.3 keeps only the policy
and links §5.13 here), L06 (`runs.chain_depth` note, L06 §2.3), L22 (`task-sync:<tsl_id>` rows,
§5.10.5 and §5.10.8 here).

L25 applies the round-6 requests: one held-push row per task (`push:<tsk_id>`, reason `push`,
coalesced inbox decision `task-push:<tsk_id>`), `HeldPushSource` read at rebuild, and
`task_handoff` widened to `system` assignments (L25 §2.4, §5.2, §5.13). L24b records the caller
provenance of deferred task writes (L24b §2.7).

Round 6 requests answered by their owners: L09 §5.6.1 accepts the routing start of an
agent-created task at every audience when the user requested routing, and §5.6.3 rule 2 links §5.13
for imports; L16 §5.13's m5-verify record holds the Linear client comment id and the Jira comment
property (§5.10.5).

Round 8 (adversarial review 06, tasks-usage #1, #3, #5–#9, #17): §2.2 (`discarded`, outbox limit),
§3.2 (`resolveConflict` keep `koda` with a hold is approval-gated), §3.5 (`HeldPushSource.forTask`,
`taskSync.onAccountRemoving`, which L16 §5.7 step 4 calls), §4.3, §4.5, §4.6 (every exit from
`awaiting-user` emits `task.push_resolved`), §5.4, §5.10.3, §5.10.5, §5.10.7, §6, §7, AC 55–56 and
59–69. L25 §5.13 re-reads `HeldPushSource.forTask` on each `task.push_resolved` (round 8 there).
Requested of L01's widening test list: `tasks.resolveConflict { keep: 'koda' }` on a field with a
hold is remote-with-approval.

### Contracts (coordinator, at the owning milestone)

- `src/contracts/views/work.ts` (R18; new DTOs go to `entities/`, R4118):
  `TaskDevelopment.run.state` adds `'stopped'`; `Task.repoId?`, `Task.version`,
  `Task.linkSuggestions?`; `TaskEvent.undoable?`, `TaskEvent.actor` adds `{ kind: 'system' }` and `{
kind: 'external', name }`; `Task.source` is `koda·github·gitlab·linear·jira`; `Task.external?`
  (§9); new `TaskSourceLink`; RPC procedures of §3.1–§3.2 (`taskSources.*`, `tasks.importExternal`,
  `tasks.searchExternal`, `tasks.resolvePush`, `tasks.resolveConflict`, `tasks.unlinkExternal`);
  error codes `tasks.external_not_found`, `tasks.external_unparseable`, `tasks.not_external`,
  `tasks.push_not_found`, `tasks.no_conflict`, `tasks.source_exists`, `tasks.source_limit`,
  `tasks.invalid_filter`, `tasks.transport_read_only`, `tasks.outbox_full` (round 8); message keys
  `tasks.two_way_risk`, `tasks.push_agent_text_risk`; `tasks.resolvePush` input `{ id, outboxIds?,
action, edited? }`; `taskSources.setTwoWay` gains `pushAgentText`; `TaskSourceLink.pushAgentText`;
  `task.push_pending` payload gains `field` and `reason`, `task.push_resolved.outcome` gains
  `replaced` (L18 §2.6).
