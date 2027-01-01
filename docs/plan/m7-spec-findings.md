# M7 — Spec findings

Contradictions, gaps and ambiguities between L17, L18, L19, L25, the chapters they cite, the
[reconciliation log](../spec/logic/RECONCILIATION.md) and the code at `ce3e3428`. Each one could
make two implementers build different things. All 35 are decided. Finding n is row R(4099 + n) under
`### M7 planning` in the log, the chapters carry the same number at each changed place, and the
[work breakdown](m7-work-breakdown.md) follows them. This file keeps the evidence and the options.

| Class                                                | Findings                                                                            | Takes effect at                           |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------- |
| Changes the contract count, a table or a shared port | F1, F3, F5, F6, F9, F14, F16, F20, F21, F24, F25, F26, F27, F28, F29, F30, F31, F32 | The freeze                                |
| Changes behavior inside one owner's area             | F2, F4, F10, F11, F12, F13, F15, F33, F34, F35                                      | The start of that wave                    |
| Text correction only                                 | F7, F8, F17, F18, F19, F22, F23                                                     | The first commit that touches the chapter |

## Shared ports and storage

### F1. Host criteria need a producer that ships in M10

- **Where.** L18 §5.13 with AC 38–44, 53–55, 58, 63, 66, 67 and 70, L17 AC 48 and 58, L19 AC 27–29
  and 31 are M7 assignments. `host_installs`, `hosts.takeOverAutomation`, `hosts.resolveDeferred`
  and the home services belong to L24b in M10 (L02 §2, R62, R78). Six events M7 consumers name are
  L24b's.
- **Options.** (a) Create `host_installs` in M7. (b) Move the 21 criteria to M10. (c) Build the
  desktop side over a port and prove it with a fake host that has its own database and clock.
- **Decision, R4100.** (c). L18 owns the decisions being tested, and L24b keeps one owner for its
  table. The install commands answer `automation.host_not_autonomous` in production. The six events
  stay out of the catalogue until M10. M10 repeats the 21 criteria with an actual host.

### F5. Consumer cursors live in two places and a missing cursor is ambiguous

- **Where.** L18 §2.5 puts nine cursors in `event_cursors`. L25 §3.4 and the code use `kernel_meta`
  keys `consumer.inbox` and `consumer.needs-you`
  ([consumers.ts](../../src/core/inbox/producers/consumers.ts)) and
  `consumer.activity.cursor` ([activity.ts](../../src/core/agents/live/activity.ts)). L02 §5.10
  empties `event_cursors` in an export, so an imported database starts without any.
- **Options.** (a) Two mechanisms. (b) One table, with a rule per consumer for a missing row.
- **Decision, R4104.** (b). The intake migration moves the keys. A missing cursor starts at the head
  for `triggers`, `task-rules`, `task-sync`, `notifications` and `inbox`, and rebuilds for
  `needs-you`, `search`, `task-dev` and `activity`. Starting at zero would fire old triggers after
  an import. The feed position `search.cursor` is no event position, so it is dropped and the index
  rebuilt once. Add the lowest cursor as a floor to the event trim, which
  [maintenance.ts](../../src/core/storage/maintenance.ts) does not have yet.

### F9. Two ways to create a channel, and one breaks the member table

- **Where.** L19 §3.2 defines `channels.create`. L06 §3.2 and the contract accept
  `conversations.create { kind: 'channel' }`. The Core answers `conversation.kind_unsupported`
  ([service.ts](../../src/core/engine/conversations/service.ts)). Its internal
  [create.ts](../../src/core/engine/conversations/create.ts) can insert a channel and writes no
  `conversation_members` row, although the CLI file path requires one (R3231).
- **Options.** (a) Both paths. (b) `channels.create` only.
- **Decision, R4108.** (b). Keep the refusal in the old path, so the two cannot diverge. Give the
  member row to the channel module in the same transaction as the conversation. `agentIds` and
  `leadAgentId` come from the table. The `channel_work` migration repeats the M6 backfill for leads
  added since.

### F14. Module placement

- **Where.** L17 and L18 say `core/work`. L19 says `core/engine` with tools in `core/tools`. L25
  says `core/notifications`, while the code has `core/inbox`. One `index.ts` for all of L17 and L18
  would be edited by eight owners.
