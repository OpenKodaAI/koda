# M7 team brief

Read the [work breakdown](m7-work-breakdown.md), the [handoff](handoff.md) and the
decisions R4100–R4134 of the [reconciliation log](../spec/logic/RECONCILIATION.md) that name your
area, with their [evidence](m7-spec-findings.md). Keep the 207 uncovered criteria and the
retests of §5.3 in separate ledgers. The planning base is `ce3e3428`. Wave 1 starts at the freeze
commit `ae792a3b`, with contract 0.8.0, twelve migrations, 36 events, 73 errors, the ports of
§2.4 and the fixtures. Later waves start from the recorded green integration
revision for that wave. All work in one wave uses the same commit.

## Boundaries

The coordinator owns the shared contracts, schemas, migrations, root router, transport, central
composition, storage registries, the engine run-start port, build and dependency declarations,
shared fixtures and the evidence index. Request changes before consuming a missing capability. No
implementation imports from the private path of another module. Export only the constructors, types
and lifecycle operations the next consumer needs. Files stay under about 250 lines.

M7 adds no dependency. Take time from `kernel/clock`, ids from `kernel/ids`, sockets from the
guarded network ports, processes from Workspace and secrets from L03 references. Emit message keys
and parameters. Validate every body, frame and vendor answer with Zod before use. An unknown value
stays unknown.

Five rules hold for every owner:

1. **One way to start a run.** Call `startWorkRun` inside your transaction with every provenance
   field set. Never insert into `runs` and never adjust taint afterwards.
2. **Provenance only tightens.** Taint stays, the cap narrows and the depth grows. A user edit does
   not clear them.
3. **Text from outside is data.** Payloads, issues, chat messages and results of tainted runs enter
   delimited and taint the session. Only `payloadIsRequest`, set at the desktop, makes one a
   request.
4. **State first, effect second.** Commit the row that identifies an occurrence, delivery or push
   before the side effect. After an uncertain answer, read before writing again.
5. **Refuse without a trace of the content.** No body, message text or secret in an event, log,
   error or receipt.

A path is advertised only when its service is connected. Its procedure, projection, errors, topics,
access policy and mock handler form one review unit. R, A and L follow L01 §3.2, and a device never
widens its own authority.

## Wave 1. Boards, schedules and channels

All three can start at the freeze. Merge T1, C1, then A1.

| Owner          | Files and boundary                                                                                                                                                                                                                             | Primary cases                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| T1 tasks       | `core/work/board/` exports `createTaskBoard` with tasks, workflow, filters, rank, history and the `task-rules` consumer. Task tools read and write through it. No run start, no vendor.                                                        | L17 1–9, 17–19, 23.                                      |
| A1 automations | `core/work/automations/` exports `createAutomations` with definitions, scheduler, run ledger, precheck and delivery to a destination. `core/work/listener/` exports `ListenerRoutes`. No vendor scheme beyond `koda`, `standard` and `github`. | L18 1–14, 16, 17, 19, 20, 24–28, 30, 52, 71, 73, 75, 78. |
| C1 channels    | `core/engine/channels/` exports `createChannels` with members, router, requests, workers and their tools. For this wave C1 alone edits `engine/queue/send.ts`, `engine/scheduler/` and `engine/conversations/`.                                | L06 72, L09 24, 49, L19 1–26, 30.                        |

- Left by the freeze to its owner: a link target that is not a web address or an app route
  (`tasks.bad_link`) and the limit of 20 tasks for each run (T1), the access loader of
  `automations.setEnabled` (A1), the limit of five routine writes (R3), the access loader of
  `tasks.resolveConflict` (S3) and the `available` check that shows channel tools only in a channel
  (C1). Without a loader the access check refuses, so a missing one is visible.
- T1: allocate a key and a rank in the writing transaction. Rules read stored events after a cursor
  and store `via` with a dedup key. Provenance has one function. Give T2 a hook for assignment and
  state changes instead of a run call. Compare filters with the renderer's `filterTasks` on
  generated cases.
- A1: the cron parser and zone math are pure files with property tests over DST. The occurrence row
  is the lock. Count only running time against the limit. The precheck runs through Workspace with
  an allow-listed environment and no shell. Keep refusals cheap and count the bytes read. The fake
  main bridge proves wake calls. N2 owns the real ones. Adopt the imported routines in an idempotent
  start step and prove that a second start and a crash inside it add nothing (R4120).
- C1: `channels.create` writes conversation and members together. A mention adds a member only for a
  user or paired device. Lend a slot along the ancestor chain and return it once. A worker never
  holds more authority than its caller and its agent. Keep session, queue and hold semantics of L06
  for conversations with one agent, and rerun their suites.

## Wave 2. Work that reacts

E2 can start when A1 is merged, T2 when T1 and C1 are. N2 depends only on event names, so it may
start first. Merge E2, T2, then N2.

