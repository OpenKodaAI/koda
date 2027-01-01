# M7 adversarial review

Two rounds. Six readers examined `a2966aee`, the first revision with every M7 package. Two other
readers then examined the corrections and what they touch, up to `913ee696`. Round one reported
**40 findings**: 1 blocker, 16 major and 23 minor. Round two reported **7**: no blocker, 4 major and
3 minor. Another 11 defects appeared while the corrections were made and tested. Everything in the
tables is corrected. Round three only verifies blockers, and round two left none.

| Review area                      | Blocker | Major | Minor |
| -------------------------------- | ------: | ----: | ----: |
| Starts and provenance            |       0 |     3 |     3 |
| Listener and chat bridges        |       0 |     3 |     4 |
| Task sources and outbox          |       1 |     3 |     4 |
| Schedules, workflow and recovery |       0 |     2 |     4 |
| Inbox, notifications and search  |       0 |     3 |     5 |
| Client and contract              |       0 |     2 |     3 |
| Round one                        |       1 |    16 |    23 |
| Round two                        |       0 |     4 |     3 |
| Found while correcting           |       0 |     6 |     5 |

Each correction has a regression, written to fail for the reported reason. The decision numbers refer to
the [decision log](../spec/logic/RECONCILIATION.md). The gaps in the numbering are candidates that
their reader dropped.

## Round one

### Starts and provenance

| ID           | Failure before correction                                                                     | Correction and case                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 7A-1 · major | Events that neither side fired during a hand-over between a host and this computer were lost. | `9054598b` · R4642 · [`m7-host-gap.test.ts`](../../src/core/api/compose/m7-host-gap.test.ts)                    |
| 7A-2 · major | "Run now" and the test of an installed automation skipped the kill switch of this computer.   | `ed724431` · R4640 · [`schedule.test.ts`](../../src/core/work/automations/schedule.test.ts)                     |
| 7A-4 · major | A routine written by the user could not delegate to the agent that its prompt names.          | `692f4124` · L18 §5.8 · [`m7-routine-delegate.test.ts`](../../src/core/api/compose/m7-routine-delegate.test.ts) |
| 7A-5 · minor | An event of an earlier stay on a host could fire here after a second install.                 | `9054598b` · R4642 · [`intake.test.ts`](../../src/core/work/hosts/intake.test.ts)                               |
| 7A-6 · minor | A run in the queue started after its automation was paused.                                   | `ed724431` · R4640 · [`schedule.test.ts`](../../src/core/work/automations/schedule.test.ts)                     |
| 7A-7 · minor | Under the kill switch a comment or a move was refused as a whole, so the text was lost.       | `b0420bc6` · R4641 · [`m7-task-routing.test.ts`](../../src/core/api/compose/m7-task-routing.test.ts)            |

### Listener and chat bridges

| ID           | Failure before correction                                                                     | Correction and case                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 7B-1 · major | A captured `koda` delivery started more runs when it was sent again with another delivery id. | `6b879ff2` · R4643 · [`hooks.test.ts`](../../src/core/work/automations/hooks.test.ts)                      |
| 7B-2 · major | An owner pairing code typed into a group stayed valid for everybody who could read it.        | `d4e924e4` · R4645 · [`places.test.ts`](../../src/core/work/bridges/places.test.ts)                        |
| 7B-3 · major | After the conversation of a chat was deleted, every later message of that sender was lost.    | `6823a4a6` · R4700 · [`m7-bridge-refusals.test.ts`](../../src/core/api/compose/m7-bridge-refusals.test.ts) |
| 7B-4 · minor | One failed bind stopped the listener until the Core restarted.                                | `548b0d58` · R4701 · [`listener.test.ts`](../../src/core/work/listener/listener.test.ts)                   |
| 7B-5 · minor | While a vendor asked an account to wait, Koda still sent its own notices.                     | `d4e924e4` · R4310 · [`m7-bridge-refusals.test.ts`](../../src/core/api/compose/m7-bridge-refusals.test.ts) |
| 7B-7 · minor | A sender that offers `h2c` got the 404 of an unknown address.                                 | `548b0d58` · R4701 · [`loopback-http.test.ts`](../../src/core/provider-net/loopback-http.test.ts)          |
| 7B-8 · minor | A webhook stayed at the vendor for good when the vendor did not confirm its removal.          | `76351e2d` · R4644 · [`m7-event-github.test.ts`](../../src/core/api/compose/m7-event-github.test.ts)       |