- **Options.** (a) One module with one entry. (b) Ten top-level modules. (c) `core/work/` with one
  public entry per subfolder, as `core/code/git` and `core/code/projects` do.
- **Decision, R4113.** (c). `work/board`, `work/automations`, `work/listener`, `work/task-runs`,
  `work/development`, `work/intake`, `work/sources`, `work/bridges`, `work/routines` and
  `work/hosts`, then `engine/channels` and `notifications`. The inbox stays in `core/inbox`. Record
  it in an ADR and in the chapter headers.

### F16. Late foreign keys on existing columns

- **Where.** L06 §2.1, L20 §2 and L25 §2.4 give `runs.task_id`, `runs.automation_run_id`,
  `worktrees.task_id`, `needs_you.task_id` and `guardrail_rules.automation_id` a target in M7.
  SQLite cannot add a key to a column without rebuilding the table.
- **Options.** (a) Rebuild five tables, `runs` among them. (b) Keep plain references with cleanup by
  the owner.
- **Decision, R4115.** (b). Tasks are never deleted in M7 and an automation deletes its own rules
  and clears its run references in one transaction. New columns get real keys. Add a consistency
  test. [ADR 0135](../adr/0135-code-runtime-storage.md) expected `worktrees.task_id` to get its key
  when the tables land. This decision replaces that sentence.

### F21. No rule says how imported routines become real

- **Where.** R277 and L10 §5.9 promise adoption with fresh ids and local review.
  [import-routines.ts](../../src/core/agents/import-routines.ts) keeps the manifests. Neither L18
  nor L02 names the migration, the trigger defaults or what happens to an invalid manifest.
- **Options.** (a) Adopt lazily when the agent opens. (b) A data migration. (c) A start step of the
  automations module.
- **Decision, R4120.** (c). Migrations are SQL only ([ADR
  0004](../adr/0004-hand-written-migrations.md)), so they cannot parse a schedule, check a zone or
  take an id from the generator. In one transaction the step parses each committed manifest with Zod
  and the cron parser and inserts paused `rtn_` rows. They get `enabled = 0`, reason `import`,
  `author_kind = 'user'`, `overlap = 'skip'` and `missed_policy = 'run-once'`. An unusable trigger
  stays in the import report. The step deletes the manifest it consumed, so a second start finds
  nothing. Import and duplicate write rows directly from then on. Enabling needs the desktop.

### F24. No error for an unknown automation or source

- **Where.** L17 §3 names `tasks.not_found` only. L18 names `automation.subscription_not_found` and
  nothing for an automation or a routine. `taskSources.*` has no code either.
- **Options.** (a) `rpc.not_found`, already catalogued and used by the inbox. (b) New codes.
- **Decision, R4123.** (a), to keep 73 new codes. State it in both chapters. `runNow` on an unknown
  run keeps `automation.run_not_active`.

### F25. Three criteria compare with procedures of a later milestone

- **Where.** L10 AC 13, L18 AC 22 and L19 AC 12 compare with `usage.agentStats` and `usage.costOf`.
  [live.ts](../../src/contracts/rpc/live.ts) assigns both to M8. The usage module has no such reader
  and the agent contract has no `stats`.
- **Options.** (a) Advance the two procedures. (b) Move the criteria. (c) Internal readers now.
- **Decision, R4124.** (c). `UsageReader` in the usage module gives the cost of a run tree, of an
  automation run and an agent's totals from the ledger. M7 exposes `stats.tasksDone` and leaves
  the ledger fields unknown. M8 adds the procedures over the same readers and repeats the three.

### F28. A run cannot carry the provenance M7 needs

- **Where.** L17 §5.13, L18 §5.9, L19 §5.4 and L09 §5.6 fix principal, source, taint, cap and depth
  at the start. [enqueue.ts](../../src/core/engine/queue/enqueue.ts) has no task, automation run,
  chain depth, depth, agent source, cap, start taint or lender.
  [guardrails.ts](../../src/core/api/compose/guardrails.ts) passes null for both caps.
- **Options.** (a) Each owner extends the input. (b) One port frozen before wave 1.
- **Decision, R4127.** (b), named `startWorkRun`, in the caller's transaction, with every field
  required or explicitly null. The start taint is written with the run, not after it. This is the
  largest conflict risk between the owners.

### F29. `EventSource` is half there and has no owner in M7

