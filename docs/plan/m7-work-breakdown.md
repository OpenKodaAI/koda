# M7 — Work

Planning baseline `ce3e3428`. See the [handoff](handoff.md) for the inherited M3–M6 work and the
[team brief](m7-team-brief.md) for the owner tables.
[L17](../spec/logic/L17-tasks-workflow.md), [L18](../spec/logic/L18-automations-routines-events.md),
[L19](../spec/logic/L19-channels-multi-agent.md) and
[L25](../spec/logic/L25-search-inbox-notifications.md) own the detailed behavior. The
[spec findings](m7-spec-findings.md) are decided as R4100–R4134 in the
[reconciliation log](../spec/logic/RECONCILIATION.md), and the chapters agree with them. All exit
checks are open.

## 1. Baseline and risk

| Measure      | M6 evidence                                                                                                                                                             | M7 target                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Contract     | [0.7.0](m6-contract-evidence.md) has 446 production paths plus three test hooks, 449 declared.                                                                          | Freeze 0.8.0 additively at 540 production paths, 543 declared.                                |
| Renderer     | 27/32 stores of L30 §5.9 with rows 11, 16, 25 and 27 open, and 18 `useResource` call sites in the [ratchet](../../src/renderer/src/services/use-resource.ratchet.json). | Migrate the four rows for 31/32. Remove 11 call sites and leave seven. Row 19 belongs to M8.  |
| Coverage     | [813/1,360](m6-acceptance-evidence.md#primary-assignments-after-m6) identifiers named, two checklist only, 545 assigned, no deferrals.                                  | Cover the 207 in §3.3. With a fixed denominator this reaches 1,020 and leaves 338 assigned.   |
| Verification | Ten lines of the [verification log](../testing/verify-log.md) hand a check to M7. No vendor signature was ever collected.                                               | Resolve each line against reproducible evidence and record what still needs an owner account. |

The assignment table, the coverage report and the list in this plan agree on 207 identifiers:
L01 one, L06 two, L09 seven, L10 three, L16 two, L17 69, L18 81, L19 31 and L25 eleven. The
208 in the M5 evidence and in the [handoff](handoff.md) included L25 AC 38, whose first title
shipped in M6. It is a retest here (§5.3).

**High risk.** M7 lets work start without a person. A timer, a webhook, a chat message, an
upstream comment or another agent can now cause a run, and a run can write to a tracker that
starts the next one. A lost response can duplicate a message or a push. Text from outside becomes
a prompt. Bind every start to one principal, instruction source, taint, mode cap and chain depth
fixed in the transaction that creates it. Keep execution in the engine, policy in L09, accounts in
L16 and secrets in L03. No M7 module opens its own socket to a vendor, spawns a process or decides
a permission. An unknown principal, signature, scope or cost is refused or shown as unknown.

## 2. Coordinator freeze before wave 1

### 2.1 What already exists

Verified at the baseline by opening the files.

| Area                | Present                                                                                                                                                                                                                                                                                                                                | Missing                                                                                                                                                                                                                                                                                                                     |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks and workflow  | View types in [views/work.ts](../../src/contracts/views/work.ts), prefixes `tsk`, `sub`, `tev`, `wfs`, `lbl`, topics `tasks`, `task:<id>`, `workflow`, `taskSources`. `runs.task_id` and `worktrees.task_id` as plain text.                                                                                                            | Module, tables, procedures, events, errors, tools and mock handlers. No `src/core/work`.                                                                                                                                                                                                                                    |
| Automations         | Eight `automations.*` settings in [engine.ts](../../src/contracts/settings/engine.ts), `RoutineCreateSchema` in [routine-input.ts](../../src/core/tools/meta/routine-input.ts), trigger values `automation` and `routine` on `runs`, ledger columns `automation_id` and `automation_run_id` in [usage](../../src/core/usage/store.ts). | Scheduler, listener, tables, procedures, events, errors and handlers.                                                                                                                                                                                                                                                       |
| Imported routines   | [import-routines.ts](../../src/core/agents/import-routines.ts) keeps paused manifests in `agent_imports`.                                                                                                                                                                                                                              | Adoption into real rows (R277).                                                                                                                                                                                                                                                                                             |
| External intake     | [external.ts](../../src/core/engine/sessions/external.ts) with `external_thread_key`, `bridge_chat_buffer` and `engine_external_deliveries`. [m5-external.ts](../../src/core/api/compose/m5-external.ts) composes it only in tests.                                                                                                    | A production registry and callers. Automation input accepts `aut_` ids only, always keys by automation and always uses a `webhook:` principal.                                                                                                                                                                              |
| Channels            | `conversation_members`, backfilled for old leads. `conversations.list` filters channels. Four `channels.*` settings. Prompt text in [koda-prompt.ts](../../src/core/context/prompts/koda-prompt.ts).                                                                                                                                   | Creation: [service.ts](../../src/core/engine/conversations/service.ts) answers `conversation.kind_unsupported` and [create.ts](../../src/core/engine/conversations/create.ts) refuses more than one agent. No code writes member rows. [send.ts](../../src/core/engine/queue/send.ts) only runs members it finds by handle. |
| Run start           | [enqueue.ts](../../src/core/engine/queue/enqueue.ts) with idempotent boot recovery and holds.                                                                                                                                                                                                                                          | Task, automation run, chain depth, depth, agent source, mode cap, start taint and slot lender. [guardrails.ts](../../src/core/api/compose/guardrails.ts) passes `delegationCap: null` and `originModeCap: null`.                                                                                                            |
| Forge events        | [events.ts](../../src/core/forge/events.ts) polls, ingests and registers hooks. `issues.assign` in [ports.ts](../../src/core/forge/ports.ts) has no producer, so `code.assignIssue` answers `forge.action_unsupported`.                                                                                                                | `updateHook`, `removeHook`, `issue_links` and the task side.                                                                                                                                                                                                                                                                |
| Inbox and needs-you | Tables, kinds, variants, reasons, `run:` and `apr:` rows, [consumers.ts](../../src/core/inbox/producers/consumers.ts).                                                                                                                                                                                                                 | `push:` and `home:` rows, item actions, remaining event mappings, presence and OS delivery.                                                                                                                                                                                                                                 |
| Search              | Agents, conversations, messages, artifacts, repositories and pulls.                                                                                                                                                                                                                                                                    | Task and automation kinds, `search.inConversation`, `search.home`.                                                                                                                                                                                                                                                          |
| Main process        | [bridge-handlers.ts](../../src/main/bridge-handlers.ts) removes login items and reports zero wakes removed.                                                                                                                                                                                                                            | Eight messages listed in `DEFERRED_BRIDGE_MESSAGES` of [host-bridge.ts](../../src/contracts/host-bridge.ts).                                                                                                                                                                                                                |
| Usage               | Ledger rows carry task, automation and root run.                                                                                                                                                                                                                                                                                       | Readers for the cost of a run tree and of an agent. `usage.costOf` and `usage.agentStats` are M8 procedures.                                                                                                                                                                                                                |
| Guardrail deferrals | [acceptance.test.ts](../../src/core/guardrails/acceptance.test.ts) defers L09 AC 49, 52, 56, 57, 60, 61, 62, 66, 76 and 77 to M7.                                                                                                                                                                                                      | Real producers. Each entry must become a test.                                                                                                                                                                                                                                                                              |
| Chat bridges        | Catalogue entries `telegram`, `discord`, `whatsapp` and `webhook` with delivery `m7`. Reply shapes in [m5-reply.ts](../../src/core/api/compose/m5-reply.ts).                                                                                                                                                                           | Transports and pairing. Composition still passes delivery `m6`.                                                                                                                                                                                                                                                             |
| Renderer            | Stores for tasks, workflow, automations and inbox. `/tasks`, `/tasks/:taskId`, `/tasks/workflow`, `/automations`, `/automations/:automationId` and `/inbox` routes.                                                                                                                                                                    | Core data, a sources screen, bridge drawers and a channel member editor.                                                                                                                                                                                                                                                    |

### 2.2 Contract inventory

Version 0.8.0 adds 95 procedures: 46 from L17 §3, 35 from L18 §3, ten from L19 §3 and four from
L25 §3. There is no new stream. Clients follow the change feed. R, A and L are the access classes
of L01 §3.2. The device scope follows the slash. An A command from a device waits as a
`remote_call` approval. An L command is refused with `rpc.forbidden`.

**L17 §3.1–3.3, 45 procedures.** Every command except the ones marked returns the updated `Task`.

| Path                                                                                    | Kind    | Access                                                  | Input                                                                                                                | Output                                                | Named errors                                                                                                     |
| --------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `tasks.list`                                                                            | query   | R/read                                                  | `filters?`, `query?`, `showClosed?`, `sort?` rank or updated, `cursor?`, `limit?` 1–500                              | page of `Task` without events                         | `rpc.invalid_input`                                                                                              |
| `tasks.get`                                                                             | query   | R/read                                                  | `id`                                                                                                                 | `Task`, 50 newest events, pending suggestions         | `tasks.not_found`                                                                                                |
| `tasks.events`                                                                          | query   | R/read                                                  | `taskId`, `cursor?`, `limit?` 1–200                                                                                  | page of `TaskEvent`                                   | `tasks.not_found`                                                                                                |
| `tasks.counts`                                                                          | query   | R/read                                                  | —                                                                                                                    | `byState`, `byLabel`, `needsYou`, `open`              | —                                                                                                                |
| `tasks.byKey`                                                                           | query   | R/read                                                  | `keys` ≤50                                                                                                           | record of id, title, status, state                    | —                                                                                                                |
| `tasks.searchExternal`                                                                  | query   | R/read                                                  | `source`, `accountId`, `query` ≤200, `scopeId?`                                                                      | ≤25 external items                                    | `integrations.not_connected`                                                                                     |
| `workflow.get`                                                                          | query   | R/read                                                  | —                                                                                                                    | `TaskWorkflow`                                        | —                                                                                                                |
| `taskSources.list`                                                                      | query   | R/read                                                  | —                                                                                                                    | links with pending, conflicts, state                  | —                                                                                                                |
| `taskSources.scopes`                                                                    | query   | R/read                                                  | —                                                                                                                    | `source`, `accountId` (added after the freeze, R4661) |
| `taskSources.preview`                                                                   | query   | R/read                                                  | `source`, `accountId`, `scopeId`                                                                                     | states, users, default map, transport, `needs?`       | `integrations.not_connected`                                                                                     |
| `tasks.create`                                                                          | command | R/chat                                                  | title, description, state or status, priority, labels, assignee id or `lead`, due, repo, `start?`, `idempotencyKey?` | `Task`                                                | `tasks.invalid_state`, `tasks.agent_not_found`, `tasks.limit_reached`, `agent.no_lead`                           |
| `tasks.update`                                                                          | command | R/manage                                                | `id`, `expectedVersion?`, `patch`                                                                                    | `Task`                                                | `db.conflict`, `tasks.invalid_state`, `tasks.agent_not_found`, `agent.no_lead`                                   |
| `tasks.move`                                                                            | command | R/manage                                                | `id`, `stateId`, `beforeId` or null                                                                                  | `Task`                                                | `tasks.invalid_state`                                                                                            |
| `tasks.comment`                                                                         | command | R/chat                                                  | `id`, `text`, `reopenAndStart?`, `idempotencyKey?`                                                                   | `TaskEvent`                                           | `tasks.comment_too_long`, `tasks.no_assignee`                                                                    |
| `tasks.addSubtask`, `renameSubtask`, `toggleSubtask`, `removeSubtask`, `reorderSubtask` | command | R/manage                                                | `id`, `subtaskId?`, `title?`, `beforeId?`                                                                            | `Task`                                                | `tasks.subtask_limit`                                                                                            |
| `tasks.addLink`, `removeLink`                                                           | command | R/manage                                                | `id`, `kind`, `label`, `href` or `linkId`                                                                            | `Task`                                                | `tasks.link_limit`, `tasks.bad_link`                                                                             |
| `tasks.acceptLinkSuggestion`, `dismissLinkSuggestion`                                   | command | R/manage                                                | `id`, `suggestionId`                                                                                                 | `Task`                                                | `tasks.suggestion_not_found`                                                                                     |
| `tasks.start`                                                                           | command | R/chat                                                  | `id`                                                                                                                 | `runId`                                               | `tasks.no_assignee`, `tasks.already_running`, `agent.archived`                                                   |
| `tasks.stop`                                                                            | command | R/chat                                                  | `id`                                                                                                                 | `ok`                                                  | `tasks.not_running`                                                                                              |
| `tasks.undoTransition`                                                                  | command | R/manage                                                | `eventId`                                                                                                            | `Task`                                                | `tasks.undo_expired`, `tasks.undo_stale`                                                                         |
| `tasks.createBranch`                                                                    | command | A/manage                                                | `id`, `repoId?`, `base?`                                                                                             | `branch`                                              | `tasks.repo_required`, L20 Git errors                                                                            |
| `tasks.importIssue`                                                                     | command | R/manage                                                | `repoId`, `number`, `assigneeAgentId?`                                                                               | `Task`                                                | `tasks.already_imported`, `tasks.agent_not_found`, L20 forge errors                                              |
| `tasks.importExternal`                                                                  | command | R/manage                                                | `source`, `accountId`, `ref`, `assigneeAgentId?`, `linkId?`                                                          | `Task`                                                | `tasks.already_imported`, `tasks.external_not_found`, `tasks.external_unparseable`, `integrations.not_connected` |
| `tasks.unlinkExternal`                                                                  | command | R/manage                                                | `id`                                                                                                                 | `Task`                                                | `tasks.not_external`                                                                                             |
| `tasks.resolvePush`                                                                     | command | A/approve                                               | `id`, `outboxIds?`, `action` push or discard, `edited?`                                                              | `Task`                                                | `tasks.push_not_found`                                                                                           |
| `tasks.resolveConflict`                                                                 | command | R/manage, A when `keep` is `koda` and a hold row exists | `id`, `field`, `keep`                                                                                                | `Task`                                                | `tasks.no_conflict`                                                                                              |
| `tasks.rebuildDevelopment`                                                              | command | L                                                       | —                                                                                                                    | `ok`                                                  | —                                                                                                                |
| `taskSources.create`                                                                    | command | R/manage                                                | scope, `importMode`, `filter?`, maps, default assignee                                                               | link                                                  | `tasks.source_exists`, `tasks.source_limit`, `tasks.invalid_filter`, `integrations.api_credential_required`      |
| `taskSources.update`                                                                    | command | R/manage                                                | `id`, `patch`                                                                                                        | link                                                  | as create                                                                                                        |
| `taskSources.setTwoWay`                                                                 | command | L                                                       | `id`, `enabled`, `pushAgentComments?`, `pushAgentText?`, `acknowledge`                                               | link                                                  | `integrations.scope_missing`, `tasks.transport_read_only`                                                        |
| `taskSources.remove`                                                                    | command | A/manage                                                | `id`                                                                                                                 | `ok`                                                  | —                                                                                                                |
| `taskSources.syncNow`                                                                   | command | R/manage                                                | `id`                                                                                                                 | `ok`                                                  | —                                                                                                                |
| `workflow.addState`, `updateState`                                                      | command | R/manage                                                | category, name, description, hue                                                                                     | `TaskWorkflow`                                        | `workflow.state_limit`, `workflow.duplicate_name`, `workflow.state_reserved`                                     |
| `workflow.reorderState`                                                                 | command | R/manage                                                | `id`, `beforeId`                                                                                                     | `TaskWorkflow`                                        | `workflow.cross_category`                                                                                        |
| `workflow.removeState`                                                                  | command | A/manage                                                | `id`, `moveToId`                                                                                                     | `TaskWorkflow`                                        | `workflow.last_state_of_kind`, `workflow.state_reserved`, `workflow.cross_category`                              |
| `workflow.addLabel`, `updateLabel`                                                      | command | R/manage                                                | `id?`, name, hue, description, group                                                                                 | `TaskWorkflow`                                        | `workflow.label_duplicate`, `workflow.label_limit`                                                               |
| `workflow.removeLabel`                                                                  | command | A/manage                                                | `id`                                                                                                                 | `TaskWorkflow`                                        | —                                                                                                                |
| `workflow.setRule`                                                                      | command | R/manage                                                | `trigger`, `stateId` or null                                                                                         | `TaskWorkflow`                                        | `workflow.unknown_trigger`, `tasks.invalid_state`                                                                |

Commits invalidate `tasks` and `task:<id>`, `workflow` or `taskSources`. `tasks.stop` is a stop:
idempotent and allowed while draining and at critical disk, like `runs.stop`.

**L18 §3.1–3.2, 35 procedures.** Commits invalidate `automations` and `automation:<id>`. Pairing and
subscription changes invalidate `integration:<acc>`.

| Path                                                     | Kind    | Access                                                             | Input                                                | Output                                            | Named errors                                                                                                                                       |
| -------------------------------------------------------- | ------- | ------------------------------------------------------------------ | ---------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `automations.list`                                       | query   | R/read                                                             | `tab?`, `cursor?`, `limit?` ≤200                     | page of `Automation` with its newest runs (R4109) | —                                                                                                                                                  |
| `automations.get`                                        | query   | R/read                                                             | `id`                                                 | `Automation`, webhook, paused reason, schedule    | `rpc.not_found`                                                                                                                                    |
| `automations.runs`                                       | query   | R/read                                                             | `id`, `cursor?`, `limit?` ≤100                       | page of `AutomationRun`                           | `rpc.not_found`                                                                                                                                    |
| `automations.overview`                                   | query   | R/read                                                             | —                                                    | active, runs this week, `successRate?`            | —                                                                                                                                                  |
| `automations.upcoming`                                   | query   | R/read                                                             | `count?` 1–20                                        | automation id and time                            | —                                                                                                                                                  |
| `automations.eventCatalog`                               | query   | R/read                                                             | —                                                    | sources, accounts, paths, `needs?`, events        | —                                                                                                                                                  |
| `automations.previewSchedule`                            | query   | R/read                                                             | `cron`, `tz`, `count?` ≤10                           | next times, `valid`                               | —                                                                                                                                                  |
| `eventSubscriptions.list`                                | query   | R/read                                                             | `accountId?`                                         | subscriptions and their users                     | —                                                                                                                                                  |
| `routines.list`                                          | query   | R/read                                                             | `agentId`                                            | `Routine[]`                                       | —                                                                                                                                                  |
| `bridge.pairings`                                        | query   | R/read                                                             | `accountId`                                          | paired people and dropped counts                  | `bridge.not_a_bridge`                                                                                                                              |
| `automations.create`, `routines.create`                  | command | R/manage, L with `payloadIsRequest`, `confirmAuthor` or `precheck` | draft of L18 §3.2                                    | row                                               | `automation.invalid_cron`, `invalid_tz`, `unknown_event`, `invalid_filter`, `limit_reached`, `max_time_range`, `precheck_invalid`, `agent_missing` |
| `automations.update`, `routines.update`                  | command | as create                                                          | `id`, `patch` with `resetHandoff?`, `confirmAuthor?` | row                                               | as create                                                                                                                                          |
| `automations.setEnabled`                                 | command | R/manage, L to enable a row paused by `import`                     | `id`, `enabled`                                      | row, `controlOwed`                                | `automation.agent_missing`, `automation.needs_confirmation`, `agent.archived`, `integrations.account_expired`, `secret.not_found`                  |
| `automations.duplicate`                                  | command | R/manage                                                           | `id`, `name`                                         | disabled copy, new token and secret               | `automation.limit_reached`                                                                                                                         |
| `automations.delete`, `routines.delete`                  | command | A/manage                                                           | `id`                                                 | `ok`                                              | —                                                                                                                                                  |
| `automations.runNow`                                     | command | R/chat                                                             | `id`, `payload?` ≤64 KB                              | `runId`                                           | `automation.already_running`, `automation.rate_limited`, `automation.disabled_agent`, `agent.archived`, `guardrail.killed`, `host.offline`         |
| `automations.test`                                       | command | R/chat                                                             | `id`                                                 | `runId`, destination `none`                       | as `runNow`                                                                                                                                        |
| `automations.cancelRun`                                  | command | R/chat                                                             | `runId`                                              | `ok`                                              | `automation.run_not_active`                                                                                                                        |
| `automations.setPrecheck`                                | command | L                                                                  | `id`, `argv` or null, `cwd?`                         | row                                               | `automation.precheck_invalid`                                                                                                                      |
| `automations.revealWebhookSecret`, `rotateWebhookSecret` | command | L                                                                  | `id`                                                 | secret once                                       | L03 reveal rules                                                                                                                                   |
| `automations.setWebhookSecret`                           | command | L                                                                  | `id`, `secretFormId`, `scheme`                       | row                                               | `secret.not_found`                                                                                                                                 |
| `automations.sendTestDelivery`                           | command | L                                                                  | `id`                                                 | delivery status (R4112)                           | —                                                                                                                                                  |
| `automations.installOnHost`                              | command | L                                                                  | `id`, `hostId`, `copyKnowledge?`                     | install                                           | `automation.host_not_autonomous`, `automation.not_installable`, `host.offline`                                                                     |
| `automations.uninstallFromHost`                          | command | L                                                                  | `id`                                                 | install                                           | `automation.not_installed`                                                                                                                         |
| `eventSubscriptions.register`                            | command | A/manage                                                           | source, account, resource, `registration`            | subscription                                      | `automation.no_reachable_address`, `integrations.scope_missing`, `integrations.api_credential_required`                                            |
| `eventSubscriptions.setSecret`                           | command | L                                                                  | `id`, `secretFormId`                                 | subscription                                      | `automation.subscription_not_found`                                                                                                                |
| `eventSubscriptions.verify`                              | command | R/manage                                                           | `id`                                                 | subscription                                      | `automation.subscription_unverified`                                                                                                               |
| `eventSubscriptions.remove`                              | command | A/manage                                                           | `id`                                                 | `ok`                                              | `automation.subscription_not_found`                                                                                                                |
| `bridge.startPairing`                                    | command | L                                                                  | `accountId`, `isOwner`                               | code, expiry, `hint?`                             | `bridge.not_a_bridge`                                                                                                                              |
| `bridge.unpair`                                          | command | R/manage                                                           | `accountId`, `externalUserId`                        | `ok`                                              | `bridge.not_paired`                                                                                                                                |
| `bridge.setSettings`                                     | command | L                                                                  | voice, `acknowledge?`, two limits                    | settings                                          | `bridge.not_a_bridge`, `bridge.transcription_unavailable`                                                                                          |

`automations.get`, `runs`, `setEnabled`, `duplicate`, `runNow`, `test`, `setPrecheck` and the
webhook commands accept an `aut_` or `rtn_` id (R4105). `automations.cancelRun` carries the stop
flags of `runs.stop`. Secret-bearing outputs join the sensitive list, so no receipt stores them.

**L19 §3.1–3.2, ten procedures, and L25 §3.1–3.2, four procedures.**

| Path                        | Kind    | Access | Input                                                | Output                                 | Named errors                                                            |
| --------------------------- | ------- | ------ | ---------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------- |
| `channels.members`          | query   | R/read | `conversationId`                                     | agent, role, busy                      | `conversation.not_found`                                                |
| `workers.list`              | query   | R/read | `conversationId`, `state?`, `cursor?`                | page of workers                        | `conversation.not_found`                                                |
| `channels.create`           | command | R/chat | `title` 1–80, `tag?`, `agentIds` 1–12, `leadAgentId` | `Conversation`                         | `channel.lead_not_member`, `channel.too_many_members`, `agent.archived` |
| `channels.addMember`        | command | R/chat | `conversationId`, `agentId`                          | `Conversation`                         | `channel.too_many_members`, `agent.archived`                            |
| `channels.removeMember`     | command | R/chat | as above                                             | `Conversation`                         | `channel.cannot_remove_lead`                                            |
| `channels.setLead`          | command | R/chat | as above                                             | `Conversation`                         | `channel.not_member`, `agent.archived`                                  |
| `workers.stop`              | command | R/chat | `workerId`                                           | `ok`                                   | `worker.not_active`                                                     |
| `workers.continue`          | command | R/chat | `workerId`, `text?` ≤4,000                           | `runId`                                | `worker.not_stopped`, limit errors                                      |
| `workers.reassign`          | command | R/chat | `workerId`, `agentId`                                | new `workerId`                         | `channel.not_member`, `worker.final`, `agent.archived`                  |
| `workers.cancel`            | command | R/chat | `workerId`                                           | `ok`                                   | `worker.final`                                                          |
| `search.inConversation`     | query   | R/read | `conversationId`, `q`, `cursor?`, `limit?` ≤100      | page of message, snippet, ranges, time | `conversation.not_found`                                                |
| `search.home`               | query   | R/read | —                                                    | ≤4 needs-you hits                      | —                                                                       |
| `notifications.test`        | command | L      | `kind`                                               | `ok`                                   | `core.no_host`                                                          |
| `notifications.setPresence` | command | L      | window, focus, visible route, last input             | `ok`                                   | —                                                                       |

Channel and worker commits invalidate `conversations` and `conversation:<id>`. `workers.stop` and
`workers.cancel` carry the stop flags. The device scopes are those of R4119.

**Changed procedures and shapes**, all additive for a 0.8 client:

- `conversations.create` keeps its refusal of `channel` and points to `channels.create` (R4108).
  `Conversation.agentIds` and `leadAgentId` come from `conversation_members`.
- `sessions.send` routes by L19 §5.1 and keeps its schema. It can now answer `agent.archived` for an
  archived lead and `channel.too_many_members` for a mention that cannot join.
- `code.assignIssue` returns real ids. `system.hello` lists every connected path.
- `inbox.list`, `inbox.latest`: `InboxItem` gains `decision` and `actions` (L25 §5.2.1).
- `search.query`: `SearchHit` gains `task` and `automation`, `SEARCH_TOPICS` gains `tasks` and
  `automations`.
- `agents.get`: `stats.tasksDone` with unknown ledger fields until M8 (R4124).
- `agents.importCommit` and `agents.duplicate` keep their schemas and write paused routine rows
  directly instead of a manifest (R4120).
- `AutomationRun`: `billedUsd` and `equivalentUsd` replace the view's `costUsd`, status gains
  `queued` and `cancelled`, `Automation` gains `author`, `eventDelivery`, `webhook?` and
  `hostInstall?` (L18 §3.1). `WorkerBlock.event` gains `stopped` and `cancelled` (L19 §9).
- New id prefixes `tsl`, `tso` and `evs` (L00 §4.1).

**Events, L18 §2.6.** Add 36 names for 238 in total. 35 are stored and one is bus only.

| Producer                    | Names                                                                                                                                                                                                                                                                                                                                                                                                                                    | Count |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----: |
| L17 §3.5                    | `task.created`, `task.updated`, `task.status_changed`, `task.assigned`, `task.commented`, `task.run_linked`, `task.routing_failed`, `task.external_linked`, `task.sync_conflict`, `task.push_pending`, `task.push_resolved`, `task_source.changed`                                                                                                                                                                                       |    12 |
| L18 §3.4, §4.5, §5.7, §5.13 | `automation.created`, `automation.updated`, `automation.deleted`, `automation.paused`, `automation.run_started`, `automation.run_finished`, `automation.run_failed`, `automation.run_skipped`, `automation.listener_failed`, `automation.host_runs_synced`, `webhook.received`, `bridge.message_dropped`, `integration.event_received`, `integration.events_failing`, `integration.events_recovered` (bus), `event_subscription.changed` |    16 |
| L19 §3.4                    | `worker.started`, `worker.finished`, `worker.failed`, `worker.cancelled`, `worker.deferred_waiting`, `channel.member_added`, `channel.member_removed`, `channel.lead_changed`                                                                                                                                                                                                                                                            |     8 |

`host.deferred_needs_user`, `host.deferred_resolved`, `host.automation_install_changed`,
`host.autonomy_changed`, `host.status_changed` and `host.archived` stay with M10 (R4100). M7
consumers register no handler for a name outside the catalogue.

**Errors, 73 new codes for 502 in total.**

| Family                                 | Codes                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Count |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----: |
| `tasks.` (L17 §3, §6)                  | `not_found`, `invalid_state`, `agent_not_found`, `limit_reached`, `comment_too_long`, `no_assignee`, `subtask_limit`, `link_limit`, `bad_link`, `suggestion_not_found`, `already_running`, `not_running`, `undo_expired`, `undo_stale`, `repo_required`, `already_imported`, `not_external`, `external_not_found`, `external_unparseable`, `push_not_found`, `no_conflict`, `source_exists`, `source_limit`, `invalid_filter`, `transport_read_only`, `outbox_full`, `chain_limit` |    27 |
| `workflow.` (L17 §3.3)                 | `state_limit`, `duplicate_name`, `state_reserved`, `cross_category`, `last_state_of_kind`, `label_duplicate`, `label_limit`, `unknown_trigger`                                                                                                                                                                                                                                                                                                                                     |     8 |
| `automation.` (L18 §3, §6)             | `invalid_cron`, `invalid_tz`, `unknown_event`, `invalid_filter`, `limit_reached`, `max_time_range`, `precheck_invalid`, `precheck_failed`, `agent_missing`, `needs_confirmation`, `already_running`, `rate_limited`, `disabled_agent`, `run_not_active`, `timeout`, `stalled`, `no_reachable_address`, `subscription_not_found`, `subscription_unverified`, `host_not_autonomous`, `not_installable`, `not_installed`                                                              |    22 |
| `bridge.` and `events.` (L18 §3, §2.6) | `bridge.not_a_bridge`, `bridge.not_paired`, `bridge.transcription_unavailable`, `events.unknown_name`                                                                                                                                                                                                                                                                                                                                                                              |     4 |
| `channel.` (L19 §3, §6)                | `lead_not_member`, `too_many_members`, `cannot_remove_lead`, `not_member`, `assign_limit`                                                                                                                                                                                                                                                                                                                                                                                          |     5 |
| `worker.` (L19 §3, §6)                 | `not_active`, `not_stopped`, `final`, `depth_limit`, `delegate_limit`, `target_not_allowed`, `model_not_allowed`                                                                                                                                                                                                                                                                                                                                                                   |     7 |

An unknown automation, routine or source answers `rpc.not_found` (R4123). Every other code these
chapters name is already catalogued.

**Settings.** No new key. The eight `automations.*`, four `channels.*`, the `notifications.*` and
the two `guardrails.tasks.*` keys exist in
[settings](../../src/contracts/settings/). M7 gives them their first readers. The limit of twelve
members is fixed.

**Bridge messages (L01 §3.6), eight.** Main to Core `presence` and `notify.clicked`. Core to main
`os.idleTime`, `os.setBadge`, `notify.show`, `notify.withdraw`, `power.scheduleWake` and
`power.cancelWake`. Remove them from `DEFERRED_BRIDGE_MESSAGES`.

**Agent tools (L17 §3.4, L18 §5.15, L19 §3.3), 16.** `task_create`, `task_get`, `task_list`,
`task_update`, `task_comment`, `routine_list`, `routine_create`, `routine_update`, `routine_delete`,
`routine_run_now`, `channel_assign`, `channel_transfer`, `channel_reply`, `channel_result`,
`channel_cancel` and `delegate`. Freeze names, risk classes and limits in the tool registry.

Freeze bullets:

- Freeze schemas, prefixes, error parameters, metadata, the sensitive list, stubs with
  `notImplemented(path)`, the mock list, capabilities and topics in one commit. Update the totals in
  [contract.test.ts](../../src/contracts/rpc/contract.test.ts) and the absence checks in
  [search.test.ts](../../src/contracts/rpc/search.test.ts).
- Test every conditional `accessFor` with a desktop and a device principal, including a patch that
  mixes `precheck` with harmless fields.
- Register each event with version one, a strict payload and its consumers. A payload never carries
  message text, a webhook body or a secret. Bodies stay behind `payloadBlobId`.

### 2.3 Storage delta

The last migration is
[20261224001300_native_tool_files](../../src/core/db/migrations/). Register twelve new
migrations, with 35 STRICT tables, two columns of `conversations` and five of `runs`. The order satisfies every foreign key.

| Migration                                               | Tables and columns                                                                                                                                                                          | Keys, foreign keys and indexes                                                                                                                                                                                                                                                                                                                                                                                               | Purge, export and restore                                                                                                                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261225000000_workflow_init` (L17 §2.4)               | `workflow_states`, `workflow_labels`, `workflow_rules`. Seeds seven states and 13 rules.                                                                                                    | Index `(category, position)`. Unique label name. `workflow_rules.state_id` SET NULL.                                                                                                                                                                                                                                                                                                                                         | Exported. Never purged.                                                                                                                                                                                 |
| `20261225000100_task_sources` (L17 §2.2.1)              | `task_source_links`, before `tasks`, which references it.                                                                                                                                   | Unique `(source, account_id, scope_id)`, account CASCADE after `onAccountRemoving`. Two-way needs the API transport and an acknowledgement.                                                                                                                                                                                                                                                                                  | Import pauses every link and turns two-way off.                                                                                                                                                         |
| `20261225000200_tasks_init` (L17 §2.1–2.3)              | `tasks`, `task_labels`, `task_subtasks`, `task_links`, `task_events`, `task_runs`, `task_conversations`, `task_link_suggestions`, `task_key_counter`, `task_development`                    | `key_n` unique. `state_id` RESTRICT. Assignee, repository, link and account SET NULL. Unique `(source, external_ref)`. Indexes `(state_id, rank)`, `(status, updated_at desc)`, `(assignee_agent_id, status)`, `(external_link_id)`, `(due_at)`, partial `(origin_root_run_id)`. Satellites CASCADE. `task_events` unique on `(task_id, via, dedup_key)` and `(task_id, external_id)`. `task_runs.run_id` references `runs`. | Exported. Tasks are never deleted in M7. Restore keeps the counter above the highest key.                                                                                                               |
| `20261225000300_task_sync` (L17 §2.2)                   | `task_sync_outbox`, `task_field_holds`                                                                                                                                                      | One waiting row per field and one in flight. Outbox index `(link_id, state, created_at)`. Holds keyed `(task_id, field)`.                                                                                                                                                                                                                                                                                                    | Import drops open outbox rows. Restore treats each open row as uncertain (R4130).                                                                                                                       |
| `20261225000400_issue_links` (L20 §2)                   | `issue_links`                                                                                                                                                                               | Primary `(repo_id, number)`. Task foreign key. CASCADE from task and repository, since L20 names no action.                                                                                                                                                                                                                                                                                                                  | Exported.                                                                                                                                                                                               |
| `20261225000500_automations_init` (L18 §2.1–2.3)        | `automations`, `automation_runs`, `webhook_deliveries`                                                                                                                                      | `webhook_token` unique. Indexes `(enabled, next_run_at)`, `(event_source, event_account_id, event_name)` where enabled, `(agent_id)`, `(owner_kind)`, `(host_id)` where installed. Runs CASCADE, unique on `scheduled_at`, `local_occurrence` and `trigger_ref`, partial index on open statuses.                                                                                                                             | Runs keep 1,000 per automation and 50 per routine. Deliveries 7 days, GitHub 90. Import pauses every row with `import` and clears `runs_on_host`. Restore sets `last_scheduled_at` to the sealing time. |
| `20261225000600_event_intake` (L18 §2.3, §2.5)          | `event_polls`, `event_subscriptions`, `event_items`, `event_keys`, `event_cursors`, `automation_handled_keys`, `vendor_writes`. Moves the three `consumer.*` keys of `kernel_meta` (R4104). | Subscription token unique, account CASCADE. Keys and items by source, account and id. Handled keys CASCADE with the automation.                                                                                                                                                                                                                                                                                              | Items 90 days, keys 30 (`dlv:` 90), handled keys and vendor writes 30. Restore clears watermarks, returns subscriptions to `pending` and keeps `event_keys`. Import drops subscriptions.                |
| `20261225000700_bridges_init` (L18 §2.3)                | `bridge_pairings`, `bridge_codes`, `bridge_chats`, `bridge_drops`, `bridge_settings`                                                                                                        | Account and conversation CASCADE. At most 20 pairings per account.                                                                                                                                                                                                                                                                                                                                                           | Pairings and codes never enter a portable export or an import. The existing chat buffer keeps 24 hours.                                                                                                 |
| `20261225000800_conversation_work` (L02 §5.4, L06 §2.1) | Columns `conversations.task_id` and `conversations.automation_id`                                                                                                                           | SET NULL and one index each.                                                                                                                                                                                                                                                                                                                                                                                                 | Follow the conversation.                                                                                                                                                                                |
| `20261225000900_channel_work` (L19 §2)                  | `channel_requests`, `workers`. Adds the missing lead rows for channels made since M6.                                                                                                       | Conversation CASCADE. Partial unique `deferred_call_id`. Indexes `(conversation_id, state)`, `(root_run_id)`, `(worker_id)`.                                                                                                                                                                                                                                                                                                 | Follow the conversation and the run.                                                                                                                                                                    |
| `20261225001000_notification_log` (L25 §2.3)            | `notification_log`                                                                                                                                                                          | `(inbox_item_id, target)`, CASCADE.                                                                                                                                                                                                                                                                                                                                                                                          | Local only. Not exported.                                                                                                                                                                               |
| `20261225001100_run_start` (L06 §2.3)                   | Columns `runs.mode_cap`, `mode_cap_from`, `lender_run_id`, `start_key` and `purpose`, which replaces `code_purpose` (R4136)                                                                 | Partial index on the lender. Partial unique index on the start key.                                                                                                                                                                                                                                                                                                                                                          | Follow the run.                                                                                                                                                                                         |

No migration adopts the imported routines, because migrations are SQL only (ADR 0004). A1 owns an
idempotent start step instead. In one transaction it parses each committed manifest of
`agent_imports` with Zod and the cron parser, inserts paused `rtn_` rows, keeps an unusable trigger
in the import report and deletes the manifest (R4120).

`runs.task_id`, `runs.automation_run_id`, `worktrees.task_id`, `needs_you.task_id` and
`guardrail_rules.automation_id` stay plain references with cleanup by the owner (R4115).
`host_installs` belongs to L24b in M10 (R4100).

Test empty creation, a populated M6 upgrade, rollback of a failed upgrade, reopen, invalid rows,
uniqueness, deletion, backup, restore, import sanitization and wipe. Recheck foreign keys and prior
data. The export list in [export.ts](../../src/core/storage/export.ts) already names two of these
tables. Give every table an explicit entry and test that an unlisted table fails. The event-log
trim in [maintenance.ts](../../src/core/storage/maintenance.ts) must respect the lowest cursor.

### 2.4 Ports frozen with the contract

The ports that wave 1 needs are done: `startWorkRun` with the guardrail facts, `ExternalDelivery`,
`WorkEvents` and `UsageReader`
([queue/ports.ts](../../src/core/engine/queue/ports.ts),
[event-consumers.ts](../../src/core/db/event-consumers.ts)). The activity consumer keeps its own
loop, because it prunes per batch. `Conversations.create` takes a task and an automation. The
coordinator freezes each other port before the wave that first needs it, against the code of the
wave before: `EventSource`, `IssueImport`, `onAccountRemoving` and `removeVendorHooks` before
wave 2, `HeldPushSource` with N2's fixture, the ready connector set before wave 3 and `HostSeam`
before wave 4.

- **`startWorkRun`** in the engine is the only way for M7 to create a run. Input: agent,
  conversation or thread key, trigger, ledger purpose, principal, attended flag, instruction source, start taint and
  its sources, mode cap, chain depth, depth, parent and root run, task id, automation run id, slot
  lender, message and idempotency key. It joins a transaction the caller opened and returns
  `queued`, `duplicate` or a typed refusal. `sessions.send` and `deliver` move behind it (R4126,
  R4127).
- **Guardrail facts.** `delegationCap` and `originModeCap` read the stored run instead of null.
- **`ExternalDelivery`** accepts `rtn_`, a thread key and a principal chosen by the caller, and
  returns the drop reasons of L18 §5.14 (R4125, R4126).
- **`WorkEvents.consume(name, handler)`** wraps cursor, batch, retry and rebuild once. Existing
  consumers move to it without a behavior change.
- **`EventSource`** for polling, ingesting and hook registration, with one implementation over the
  forge and one over accounts (R4128).
- **`ListenerRoutes`** lets one listener serve `/hooks/` and `/events/`.
- **`UsageReader.costOfTree(rootRunId)`, `costOfAutomationRun(id)`, `agentTotals(agentId, window)`**
  in the usage module. They return unknown, never zero, for a missing price (R4124).
- **`HeldPushSource`, `SearchSource`, `onAccountRemoving`, `removeVendorHooks`** as the L-docs name
  them, and `IssueImport` reshaped by R4129.
- **`HostSeam`** for install state, reconcile and deferred calls, with no producer in production.
- **Main bridge** additions with a headless answer of `core.no_host`.

### 2.5 Dependencies

Add none. Record the choice in an ADR that replaces the `croner` choice of ADR 0002 (R4107).

| Need               | Without a dependency                                                                                  | Alternative and why not                                                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cron               | A five-field parser of under 250 lines. L18 §5.1 allows only lists, ranges and steps, and no seconds. | `croner` 11. Small and maintained. It returns instants, while L18 §5.3 also needs the nominal local occurrence for its unique key. Use it as an oracle only if the property tests leave doubt. |
| Time zones         | `Intl.DateTimeFormat` with the zone, validated by construction.                                       | A zone library duplicates the ICU data in the runtime.                                                                                                                                         |
| Webhook server     | `node:http` on loopback with explicit header, body and time limits.                                   | A framework adds parsing before the signature check.                                                                                                                                           |
| Discord Gateway    | `ws`, already used by the RPC server, behind the guarded network port.                                | A client library brings its own REST stack, cache and reconnect policy outside the egress guard.                                                                                               |
| Telegram, WhatsApp | The guarded HTTP transport of `provider-net`.                                                         | Bot frameworks open their own connections.                                                                                                                                                     |
| Postgres LISTEN    | `pg`, already used by the connector.                                                                  | —                                                                                                                                                                                              |

ADRs 0186 (work module and event consumers) and 0187 (run start and provenance) are written. The
others start at 0188: storage, scheduler without a library, listener and verification schemes, bridge transports, notification delivery and host seam.

## 3. Waves and acceptance

At most three implementers run at the same time. The [team brief](m7-team-brief.md) has their file
boundaries.

| Wave | Owners in parallel                                                            | Criteria | Starts after                                                                   |
| ---- | ----------------------------------------------------------------------------- | -------: | ------------------------------------------------------------------------------ |
| 0    | Coordinator, serial                                                           |        0 | Decision rows R4100–R4134, done                                                |
| 1    | T1 tasks (13), A1 automations (29), C1 channels (30)                          |       72 | The freeze. All three can start at once.                                       |
| 2    | T2 task runs (27), E2 event intake (15), N2 inbox and notifications (12)      |       54 | T2 after T1 and C1. E2 after A1. N2 needs only the freeze and the event names. |
| 3    | S3 external sources (31), B3 chat bridges (9), R3 routines and lifecycle (20) |       60 | S3 after T2, E2 and N2. B3 after E2. R3 after T2, E2 and C1.                   |
| 4    | H4 host seam (21), P4 renderer (0)                                            |       21 | H4 after S3 and R3. P4 after each family has a green contract suite.           |

Within a wave the merges are serial: T1, C1, A1, then E2, T2, N2, then R3, S3, B3, then H4, P4. The
engine files of C1 and the engine port of the coordinator are the only shared hot spot. If N2
finishes early, its owner can start the inbox part of P4 against the mock.

### 3.1 Wave 0 — verification and feasibility

Record version, primary source, date, reproduction and limits in [the verification
log](../testing/verify-log.md). Keep published examples, synthetic vectors and observations from an
account apart. The ten lines are L16:31, 619, 620, 1278, 1319 and 1645, L17:732, and L18:1042, 1210
and 2340, by the line numbers in the log.

- Done on 2026-12-29 from public sources, recorded in the [signature and bridge
  check](../research/integrations/verification.md#event-signatures-and-bridges-2026-12-29).
  `standard`, `github`, `slack`, `stripe`, `jira`, `bitbucket`, `shopify`, `whatsapp`, Notion,
  HubSpot v3 and PagerDuty have a published example that reproduces. E2 uses those as fixtures and
  copies the keys from the linked sources.
- `linear`, `sentry`, `gmail-pubsub`, `zoom`, `trello`, `dropbox`, `vercel`, ClickUp, Asana,
  Intercom and Airtable have none. They poll until an owner account delivers one signed request
  (R4111). Their adapters are tested with digests marked synthetic. `gitlab` and `google-channel`
  have no signature.
- Datadog, Cloudflare, Hugging Face, Supabase and Zapier send a fixed header, sign nothing and have
  no poll path. They are not offered in M7.
- Telegram, Discord and WhatsApp rules are confirmed. B3 treats a Telegram 409 as "in use
  elsewhere", never reconnects Discord after 4004 or 4010–4014, and sends a WhatsApp template by
  name and language.
- Decided from these checks: GitLab keeps the shared token (R4137) and WhatsApp may send 3 MiB
  (R4138).
- Confirm that `Intl.DateTimeFormat` gives the L18 AC 5 instants on the three CI systems.
- Measure `automations.list` with 200 rows and their runs against the frame limit (R4109).
- Check `pmset schedule` and Task Scheduler wake entries on owner machines. CI proves the bridge
  contract and never requests elevation.
- Freeze a populated M6 database fixture, a fake Linear, Jira, Telegram, Discord and WhatsApp peer,
  a fake relay and the fake autonomous host in `test/fixtures/`.

### 3.2 Owners, exports and evidence

**Wave 1.** T1 exports `createTaskBoard` with task and workflow services, the `task-rules` consumer
and provenance writes. A1 exports `createAutomations` with the scheduler, the run ledger,
`ListenerRoutes` and the start step that adopts imported routines (R4120). C1 exports
`createChannels` with the router, the worker supervisor and the `channel_*` and `delegate` tools,
and turns `sessions.send` into the entry point of L19 §5.1.

1. Keep one timer in the process. Commit the occurrence before dispatch. Prove crash points by
   killing the Core between the two, not by calling the recovery function.
2. Check a request in the eleven steps of L18 §4.3. Duplicate and kill switch come after the
   signature, JSON after both. Count bytes read on every refusal.
3. Route, member changes and the queued runs commit together. A replayed send adds nothing.
4. Give a waiting parent's slot to its worker and take it back exactly once, across cancel, failure
   and restart.

**Wave 2.** T2 exports task runs, routing, `work.importIssue` and the `task-dev` consumer. E2
exports `EventIntake` with polls, subscriptions, streams, diffing and `vendor_writes`. N2 exports
the notification decision, presence and the remaining inbox producers.

5. Compute provenance in one function used by create, update, reassign, import and sync. Property
   test that taint, cap and depth only tighten.
6. Emit an external change once, whatever order poll, webhook and stream arrive in. Test all six.
7. Decide a notification in the Core and show it in main. Send keys and parameters across the
   bridge.

**Wave 3.** S3 exports `TaskSync` and `HeldPushSource`. B3 exports `createBridges`. R3 exports the
routine tools and the agent, restore and import hooks.

8. Re-read the issue before each push and after an uncertain answer. Send a value a user approved,
   never the value current at dispatch.
9. Key a bridge conversation by account, chat and sender. A second person in a group never reads or
   continues the first person's conversation.
10. Count every write by an agent to a routine against the run, and never let an edit clear taint,
    widen a cap or lower a depth.

**Wave 4.** H4 exports the desktop side of L18 §5.13, L19 §5.4 and L17 AC 48 and 58 over `HostSeam`,
with a fake autonomous host that has its own database, clock and link switch. It writes no
`host_installs` migration. The switch stays unavailable in production until M10.

P4 replaces rows 11, 16, 25 and 27 of L30 §5.9 and removes `readMockTasks` with its merge (R3306).
It adds Tasks → Sources, the bridge drawer, channel membership, worker controls, effort in
`AdvancedFields`, item actions and the notification preview. It keeps layout, drafts, filters and
selection local, mirrors every path in the mock, and proves stale results, paging, reconnect, empty
and unavailable states in English and Brazilian Portuguese.

| Boundary                            | Evidence                                                                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task → session → pull → repair (S5) | Assign in a temporary Git repository, commit with the project profile, open a pull on the fake forge, fail a check and repair it. Run on three systems. |
| Schedule → sleep → run (S4)         | Cross a DST change and a three-hour sleep with the fake clock. Observe one run per occurrence.                                                          |
| Channel → workers (S6)              | Lead with two workers, an assignment limit, one cancel, a restart and one follow-up.                                                                    |
| Webhook → run → vendor → webhook    | Post a signed body to the actual listener, let the run write to the fake vendor, return its echo and observe no second run.                             |
| Chat message → approval → reply     | A paired sender asks for a write. The approval appears on the desktop and the reply reaches only that chat.                                             |
| Agent → task → routing → run        | A tainted run creates a task, the lead assigns it and the run starts tainted, capped and counted.                                                       |
| Backup → restore, archive → import  | No catch-up run, no adopted routine enabled or adopted twice, no push, no delivery to an old hook and no pairing carried over.                          |

### 3.3 Criterion ledger

Use one title per criterion with the chapter and number visible to `spec:coverage`. "Unit" is a
module test with a temporary database and the fake clock. "Composed" uses `src/core/api/compose/`
with the real router and normal startup. "Contract" runs on both legs. "Browser" is Playwright on
the web build. The last column names what this repository cannot finish in M7.

| Criterion | Wave | Owner | Subject                                     | Proven here        | Completed by                                        |
| --------- | ---: | ----- | ------------------------------------------- | ------------------ | --------------------------------------------------- |
| L17 AC 1  |    1 | T1    | Key counter, no gap or reuse                | unit, composed     | —                                                   |
| L17 AC 2  |    1 | T1    | `status` follows the state's category       | unit, contract     | —                                                   |
| L17 AC 3  |    1 | T1    | Stale `expectedVersion` refused             | unit, contract     | —                                                   |
| L17 AC 4  |    1 | T1    | Rank order over 1,000 moves                 | unit               | —                                                   |
| L17 AC 5  |    1 | T1    | 13 triggers, one event each, replay-safe    | unit, composed     | T2 repeats with live run and forge events           |
| L17 AC 6  |    1 | T1    | Null or current target writes nothing       | unit               | —                                                   |
| L17 AC 7  |    1 | T1    | `cancelled` moves only on `pr-merged`       | unit               | —                                                   |
| L17 AC 8  |    1 | T1    | A rule move fires no rule                   | unit               | —                                                   |
| L17 AC 9  |    1 | T1    | Undo window and staleness                   | unit, contract     | —                                                   |
| L17 AC 17 |    1 | T1    | State removal, replacement and refusals     | unit, contract     | —                                                   |
| L17 AC 18 |    1 | T1    | Label rename and merge                      | unit, contract     | —                                                   |
| L17 AC 19 |    1 | T1    | Filter parity over 200 combinations         | unit, browser      | —                                                   |
| L17 AC 23 |    1 | T1    | Crash between event and rule                | composed           | —                                                   |
| L18 AC 1  |    1 | A1    | Weekday cron over 30 days                   | unit               | —                                                   |
| L18 AC 2  |    1 | A1    | Crash after `queued`, one run               | composed           | —                                                   |
| L18 AC 3  |    1 | A1    | Two racing loops, one row                   | unit               | —                                                   |
| L18 AC 4  |    1 | A1    | Missed policies after 3 days closed         | unit               | —                                                   |
| L18 AC 5  |    1 | A1    | Spring and fall DST occurrences             | unit               | —                                                   |
| L18 AC 6  |    1 | A1    | Wall clock back and forward                 | unit               | —                                                   |
| L18 AC 7  |    1 | A1    | Overlap `skip` and `queue`                  | unit, composed     | —                                                   |
| L18 AC 8  |    1 | A1    | Rate limit and one collapsed row            | unit               | —                                                   |
| L18 AC 9  |    1 | A1    | Pause after five failures                   | composed           | N2 repeats the inbox half                           |
| L18 AC 10 |    1 | A1    | No catch-up after pause or edit             | unit, composed     | —                                                   |
| L18 AC 11 |    1 | A1    | `koda` webhook, duplicate and old timestamp | composed           | —                                                   |
| L18 AC 12 |    1 | A1    | `standard` and `github` published vectors   | unit, composed     | —                                                   |
| L18 AC 13 |    1 | A1    | 61st request, body unread                   | composed           | —                                                   |
| L18 AC 14 |    1 | A1    | Filter table                                | unit               | —                                                   |
| L18 AC 16 |    1 | A1    | Precheck exit codes, no model call          | composed           | —                                                   |
| L18 AC 17 |    1 | A1    | `[[no-update]]` delivers nothing            | composed           | —                                                   |
| L18 AC 19 |    1 | A1    | Destinations                                | composed           | N2 repeats the inbox half                           |
| L18 AC 20 |    1 | A1    | Strict `seq`, consumer resume               | unit, composed     | —                                                   |
| L18 AC 24 |    1 | A1    | Paused agent, three skips                   | composed           | —                                                   |
| L18 AC 25 |    1 | A1    | Stalled held run                            | unit, composed     | —                                                   |
| L18 AC 26 |    1 | A1    | Max time counts running time only           | unit, composed     | —                                                   |
| L18 AC 27 |    1 | A1    | `maxRunSeconds` above the limit             | unit, contract     | —                                                   |
| L18 AC 28 |    1 | A1    | Kill switch on hooks and schedules          | composed           | —                                                   |
| L18 AC 30 |    1 | A1    | Malformed JSON leaves no row                | composed           | —                                                   |
| L18 AC 52 |    1 | A1    | Wake to run                                 | composed, Electron | Owner machine: administrator prompt and actual wake |
| L18 AC 71 |    1 | A1    | Toggle on rechecks every cause              | composed, contract | —                                                   |
| L18 AC 73 |    1 | A1    | Handoff source run                          | composed           | —                                                   |
| L18 AC 75 |    1 | A1    | Outcome events                              | composed           | N2 repeats the inbox half                           |
| L18 AC 78 |    1 | A1    | Port taken                                  | composed           | —                                                   |
| L06 AC 72 |    1 | C1    | Slot lending A to B to A                    | composed           | —                                                   |
| L09 AC 24 |    1 | C1    | Delegation taint, mode and audience         | composed           | —                                                   |
| L09 AC 49 |    1 | C1    | `delegate { model }` crossing               | composed           | —                                                   |
| L19 AC 1  |    1 | C1    | No mention runs the lead                    | composed           | —                                                   |
| L19 AC 2  |    1 | C1    | Two mentions, no lead run                   | composed           | —                                                   |
| L19 AC 3  |    1 | C1    | `@everyone` in member order                 | composed           | —                                                   |
| L19 AC 4  |    1 | C1    | A non-member joins, then runs               | composed, contract | —                                                   |
| L19 AC 5  |    1 | C1    | Ninth assignment refused                    | composed           | —                                                   |
| L19 AC 6  |    1 | C1    | Depth limit                                 | composed           | —                                                   |
| L19 AC 7  |    1 | C1    | One follow-up across a crash                | composed           | —                                                   |
| L19 AC 8  |    1 | C1    | Single result is the answer                 | composed           | —                                                   |
| L19 AC 9  |    1 | C1    | Stop and Continue                           | composed, contract | —                                                   |
| L19 AC 10 |    1 | C1    | Reassign with handoff                       | composed           | —                                                   |
| L19 AC 11 |    1 | C1    | Composer Stop ends the request              | composed           | —                                                   |
| L19 AC 12 |    1 | C1    | Request cost equals the ledger              | composed           | M8 repeats through `usage.costOf`                   |
| L19 AC 13 |    1 | C1    | Agent mention starts nothing                | composed           | —                                                   |
| L19 AC 14 |    1 | C1    | Lowest mode down the tree                   | composed           | —                                                   |
| L19 AC 15 |    1 | C1    | Restart leaves `stopped`                    | composed           | —                                                   |
| L19 AC 16 |    1 | C1    | Member removal, lead refused                | composed, contract | —                                                   |
| L19 AC 17 |    1 | C1    | `only-me` members accept assignment         | composed           | —                                                   |
| L19 AC 18 |    1 | C1    | Non-member delegate refused                 | composed           | —                                                   |
| L19 AC 19 |    1 | C1    | Tainted caller, tainted worker              | composed           | —                                                   |
| L19 AC 20 |    1 | C1    | Borrowed grant asks                         | composed           | —                                                   |
| L19 AC 21 |    1 | C1    | No slot deadlock                            | composed           | —                                                   |
| L19 AC 22 |    1 | C1    | `mention` worker row                        | unit, composed     | —                                                   |
| L19 AC 23 |    1 | C1    | CLI member catch-up                         | composed           | —                                                   |
| L19 AC 24 |    1 | C1    | CLI subscription model refused              | composed           | —                                                   |
| L19 AC 25 |    1 | C1    | Archived member                             | composed, contract | —                                                   |
| L19 AC 26 |    1 | C1    | Taint on reassign and follow-up             | composed           | —                                                   |
| L19 AC 30 |    1 | C1    | Worker lifecycle                            | unit, composed     | —                                                   |
| L09 AC 38 |    2 | T2    | Routing start of an agent task              | composed           | —                                                   |
| L09 AC 66 |    2 | T2    | Routing start of an imported task           | composed           | —                                                   |
| L09 AC 73 |    2 | T2    | Monotonic task provenance                   | unit, composed     | —                                                   |
| L10 AC 13 |    2 | T2    | `stats.tasksDone`                           | unit, composed     | M8 adds `usage.agentStats`                          |
| L17 AC 10 |    2 | T2    | Assignment starts once                      | composed, contract | —                                                   |
| L17 AC 11 |    2 | T2    | `backlog` does not start                    | composed           | —                                                   |
| L17 AC 12 |    2 | T2    | `taskLimit` hold and release                | composed           | —                                                   |
| L17 AC 13 |    2 | T2    | Reassign with handoff                       | composed           | —                                                   |
| L17 AC 14 |    2 | T2    | `pre_wait_state_id`                         | composed           | —                                                   |
| L17 AC 15 |    2 | T2    | Cancelled run is `stopped`                  | composed           | —                                                   |
| L17 AC 16 |    2 | T2    | Pull link and checks once per SHA           | composed           | Owner GitHub account: live event                    |
| L17 AC 20 |    2 | T2    | GitHub issue closed and reopened            | composed           | Owner GitHub account: live event                    |
| L17 AC 21 |    2 | T2    | Comments and mentions                       | composed, contract | —                                                   |
| L17 AC 22 |    2 | T2    | Agent assignee update denied                | composed           | —                                                   |
| L17 AC 24 |    2 | T2    | Fan-out of 20 creates starts none           | composed           | —                                                   |
| L17 AC 25 |    2 | T2    | Lead routing run only assigns               | composed           | —                                                   |
| L17 AC 26 |    2 | T2    | Foreign pull becomes a suggestion           | composed, contract | —                                                   |
| L17 AC 27 |    2 | T2    | Last open pull closes the task              | composed           | —                                                   |
| L17 AC 28 |    2 | T2    | Only a user move starts                     | composed           | —                                                   |
| L17 AC 29 |    2 | T2    | Comment on a closed task                    | composed, contract | —                                                   |
| L17 AC 31 |    2 | T2    | Routing failure                             | composed           | —                                                   |
| L17 AC 32 |    2 | T2    | Archived assignee                           | composed           | —                                                   |
| L17 AC 33 |    2 | T2    | Reassignment taint                          | composed           | —                                                   |
| L17 AC 34 |    2 | T2    | Chain depth and `chain_limit`               | composed           | —                                                   |
| L17 AC 52 |    2 | T2    | Import provenance                           | composed           | —                                                   |
| L17 AC 54 |    2 | T2    | Monotonic provenance, both writers          | composed           | S3 repeats with a real link                         |
| L17 AC 63 |    2 | T2    | Assignment while routing or running         | composed           | —                                                   |
| L16 AC 40 |    2 | E2    | `create_comment` reports `vendorItemId`     | composed           | Owner Linear account: live write                    |
| L18 AC 15 |    2 | E2    | GitHub 304, first poll and dedup            | composed           | Owner GitHub account: live event                    |
| L18 AC 45 |    2 | E2    | One event across webhook and poll           | composed           | —                                                   |
| L18 AC 46 |    2 | E2    | `auto` switches to reconcile                | composed           | —                                                   |
| L18 AC 47 |    2 | E2    | Vendor schemes and Pub/Sub token            | unit, composed     | Owner accounts: recorded vendor vectors             |
| L18 AC 48 |    2 | E2    | `eventCatalog` needs                        | composed, contract | —                                                   |
| L18 AC 49 |    2 | E2    | Expired Gmail history id                    | composed           | Owner Google account                                |
| L18 AC 50 |    2 | E2    | Shared intake per resource                  | composed           | S3 repeats with a real task link                    |
| L18 AC 51 |    2 | E2    | Relay ingress                               | composed           | M10: actual relay                                   |
| L18 AC 57 |    2 | E2    | Older vendor version                        | unit, composed     | —                                                   |
| L18 AC 64 |    2 | E2    | No stored row                               | unit, composed     | —                                                   |
| L18 AC 68 |    2 | E2    | Vendor write loop                           | composed           | —                                                   |
| L18 AC 74 |    2 | E2    | Kill switch stores subscription events      | composed           | S3 repeats the link import                          |
| L18 AC 77 |    2 | E2    | 600 per minute per subscription             | composed           | —                                                   |
| L18 AC 80 |    2 | E2    | Wipe removes vendor hooks                   | composed           | Owner accounts: actual hooks                        |
| L01 AC 28 |    2 | N2    | Wake timers and removal                     | unit, Electron     | Owner machines: OS entries                          |
| L25 AC 1  |    2 | N2    | `KODA-41` and `#412` first                  | composed, contract | —                                                   |
| L25 AC 11 |    2 | N2    | Active user gets a toast                    | composed, browser  | —                                                   |
| L25 AC 12 |    2 | N2    | Do not disturb across midnight              | unit               | —                                                   |
| L25 AC 15 |    2 | N2    | Badge equals `needsYou.count`               | composed, Electron | macOS and Windows jobs                              |
| L25 AC 16 |    2 | N2    | `finished` off keeps items                  | composed           | —                                                   |
| L25 AC 28 |    2 | N2    | No Retry on an external runtime             | composed, browser  | —                                                   |
| L25 AC 29 |    2 | N2    | One `push:` row for three holds             | composed           | S3 repeats with the real `HeldPushSource`           |
| L25 AC 30 |    2 | N2    | Import assignment notice                    | composed           | S3 repeats with auto import                         |
| L25 AC 33 |    2 | N2    | Held to conflict clears the row             | composed           | S3 repeats with the real `HeldPushSource`           |
| L25 AC 34 |    2 | N2    | Item actions resolve the item               | composed, contract | S3 repeats Send all, H the host actions             |
| L25 AC 35 |    2 | N2    | Snoozed push coalesces                      | composed           | —                                                   |
| L17 AC 30 |    3 | S3    | Upstream labels only                        | unit, composed     | —                                                   |
| L17 AC 35 |    3 | S3    | Linear import                               | composed, contract | Owner Linear account                                |
| L17 AC 36 |    3 | S3    | Jira categories, ADF and resolution         | composed           | Owner Jira account                                  |
| L17 AC 37 |    3 | S3    | Auto import once per path                   | composed           | —                                                   |
| L17 AC 38 |    3 | S3    | Default assignee, no run                    | composed           | —                                                   |
| L17 AC 39 |    3 | S3    | One-way upstream title                      | composed           | —                                                   |
| L17 AC 40 |    3 | S3    | Two-way state push once                     | composed           | Owner Linear account                                |
| L17 AC 41 |    3 | S3    | Title conflict                              | composed, browser  | —                                                   |
| L17 AC 42 |    3 | S3    | Later write wins                            | unit, composed     | —                                                   |
| L17 AC 43 |    3 | S3    | Tainted push waits for the user             | composed, contract | —                                                   |
| L17 AC 44 |    3 | S3    | Agent comments                              | composed           | —                                                   |
| L17 AC 45 |    3 | S3    | Disconnect and reconnect                    | composed           | —                                                   |
| L17 AC 46 |    3 | S3    | Deleted upstream                            | composed           | —                                                   |
| L17 AC 47 |    3 | S3    | MCP transport                               | composed           | Owner Linear account: recorded shape                |
| L17 AC 49 |    3 | S3    | Upstream read before push                   | composed           | —                                                   |
| L17 AC 50 |    3 | S3    | Comment marker after a lost answer          | composed           | —                                                   |
| L17 AC 51 |    3 | S3    | Conflict lifecycle                          | unit, composed     | —                                                   |
| L17 AC 53 |    3 | S3    | `HeldPushSource` rebuild                    | composed           | —                                                   |
| L17 AC 55 |    3 | S3    | Held row and upstream change                | composed           | —                                                   |
| L17 AC 56 |    3 | S3    | Lost answer, write applied                  | composed           | —                                                   |
| L17 AC 57 |    3 | S3    | Refused comment waits                       | composed           | —                                                   |
| L17 AC 59 |    3 | S3    | Held push leaves cleanly                    | composed           | —                                                   |
| L17 AC 60 |    3 | S3    | Second row while `sending`                  | unit, composed     | —                                                   |
| L17 AC 61 |    3 | S3    | Account removal                             | composed           | —                                                   |
| L17 AC 62 |    3 | S3    | Outbox limit and edits                      | unit, composed     | —                                                   |
| L17 AC 64 |    3 | S3    | Link pauses                                 | composed           | —                                                   |
| L17 AC 65 |    3 | S3    | Unlink                                      | composed, contract | —                                                   |
| L17 AC 66 |    3 | S3    | 30-day expiry                               | unit, composed     | —                                                   |
| L17 AC 67 |    3 | S3    | Target outside the link refused             | composed           | —                                                   |
| L17 AC 68 |    3 | S3    | `push_agent_text` scope                     | composed           | —                                                   |
| L17 AC 69 |    3 | S3    | `sync_jobs` states                          | unit, composed     | —                                                   |
| L16 AC 32 |    3 | B3    | Discord Gateway and WhatsApp                | composed           | Owner Discord and WhatsApp accounts                 |
| L18 AC 29 |    3 | B3    | Pairing on three bridges                    | composed, contract | Owner Telegram, Discord and WhatsApp accounts       |
| L18 AC 59 |    3 | B3    | One conversation per sender                 | composed           | —                                                   |
| L18 AC 60 |    3 | B3    | Bridge files and voice                      | composed           | —                                                   |
| L18 AC 61 |    3 | B3    | WhatsApp 24-hour window                     | composed, browser  | Owner WhatsApp account: template                    |
| L18 AC 62 |    3 | B3    | Sender limits, kill switch and pause        | composed           | —                                                   |
| L18 AC 76 |    3 | B3    | `only-me` drop                              | composed           | —                                                   |
| L18 AC 79 |    3 | B3    | Import drops pairings                       | composed           | —                                                   |
| L18 AC 81 |    3 | B3    | Unacknowledged external runtime             | composed           | —                                                   |
| L06 AC 63 |    3 | R3    | Delivered taint reaches the DM              | composed           | —                                                   |
| L09 AC 39 |    3 | R3    | Recipient rule while tainted                | composed           | —                                                   |
| L09 AC 60 |    3 | R3    | `only-me` own routine and routing           | composed           | —                                                   |
| L10 AC 7  |    3 | R3    | Paused agent, DM and routine                | composed           | —                                                   |
| L10 AC 8  |    3 | R3    | Archive and unarchive                       | composed, contract | —                                                   |
| L18 AC 18 |    3 | R3    | Principal and source of every cause         | composed           | —                                                   |
| L18 AC 21 |    3 | R3    | Self trigger and depth 3                    | composed           | —                                                   |
| L18 AC 22 |    3 | R3    | Run cost equals the ledger                  | composed           | M8 repeats through `usage.costOf`                   |
| L18 AC 23 |    3 | R3    | Agent deletion                              | composed           | —                                                   |
| L18 AC 31 |    3 | R3    | Archive keeps other pauses                  | composed           | —                                                   |
| L18 AC 32 |    3 | R3    | Taint carry between runs                    | composed           | —                                                   |
| L18 AC 33 |    3 | R3    | `routine_create` provenance                 | composed           | —                                                   |
| L18 AC 34 |    3 | R3    | Agent routine run                           | composed           | —                                                   |
| L18 AC 35 |    3 | R3    | Sixth write and depth refused               | composed           | —                                                   |
| L18 AC 36 |    3 | R3    | `routine_run_now`                           | composed           | —                                                   |
| L18 AC 37 |    3 | R3    | Restore without catch-up                    | composed           | —                                                   |
| L18 AC 56 |    3 | R3    | Delivered result taint                      | composed           | —                                                   |
| L18 AC 65 |    3 | R3    | Agent edit of a paused inbound routine      | composed, contract | —                                                   |
| L18 AC 69 |    3 | R3    | Local-only inputs                           | composed, contract | M10: paired device                                  |
| L18 AC 72 |    3 | R3    | Monotonic routine provenance                | unit, composed     | —                                                   |
| L17 AC 48 |    4 | H4    | Deferred `task_comment`                     | composed           | M10: actual host                                    |
| L17 AC 58 |    4 | H4    | Host caller of `task_update`                | composed           | M10: actual host                                    |
| L18 AC 38 |    4 | H4    | Installed schedule, desktop stopped         | composed           | M10: actual host                                    |
| L18 AC 39 |    4 | H4    | Hand-over over three cycles                 | composed           | M10: actual host                                    |
| L18 AC 40 |    4 | H4    | Take over an unreachable host               | composed           | M10: actual host                                    |
| L18 AC 41 |    4 | H4    | Install refusals                            | composed, contract | M10: actual host                                    |
| L18 AC 42 |    4 | H4    | Unknown host run rejected                   | composed           | M10: actual host                                    |
| L18 AC 43 |    4 | H4    | Deferred home write                         | composed           | M10: actual host                                    |
| L18 AC 44 |    4 | H4    | Autonomy offline limit                      | composed           | M10: actual host                                    |
| L18 AC 53 |    4 | H4    | Restore with `host_installs`                | composed           | M10: actual host                                    |
| L18 AC 54 |    4 | H4    | Pause wins                                  | composed           | M10: actual host                                    |
| L18 AC 55 |    4 | H4    | Lease                                       | composed           | M10: actual host                                    |
| L18 AC 58 |    4 | H4    | Host receivers                              | composed           | M10: actual host                                    |
| L18 AC 63 |    4 | H4    | Field-change keys across receivers          | composed           | M10: actual host                                    |
| L18 AC 66 |    4 | H4    | Hand-back keeps other consumers             | composed           | M10: actual host                                    |
| L18 AC 67 |    4 | H4    | Deliveries across the hand-over             | composed           | M10: actual host                                    |
| L18 AC 70 |    4 | H4    | Return scan                                 | composed           | M10: actual host                                    |
| L19 AC 27 |    4 | H4    | Host caller of `delegate`                   | composed           | M10: actual host                                    |
| L19 AC 28 |    4 | H4    | Deferred `delegate`, caller ended           | composed           | M10: actual host                                    |
| L19 AC 29 |    4 | H4    | Deferred tainted `delegate`                 | composed           | M10: actual host                                    |
| L19 AC 31 |    4 | H4    | Deferred channel calls                      | composed           | M10: actual host                                    |

| Total per owner    |      Count |
| ------------------ | ---------: |
| Wave 1: T1, A1, C1 | 13, 29, 30 |
| Wave 2: T2, E2, N2 | 27, 15, 12 |
| Wave 3: S3, B3, R3 |  31, 9, 20 |
| Wave 4: H4         |         21 |
| Total              |        207 |

## 4. Security and review

Trace each start from the outside to the model call and back. Change the account, the signature, the
pairing, the kill switch or the agent's audience between acceptance and dispatch.

| Point                  | What must hold                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webhook authentication | Verify the raw bytes in constant time before parsing. Bind the scheme to the row, never to a header. Unknown, disabled and deleted tokens give the same 404. Rotation ends the old secret at once (R4134).                                                                                                                                                      |
| Replay                 | Timestamp window where the scheme has one, stored delivery id otherwise. A rejected body stores no id, so a corrected retry works. Restore keeps `event_keys`.                                                                                                                                                                                                  |
| Listener exposure      | Bind 127.0.0.1 only. Refuse a request with a browser origin, an upgrade and any path outside `/hooks/` and `/events/` (R4134). A tunnel or relay adds reach and no trust.                                                                                                                                                                                       |
| SSRF                   | M7 has no user-chosen outgoing hook. The test delivery goes only to the bound listener address, taken from the socket. Hook registration sends the configured public origin to a vendor host already pinned by L16. File downloads from a bridge follow the vendor's host list, with no redirect to a private address.                                          |
| Prompt injection       | Payloads, chat text, issue text and results delivered from tainted runs enter as delimited untrusted text and taint the session before the first step. A filter or template never turns payload text into instructions. Only `payloadIsRequest`, set at the desktop, lets a person outside instruct an agent, and then the external limits of L09 §5.6.1 apply. |
| Bridges                | Pairing needs a code shown only at the desktop, with ten minutes and five attempts. An unpaired sender starts nothing and is only counted. `@Name` in a chat never reaches another agent.                                                                                                                                                                       |
| Loops                  | Chain depth 3 for automations, `guardrails.tasks.maxChainDepth` and starts per root run for tasks, depth and slots for workers, `vendor_writes` for echoes. Test a cycle that crosses a task, an automation, a worker and a vendor.                                                                                                                             |
| Spend                  | Budgets apply before dispatch. Runs per hour, queue depth and collapse rows bound a flood before a model call. Unknown price is unknown, never zero. Routing calls are ledger rows (R36). A precheck makes no model call.                                                                                                                                       |
| Outgoing writes        | Text a tainted run wrote waits for the user. Approval binds the exact value, issue and account. An uncertain answer is resolved by reading.                                                                                                                                                                                                                     |
| Secrets                | Webhook, bot and signing secrets go through Secure Forms and references. Test redaction in logs, events, receipts, exports, crash files and the child environment of a precheck.                                                                                                                                                                                |

Allow at most three read-only adversarial rounds across M7. Cover starts and provenance, listener
and bridges, sync and outbox, scheduler and recovery, composition, renderer and contract parity.
Record every finding and severity. Reproduce each defect with a failing regression before correction
and repeat the affected integration path. Reserve the last round for blocker verification. If a
blocker survives, record options and recommendation in `decisions-pending.md`, keep the gate open
and advance only independent work.

## 5. Merge, verification and exit

### 5.1 Execution and budgets

Integrate one owned change at a time with a clean merge and `pnpm check` after each. Preserve both
sides of shared routes, composition and evidence. Record revision, command, exit status, counts and
skips. Run heavy checks serially. Record cold and warm measurements, sample sizes, platform,
fixture, exclusions and misses. Keep failed measurements visible.

| Workload | Required observation                                                                                                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L17 §8   | With 10,000 tasks: `tasks.list` ≤40 ms p95, move ≤5 ms, rule ≤3 ms, counts ≤15 ms.                                                                                                                                            |
| L18 §8   | Fire to queued ≤10 ms. Webhook ≤50 ms p95 at 256 KiB, refusal ≤2 ms. Emit ≤0.2 ms. Consumer lag ≤1 s at 100 events/s. `automations.list` with 500 rows ≤60 ms. Integration delivery ≤30 ms p95. Sync of 1,000 host runs ≤5 s. |
| L19 §8   | Routing ≤5 ms, block update ≤100 ms, `workers.list` ≤20 ms.                                                                                                                                                                   |
| L25 §8   | `search.query` ≤50 ms p95 with 10,000 tasks in the index. `inbox.list` ≤15 ms. Event to OS notification ≤500 ms. Badge ≤100 ms after the count changes.                                                                       |
| Idle     | One timer with no due work, no poll for a source without a trigger or link, and no timer while every automation is paused.                                                                                                    |

### 5.2 Exit gate

The [exit record](m7-reports/exit.md) has the evidence of each item.

- [x] Publish the 0.8.0 inventory, migrations, ADRs and public port changes with
      the affected L-docs, reconciliation entries and architecture updates.
- [x] Account for all 207 assignments, retests and ten verification references.
      List partial evidence, platform skips and missing producers separately.
- [x] Prove production routes and both contract legs, including typed failures and
      the absence of accidental stubs. Recount 31/32 and legacy calls.
- [x] Exercise the listener, scheduler, fake vendors, bridges, forge and the
      composed scenarios above. Publish budget results.
- [x] Close findings with regression evidence and severity counts by round.
- [x] Record serial `pnpm check`, `pnpm format:check`, `pnpm build`,
      `pnpm test:contract:real`, `pnpm e2e -- --trace off` and Electron smoke
      (`xvfb-run -a pnpm e2e:electron` on Linux). Include coverage and conflict checks.
- [x] Verify Linux, macOS, Windows and contract jobs at the cited revision, including
      S4 to S6, notifications and badge. Investigate failures under load and rerun
      the affected matrix.
- [x] Update the [handoff](handoff.md), checklist and [phase plan](logic-phase.pt-BR.md)
      from measured evidence. Record closure only when all gates pass.

### 5.3 Retests and later producers

Retests with the live producer. They are not new identifiers.

| Owner | Repeat in M7                                                                                                             |
| ----- | ------------------------------------------------------------------------------------------------------------------------ |
| C1    | L05 AC 23 with two runtimes in one channel. L09 AC 52, the reassigned worker.                                            |
| T2    | S5 through `code.assignIssue`. The headless refusal in the [contract matrix](m6-contract-evidence.md) becomes a success. |
| E2    | L16 AC 21 and 37, L15 AC 5 and L20 AC 37 with real subscriptions.                                                        |
| N2    | L25 AC 38 with a real drop. L16 AC 16.                                                                                   |
| B3    | L06 AC 54 and 59, L09 AC 25, 56, 57, 61, 76 and 77, L05 AC 39, L10 AC 33, L16 AC 33 and 35.                              |
| R3    | L05 AC 26, L09 AC 52, the routine part, and L09 AC 62.                                                                   |

| Later owner    | Remaining integration proof                                                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M8             | `usage.costOf` and `usage.agentStats` as procedures over the M7 readers. Repeat L10 AC 13, L18 AC 22 and L19 AC 12. Row 19 of L30 §5.9.                                           |
| M9             | Computer use inside unattended runs, bridges and workers.                                                                                                                         |
| M10            | `host_installs`, take-over, deferred calls, home services, relay ingress, paired devices, `RemotePush.push` and L25 AC 31 and 32. Repeat the 21 criteria of H4, L18 AC 51 and 69. |
| M11            | Wake entries and notifications in signed builds, Focus modes, badge overlay on Windows and full-load budgets.                                                                     |
| Owner accounts | Linear, Jira, GitHub, Gmail, Telegram, Discord and WhatsApp with real credentials, and one recorded signed delivery per vendor.                                                   |