### Task sources and outbox

| ID                 | Failure before correction                                                                          | Correction and case                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 7C-1 · **blocker** | Text that a tainted run wrote on a one-way link left without a hold after two-way was turned on.   | `521d0f2b` · R4702 · [`holds.test.ts`](../../src/core/work/sources/holds.test.ts)         |
| 7C-2 · major       | A push that ended removed the hold of a newer value of the same field.                             | `521d0f2b` · R4702 · [`holds.test.ts`](../../src/core/work/sources/holds.test.ts)         |
| 7C-4 · major       | After a link was removed and made again, its tasks never synced and could not be imported.         | `521d0f2b` · R4706 · [`attach.test.ts`](../../src/core/work/sources/attach.test.ts)       |
| 7C-7 · major       | A text of the user whose push had expired was replaced by the text of the tracker without a trace. | `521d0f2b` · R4704 · [`agreement.test.ts`](../../src/core/work/sources/agreement.test.ts) |
| 7C-3 · minor       | A waiting assignment was sent after the task no longer had that value.                             | `521d0f2b` · R4707 · [`agreement.test.ts`](../../src/core/work/sources/agreement.test.ts) |
| 7C-5 · minor       | Comments of agents still left after the switch for them was turned off.                            | `521d0f2b` · R4703 · [`holds.test.ts`](../../src/core/work/sources/holds.test.ts)         |
| 7C-6 · minor       | "Assign to me" named the user the account had before its key changed.                              | `521d0f2b` · R4707 · [`agreement.test.ts`](../../src/core/work/sources/agreement.test.ts) |
| 7C-9 · minor       | "Keep theirs" after a newer edit left the edit in the task.                                        | `521d0f2b` · R4704 · [`agreement.test.ts`](../../src/core/work/sources/agreement.test.ts) |

### Schedules, workflow and recovery

| ID           | Failure before correction                                                            | Correction and case                                                                                     |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 7D-1 · major | A schedule that changed its zone lost the occurrence that was shown as the next one. | `3f031b0a` · R4708 · [`schedule.test.ts`](../../src/core/work/automations/schedule.test.ts)             |
| 7D-2 · major | After a restore, a task kept the run that was live in the backup for ever.           | `34ad1979` · R4709 · [`m7-restore-tasks.test.ts`](../../src/core/api/compose/m7-restore-tasks.test.ts)  |
| 7D-4 · minor | A clock that had been ahead silenced every schedule until the real time caught up.   | `3f031b0a` · R4710 · [`schedule-clock.test.ts`](../../src/core/work/automations/schedule-clock.test.ts) |
| 7D-5 · minor | A projection whose first rebuild failed was never built.                             | `d4601a01` · R4713 · [`event-consumers.test.ts`](../../src/core/db/event-consumers.test.ts)             |
| 7D-6 · minor | One schedule that cannot be read broke the list of the next runs.                    | `3f031b0a` · R4711 · [`schedule.test.ts`](../../src/core/work/automations/schedule.test.ts)             |
| 7D-7 · minor | The precheck command ran again every 30 seconds while its conversation was busy.     | `3f031b0a` · R4712 · [`runs.test.ts`](../../src/core/work/automations/runs.test.ts)                     |

### Inbox, notifications and search