| Owner            | Files and boundary                                                                                                                                                                                                                     | Primary cases                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| T2 task runs     | `core/work/task-runs/` for start, stop, routing, handoff and outcomes. `core/work/development/` for branches, pulls, checks and suggestions. One composition adapter for `IssueImport` (R4129).                                        | L09 38, 66, 73, L10 13, L17 10–16, 20–22, 24–29, 31–34, 52, 54, 63. |
| E2 event intake  | `core/work/intake/` for polls, subscriptions, diffing, dedup, streams and `vendor_writes`. `core/integrations/events/` for account sources. For this wave E2 alone edits `core/forge/events.ts`. Registers `/events/` on the listener. | L16 40, L18 15, 45–51, 57, 64, 68, 74, 77, 80.                      |
| N2 notifications | `core/notifications/` for presence, decision and log. `core/inbox/`, `core/search/` and new `src/main/` files for notification, badge, idle time and wake.                                                                             | L01 28, L25 1, 11, 12, 15, 16, 28–30, 33–35.                        |

- T2: a person's start is their consent. The routing run only assigns the task it routes. Stop, take
  over, archive and reassign settle the old run before the new one starts. Prove S5 through the real
  router with a temporary repository and the fake forge.
- E2: one poll and one subscription per resource, whoever asks. Store the item, the key and the
  event together. Verify the raw bytes. A preset without a recorded vendor vector polls. The first
  poll stores a cursor and fires nothing. `integration.event_received` carries a blob reference
  only.
- N2: `push:` rows come from `HeldPushSource`, not from counting events. Build against a fixture and
  leave the real source to S3. An expected denial from the system is a state, not an error. Send
  keys to main and translate there. Leave escalation behind an absent port (R4133).

## Wave 3. Trackers, chats and routines

Merge R3, S3, then B3.

| Owner       | Files and boundary                                                                                                                                                                                 | Primary cases                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| S3 sources  | `core/work/sources/` exports `TaskSync` and `HeldPushSource` with Linear and Jira mapping, links, the inbound merge and the outbox.                                                                | L17 30, 35–47, 49–51, 53, 55–57, 59–62, 64–69.                      |
| B3 bridges  | `core/work/bridges/` exports `createBridges` with pairing, limits, transports and replies. For this wave B3 alone edits `engine/sessions/external.ts`, `delivery-input.ts` and `group-context.ts`. | L16 32, L18 29, 59–62, 76, 79, 81.                                  |
| R3 routines | `core/work/routines/` for the tools, provenance and handoff notes. Hooks in `core/agents/` and the restore and import steps in `core/storage/`.                                                    | L06 63, L09 39, 60, L10 7, 8, L18 18, 21–23, 31–37, 56, 65, 69, 72. |

- S3: hold text a tainted run wrote until the user approves that exact value. Keep one open row per
  field, except while the first is sending. Check the target against the link before every write.
  Never overwrite a newer upstream value. Exercise a dropped answer for state, title and comment.
- B3: key by account, chat and sender. A group shows the newest 20 messages as untrusted context.
  The five drop reasons are results, not exceptions (R4125). Reply only in the chat and to the
  sender of the delivery. Fake peers cover reconnect, resume, rate limits and split messages.
- R3: an agent writes only its own routines. An event or webhook trigger it writes stays paused
  until the user confirms it at the desktop. Restore produces no catch-up run. Unarchive re-enables
  exactly what the archive paused. Adopted imports stay paused (R4120).

## Wave 4. Hosts and the client

| Owner        | Files and boundary                                                                                                                                                                                                        | Primary cases                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| H4 host seam | `core/work/hosts/` over `HostSeam`, with small hooks in intake, automations and channels agreed with the coordinator. The fake autonomous host stays in `test/fixtures/`.                                                 | L17 48, 58, L18 38–44, 53–55, 58, 63, 66, 67, 70, L19 27–29, 31. |
| P4 renderer  | `features/tasks`, `features/automations`, `features/inbox`, `features/search`, `features/sidebar`, `features/home`, the channel parts of `features/chat`, the settings and integration drawers and `services/mock-core/`. | L30 §5.9 rows 11, 16, 25 and 27, no primary criterion            |

- H4: at any moment one side fires an occurrence. A pause wins over an install. A host report
  without an install row stores nothing. Production answers `automation.host_not_autonomous` until
  M10.
- P4: replace simulated results with observations. Remove the local run simulation, `applyTrigger`
  and `readMockTasks`. Keep drafts, filters, layout and selection local. Show billed and
  API-equivalent cost apart and unknown as unknown. Cover both languages, keyboard use, both themes
  and a refused command. Lower the `useResource` ratchet from 18 to seven.

## Evidence

Use the shared queue for one heavy command at a time. Limit local tests to four workers. Run real
contracts, Electron and performance measurements with one worker. Keep egress blocked. Never use a
real account, a real webhook address or an elevation prompt in a test.

Write one title per criterion with chapter and number. Test the positive case and the closest
failure before handing off a slice. For each new start path, kill the Core between commit and
dispatch. For each outgoing write, drop the answer once. Record the condition of every criterion
whose [ledger row](m7-work-breakdown.md#33-criterion-ledger) names a later milestone or an owner
account.

Include the affected specification text and decision row with each change. Report exact revisions,
command status, pass and skip counts, platform, fixture limits, unverified outcomes and residual
risk. Integrate one checked tree at a time. Follow §5 of the work breakdown for review, platform
evidence and the exit gate.