- **Where.** L20 §3.2 defines `poll`, `ingest`, `registerHook`, `updateHook` and `removeHook`.
  [events.ts](../../src/core/forge/events.ts) has the first three with other signatures. A poll
  returns nothing, ingest takes a normalized object instead of a delivery, and `registerHook` takes
  a secret value. L18 needs the same port for account sources.
- **Options.** (a) L18 calls vendors itself. (b) One port with a forge and an account
  implementation.
- **Decision, R4128.** (b), both by E2, which owns `forge/events.ts` for the wave. Accept a
  `secret://` reference. Map the verified delivery inside the forge. Keep the 10-second visible tick
  apart from the L18 poll interval but on the same rate-limit rows.

### F30. The issue-import port does not match `work.importIssue`

- **Where.** [ports.ts](../../src/core/forge/ports.ts) expects `assign(...)` to return a task and a
  worktree. L17 §3.2 defines `importIssue({ repoId, number, assigneeAgentId?, conversationId? })`,
  which creates no worktree and starts no run. L20 §5.10 orders worktree, session, import, run and
  `issue_links`. `tasks.importIssue` never starts a run and `code.assignIssue` does.
- **Options.** (a) Task code creates worktrees. (b) A composition adapter runs L20's sequence.
- **Decision, R4129.** (b), written by T2 in one file. The run is started by the calling user. A
  failure after the worktree leaves the session and reports it, and a retry finds the import.
  `(repo_id, number)` is unique, so a second assignment of the same issue reassigns the task.

### F31. An imported copy can write to the user's tracker

- **Where.** L02 §5.10 pauses automations and drops subscriptions and pairings. It says nothing
  about `task_source_links`, `task_sync_outbox` or `task_field_holds`. After import and sign-in, L17
  AC 45 resumes the link and drains pending rows. Two installs then push the same issue. A restore
  can resend a comment that was delivered after the backup.
- **Options.** (a) Leave it to the reconnect rules. (b) Sanitize on import and treat rows as
  uncertain on restore.
- **Decision, R4130.** (b). Import pauses each link, clears `two_way`, drops open outbox rows and
  lists the links in the report. Restore moves open rows to the state of a lost answer, so the
  marker or the upstream hash is read before any write.

### F32. Three id prefixes are missing

- **Where.** L00 §4.1 lists `tsl`, `tso` and `evs`. [ids.ts](../../src/contracts/ids.ts) does not.
- **Decision, R4131.** Add them at the freeze. `task_link_suggestions.id` has no prefix in L17 §2.2.
  Use the plain ULID and say so. The same holds for `task_links.id`.

## Contract surface

### F3. Presence has two definitions

- **Where.** L01 §3.6 has a bridge message `presence`. L25 §3.2 has `notifications.setPresence`,
  "main → Core". Main does not call the RPC contract for state it already sends over the bridge.
- **Options.** (a) Bridge only, 93 new procedures and 539 in total. (b) Both over one handler, 94
  and 540.
- **Decision, R4102.** (b). The bridge is the desktop path. The procedure stays `local-only` for the
  dev attach and for tests, where main is absent. A window id is bound to its client.

### F6. Routines have no toggle, run, test or history

- **Where.** L18 §3 defines `create`, `update`, `delete` and `list` for `routines.*` only. The agent
  screen needs enable, run now and history. L18 §2.1 stores both kinds in one table.
- **Options.** (a) Seven more procedures. (b) `automations.*` accepts `rtn_` ids.
- **Decision, R4105.** (b) for `get`, `runs`, `setEnabled`, `duplicate`, `runNow`, `test`,
  `setPrecheck` and the webhook commands. L18 §5.15 already defines `routine_run_now` as
  `automations.runNow` on a routine. `automations.list` never returns one.

### F20. Device scopes disagree or are absent

- **Where.** L24 §5.6 gives "create tasks" to `chat` and "create or edit … tasks" to `manage`. L19
  says every command is R and names no scope. The metadata requires one.
- **Options.** (a) Everything in `manage`. (b) Split by effect.
- **Decision, R4119.** (b). `chat`: create, comment, start and stop a task, run, test and cancel an
  automation, and all channel and worker commands. `manage`: every other R command. `approve`:
  `tasks.resolvePush`.

### F2. Relay ingress has no relay

- **Where.** L18 §5.7.2 and AC 51 depend on the relay of L24 §5.8.1 in M10. The setting
  `automations.relayWebhooks` exists.