| ID           | Failure before correction                                                                   | Correction and case                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 7E-1 · major | Retry in the inbox rewound the conversation to its first failure.                           | `61e9914c` · R4715 · [`actions.test.ts`](../../src/core/inbox/actions.test.ts)                           |
| 7E-4 · major | News that joined an unread item was lost, because the item kept its first title and target. | `61e9914c` · R4714 · [`coalesce.test.ts`](../../src/core/inbox/coalesce.test.ts)                         |
| 7E-6 · major | After a restore, questions of cancelled work stayed unread and could not be marked.         | `61e9914c` · R4718 · [`inbox-life.test.ts`](../../src/core/api/compose/inbox-life.test.ts)               |
| 7E-2 · minor | An expired question kept its actions after it was asked again.                              | `61e9914c` · R4716 · [`actions.test.ts`](../../src/core/inbox/actions.test.ts)                           |
| 7E-3 · minor | A hold that ended before the inbox read it left an unread item.                             | `61e9914c` · R4717 · [`inbox-life.test.ts`](../../src/core/api/compose/inbox-life.test.ts)               |
| 7E-5 · minor | The promised retention of the inbox did not exist.                                          | `61e9914c` · R4714 · [`coalesce.test.ts`](../../src/core/inbox/coalesce.test.ts)                         |
| 7E-7 · minor | Deleting an automation left an unread item with a link to nothing.                          | `61e9914c` · R4719 · [`content-lifecycle.test.ts`](../../src/core/api/compose/content-lifecycle.test.ts) |
| 7E-8 · minor | Two words of a title in another order found nothing.                                        | `73636f14` · R4720 · [`title-match.test.ts`](../../src/core/search/title-match.test.ts)                  |

### Client and contract

| ID           | Failure before correction                                                                        | Correction and case                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 7F-1 · major | Links in a task description did nothing, and a relative one replaced the app with an error page. | `20d55e06` · R4725 · [`TaskDescription.test.tsx`](../../src/renderer/src/features/tasks/components/TaskDescription.test.tsx) |
| 7F-2 · major | The automation editor threw away what was typed during a save.                                   | `439da598` · R4728 · [`Editing.test.tsx`](../../src/renderer/src/features/automations/Editing.test.tsx)                      |
| 7F-3 · minor | A cancelled pointer moved the card, which can start a run.                                       | `e8d7bab4` · R4726 · [`use-board-drag.test.tsx`](../../src/renderer/src/features/tasks/components/use-board-drag.test.tsx)   |
| 7F-4 · minor | "Mark all as read" was enabled and did nothing when only decisions were unread.                  | `75ffcfd1` · R4727 · [`inbox-view.test.ts`](../../src/renderer/src/features/inbox/lib/inbox-view.test.ts)                    |
| 7F-5 · minor | A change to one field of a trigger replaced what another window had saved.                       | `439da598` · R4728 · [`rebase.test.ts`](../../src/renderer/src/features/automations/lib/rebase.test.ts)                      |

## Round two

Five of the 7 findings come from corrections of round one.

| ID           | Failure before correction                                                                                                                       | Correction and case                                                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 7G-1 · major | After a wait that a vendor asked for, a chat reply could stay in the queue. From the correction of 7B-5.                                        | `63d529d2` · R4737 · [`m7-bridge-refusals.test.ts`](../../src/core/api/compose/m7-bridge-refusals.test.ts)                        |
| 7G-2 · major | A start with a clock years behind made the next one run and report occurrences from before the automation existed. From the correction of 7D-4. | `4d959c13`, `50bea39d` · R4738 · [`schedule-clock.test.ts`](../../src/core/work/automations/schedule-clock.test.ts)               |
| 7G-3 · major | A restore started a run for a comment that waited behind the run of another agent. From the correction of 7D-2.                                 | `afdd157e` · R4739 · [`m7-restore-tasks.test.ts`](../../src/core/api/compose/m7-restore-tasks.test.ts)                            |
| 7H-1 · major | Each start marked the review of changed MCP tools as read. From the correction of 7E-6.                                                         | `701ec74b` · R4741 · [`needs-you.test.ts`](../../src/core/inbox/needs-you/needs-you.test.ts)                                      |
| 7G-4 · minor | On Windows a link in the place of `AGENTS.md` was followed.                                                                                     | `fc61a0d2` · R4740 · [`runner-plain-file.test.ts`](../../src/core/api/compose/runner-plain-file.test.ts)                          |
| 7H-2 · minor | The new retention deleted nothing while one question waited. From the correction of 7E-5.                                                       | `df9ab166` · R4742 · [`coalesce.test.ts`](../../src/core/inbox/coalesce.test.ts)                                                  |
| 7H-3 · minor | A label that names another host without a scheme was not reviewed before it opened.                                                             | `1e414322` · R4743 · [`MarkdownLink.test.tsx`](../../src/renderer/src/features/chat/components/blocks/text/MarkdownLink.test.tsx) |

## Found while correcting

| ID            | Failure before correction                                                                                         | Correction and case                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7X-1 · major  | Twelve events that L25 maps to an inbox item had no producer.                                                     | `2b2ac957` · R4722 · [`m7-inbox-upkeep.test.ts`](../../src/core/api/compose/m7-inbox-upkeep.test.ts)                                                                      |
| 7X-2 · major  | A native run was not told its folder, its branch or the text of `AGENTS.md`.                                      | `5d5e0bb0` · R4736 · [`m6-project-context.test.ts`](../../src/core/api/compose/m6-project-context.test.ts)                                                                |
| 7X-3 · major  | A change of the global shortcut of the kill switch had no effect.                                                 | `4ac8bb68` · R4732 · [`global-shortcuts.test.ts`](../../src/core/settings/global-shortcuts.test.ts)                                                                       |
| 7X-4 · major  | An answer that a change had overtaken could stay on the screen as an old list.                                    | `e4d940c1` · R4745 · [`query-cache.test.ts`](../../src/renderer/src/services/data/query-cache.test.ts)                                                                    |
| 7X-5 · major  | An imported issue was overdue during its whole due day, and three places read the day in three zones.             | `43d41bef` · R4746 · [`due.test.tsx`](../../src/renderer/src/features/tasks/components/due.test.tsx)                                                                      |
| 7X-6 · major  | A failed run could not be retried in a queue that its failure had paused.                                         | `b1558768` · R4660 · [`messages.test.ts`](../../src/core/engine/messages/messages.test.ts)                                                                                |
| 7X-7 · minor  | Forms sent a command twice or lost text while a command was on its way.                                           | `03003569`, `0e8996ac`, `48f15651` · R4729, R4744, R4747 · [`Forms.test.tsx`](../../src/renderer/src/features/tasks/Forms.test.tsx)                                       |
| 7X-8 · minor  | The counts of the rail, and a new channel that was closed early, were wrong.                                      | `f021b99e` · R4733 · [`SidebarRail.test.tsx`](../../src/renderer/src/features/sidebar/components/SidebarRail.test.tsx)                                                    |
| 7X-9 · minor  | `storage.disk_low` and `agent.output_dir_unavailable` were specified and never written.                           | `e3170d65`, `5a2e72dc` · R4724 · [`storage.test.ts`](../../src/core/storage/storage.test.ts), [`output-folder.test.ts`](../../src/core/api/compose/output-folder.test.ts) |
| 7X-10 · minor | Retry was offered for a session that was closed, and a comment of the author ended the item of requested changes. | `58f688ee` · R4748 · [`inbox-life.test.ts`](../../src/core/api/compose/inbox-life.test.ts)                                                                                |
| 7X-11 · minor | Two items said that one account had expired.                                                                      | `1600e0bc` · R4722 · L13 AC 18                                                                                                                                            |

## Limits

- No reader used a vendor account, a real chat service, macOS or Windows. The listener, the vendors
  and the hosts were local peers.
- A computer that ran for more than a day with a late clock, and was then restarted, still reports
  the week it takes as missed (R4738).
- The review of a link compares a closed list of address endings. A rare ending, or a bare host in
  the middle of a sentence, opens without it (R4743).
- A `github` delivery under another id is recognised only while its event is stored.
- The settings for the date format, the time format and the time zone reach the due dates and the
  schedules, not yet the other times on the screens. M11 owns that gap of L26 §5.5.
- A projection that cannot be built is tried again with each new event, without a growing pause.