- **Decision, R4101.** Prove the re-verification on the desktop with a fake relay. Keep the switch
  disabled with its reason. `reachability` never reports `relay` in M7. M10 repeats the criterion.

### F10. `automations.list` can exceed the frame limit

- **Where.** L18 §3.1 embeds 50 runs in each of up to 200 rows, so 10,000 runs with a summary each.
  L01 §5.10 allows 4 MiB per WebSocket message.
- **Options.** (a) Raise the limit. (b) Bound runs per row. (c) Page by size.
- **Decision, R4109.** (b) and (c). Embed the runs the list draws, at most ten, cap the summary,
  close the page before 512 KiB and leave history to `automations.runs`. Measure in wave 0.

### F13. The test delivery has no result and would run for real

- **Where.** L18 §3.2: "signs a sample body and posts it to the local listener". Step 11 of §4.3
  then queues a normal run with its destination and side effects. No output is defined.
  `automations.test` already runs without a destination.
- **Options.** (a) Let it run. (b) Stop before the filter. (c) Verify and record, start nothing.
- **Decision, R4112.** (c). The Core keeps the test delivery id in memory. The listener runs steps 1
  to 10 and answers without a run. Return `{ status, step?, matched }`. It proves the address,
  signature and filter. Target only the address of the bound socket.

### F33. One delivery switch opens every M7 connector

- **Where.** [catalogue](../../src/core/integrations/catalogue/index.ts) compares each entry with
  one value, `m6` in [composition](../../src/core/api/compose/m5-connections.ts). Setting `m7`
  offers Telegram, Discord, WhatsApp and Webhooks together. B3 lands in wave 3 and A1 in wave 1.
- **Decision, R4132.** Pass a set of ready entries beside the milestone. Each owner adds its entry
  in the commit that connects it. Keep the mock's list equal.

## Behavior

### F4. Inbox links point to screens that do not exist

- **Where.** L25 §5.2 uses `/tasks?task=<tsk>` once and `/tasks/<tsk>` elsewhere. It also uses
  `/integrations/<integration>`, `/settings/tasks` and `/settings/hosts`. The router has
  `/tasks/:taskId`, `/integrations` with a query and `/settings/:section`. L26 §5.2 had no `tasks`
  section in its final list, although L17 §9 puts the sources there. M6 rows already use
  `/integrations?integration=…&account=…` (R1860).
- **Decision, R4103.** `/tasks/<tsk>` always, the query form for integrations, a real
  `/settings/tasks` section in P4 and no `/settings/hosts` link before M10. Test every href the
  inbox can write against the route table.

### F11. Durable effects hang on bus-only events

- **Where.** L17 §5.10.7 and L18 §4.5 react to account removal, reconnection and a changed default.
  [events-m5.ts](../../src/contracts/events-m5.ts) declares `integration.account_removed`,
  `account_reconnected` and `default_changed` as not stored. A crash loses them.
- **Options.** (a) Store them. (b) A port in the removing transaction plus a boot check.
- **Decision, R4110.** (b). `onAccountRemoving` runs inside the removal. Links and subscriptions
  compare their account state at boot and on `sync_jobs` wake-up. The bus event only speeds that up.

### F12. "Recorded vendor vectors" do not exist

- **Where.** L18 AC 47 asks for recorded vectors of six vendors. The research notes contain
  signatures computed here with a zero key and list the vendor vector as unverified.
- **Options.** (a) Accept synthetic vectors. (b) Wait for accounts. (c) Published examples, with
  the gate of §5.5.
- **Decision, R4111.** (c). Prove the algorithm with the vendor's published example, or with a
  synthetic vector marked so. A preset without a vendor vector is not offered for a new subscription
  and polls. Owner accounts record one delivery each. The criterion closes with that condition
  listed.

### F15. Pausing an automation by hand would raise a failure

- **Where.** L25 §5.2 maps every `automation.paused` to a `failed` item. L18 §4.1 also pauses for a
  user toggle, an archive and an import, and §3.4 makes no exception for them.
- **Decision, R4114.** Create the item only for `failures`, `integration`, `secret` and
  `agent-missing`. `user`, `import`, `agent-archived` and `needs-confirmation` create none. An edit
  by an agent already has the notice of `automation.updated`. Re-enabling resolves the item.

### F26. The delivery port cannot express the bridge rules

- **Where.** L18 §5.14 rule 7 and AC 62: a paused agent stores the message and holds the run
  `agent-paused`, an archived one drops it, the kill switch drops it with one notice.
  [external.ts](../../src/core/engine/sessions/external.ts) throws `run.external_session_required`
  for any agent that is not active, throws `guardrail.killed`, and returns only `unpaired` and
  `audience` as drop reasons.
- **Decision, R4125.** Return `dropped` with the five reasons of L18 §2.3 and never throw for an
  expected refusal. Enqueue for a paused agent. The bridge checks rate and pairing first and the
  engine checks status, audience and acknowledgement in the transaction that creates the run.

### F27. External automation runs have the wrong identity

- **Where.** [delivery-input.ts](../../src/core/engine/sessions/delivery-input.ts) accepts only an
  `aut_` id, always keys `aut:<id>` and always uses the principal `webhook:<id>`. L18 §5.8 keys an
  event by `<acc_id>:<thread>`. §5.9 gives an event the principal `system`, Run now the calling user
  and a test `aut:<id>:test`. Routines can have event triggers.
- **Decision, R4126.** The caller passes principal, thread key and an `aut_` or `rtn_` id, built by
  one function of the automation module from the §5.9 table. Keep the format check in the engine.

### F34. Escalation is decided in M7 and delivered in M10

- **Where.** L25 §5.11 is M7 text. AC 32 is an M10 assignment. `RemotePush` belongs to L24.
- **Decision, R4133.** Implement presence and suppression now. Leave the escalation check behind an
  optional port and write no `escalated` row without it. A log row for a push nobody sent would
  be a false record.

### F35. Listener details the chapter leaves open

- **Where.** L18 §3.2 adds `rotateWebhookSecret` without saying whether the old secret still
  verifies. §4.3 and §5.5 do not mention a request from a web page or a protocol upgrade. A page in
  the user's browser can post to a loopback port.
- **Options.** (a) An overlap period for rotation. (b) An immediate end.
- **Decision, R4134.** (b), since rotation often follows a leak. The dialog says the sender must be
  updated. Answer 404 to a request with an `Origin` header or an `Upgrade`, before the rate count.
  The signature already protects the run, so this only removes a probe.

## Text corrections

| Id         | Where                                                                                                   | Correction                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F7, R4106  | L18 §3.1 adds `queued` and `cancelled` to the run union. §4.2 also has `prechecking`.                   | Show `prechecking` to clients as `queued`. Keep it in storage.                                                                                         |
| F8, R4107  | L18 §5.1, L27 and L28 name `croner` 11. It is not in `package.json`.                                    | Own five-field parser over `Intl.DateTimeFormat`, with an ADR. §5.3 needs the nominal local time, which a library that returns instants does not give. |
| F17, R4116 | L17 §3.1 names `contract.invalid_input`.                                                                | The catalogued code is `rpc.invalid_input`.                                                                                                            |
| F18, R4117 | L19 §3.3 says `delegate` `on` and `wait` are for host callers. L08 §5.10 says the desktop ignores them. | Accept and ignore on the desktop. No error.                                                                                                            |
| F19, R4118 | L17 §11 and L25 §11 cite `domain/work.ts`. L18 §11 cites `domain/agent.ts`.                             | The files are `views/work.ts` and `views/agent.ts` in `src/contracts`. New DTOs go to `entities/`.                                                     |
| F22, R4121 | `automation.listener_failed.code` includes `port_moved`, which is no catalogued error.                  | A closed enum in the event, not an error code.                                                                                                         |
| F23, R4122 | `webhook_scheme` on an automation has three values. L18 §5.5 lists many more.                           | Three for `/hooks/`. The long list belongs to `event_subscriptions.scheme`.                                                                            |

## Not contradictions

Checked because they look like conflicts:

- Chain depth 3 for automations (L18 §5.12) and `maxChainDepth` 2 for tasks (L09 §5.6.3) use one
  column with two limits. An event at depth 3 is skipped. A task above depth 2 waits for the user.
- `tasks.counts.needsYou` counts tasks. The badge counts L25 rows. L17 §3.1 says so.
- The kill switch refuses `/hooks/` with 503 and accepts `/events/`. L18 §4.3 defines both.
- A Gmail gap row uses `trigger_ref = 'missed:<missed_to>'` (L18 §2.2), like a schedule.
