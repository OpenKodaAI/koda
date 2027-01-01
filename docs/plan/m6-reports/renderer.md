# M6 renderer evidence

## Store ownership

The [L30 store table](../../spec/logic/L30-renderer-data-layer.md#59-store-table-all-32-zustand-files)
accounts for 27 of 32 rows. Fourteen hold only UI state or device preferences.
The Core supplies domain data to thirteen more. Five still need their producers.

| Owner                    | Rows                                            | Count |
| ------------------------ | ----------------------------------------------- | ----: |
| UI or device             | 1, 2, 3, 4, 5, 6, 7, 12, 20, 22, 23, 26, 30, 31 |    14 |
| Core or mixed through M5 | 8, 9, 10, 13, 17, 18, 21, 24, 28, 32            |    10 |
| Core or mixed in M6      | 14, 15, 29                                      |     3 |
| M7                       | 11, 16, 25, 27                                  |     4 |
| M8                       | 19                                              |     1 |

- Row 14 keeps [view options, drafts and checkout selection](../../../src/renderer/src/features/code/store/changes-store.ts).
  The [worktree tests](../../../src/renderer/src/features/code/changes/worktree-actions.test.tsx)
  exercise actions on the selected checkout.
- Row 15 keeps a [preferred merge method](../../../src/renderer/src/features/code/store/review-store.ts).
  The [issue drawer](../../../src/renderer/src/features/code/issues/IssueDrawer.tsx)
  loads the current issue separately. Work import and issue links require M7.
- Row 29 [selects editable fields](../../../src/renderer/src/shared/git-profiles/store.ts).
  The [query tests](../../../src/renderer/src/services/code.test.ts) cover profile
  information, unavailable results, paging and identity mapping. The
  [project picker](../../../src/renderer/src/features/code/hooks/use-git-profile-picker.test.tsx)
  exercises account and profile selection.

## Calls remaining at `c86d1053987c`

The [source ratchet](../../../src/renderer/src/services/use-resource.ratchet.test.ts)
counts 18 literal occurrences in 16 files. The [example](../../../src/renderer/src/services/use-resource.ts#L13)
accounts for one. There are 17 actual calls to `useResource` in 15 files.

Parse the 1,636 tracked renderer TypeScript and TSX sources
with `ts.createSourceFile`, excluding `*.test.ts` and `*.test.tsx`. Visit every call
expression, allowing for renamed imports. Count a service read when the
callee has two property accesses rooted in the imported `services` identifier.
Inspect other references separately, excluding import and export specifiers.

There are 20 reads across 13 files. None call `services.code`.
The [adapters](../../../src/renderer/src/services/legacy/adapters.ts) route three
calls to Core. The desktop returns an unavailable result for the other
seventeen. The [automation draft](../../../src/renderer/src/features/automations/components/use-agent-skills.ts)
currently falls back to an empty library. Repeat the UI check at M7. These
source counts cannot establish what a user sees after a request fails.

| Service method     | Sites | Delivery                       | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | ----: | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `automations.list` |     2 | M7 automations                 | [use-automations-data.ts:16](../../../src/renderer/src/features/automations/components/use-automations-data.ts#L16), [use-search-data.ts:40](../../../src/renderer/src/features/search/hooks/use-search-data.ts#L40)                                                                                                                                                                                                                                                                                                                                                                         |
| `chat.messages`    |     1 | Core through `messages.list`   | [chat-blocks.tsx:73](../../../src/renderer/src/features/gallery/sections/chat-blocks.tsx#L73)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `inbox.list`       |     4 | M7 inbox                       | [InboxPage.tsx:24](../../../src/renderer/src/features/inbox/components/InboxPage.tsx#L24), [use-search-data.ts:43](../../../src/renderer/src/features/search/hooks/use-search-data.ts#L43), [use-sidebar-data.ts:53](../../../src/renderer/src/features/sidebar/hooks/use-sidebar-data.ts#L53), [use-status-data.ts:44](../../../src/renderer/src/features/statusbar/hooks/use-status-data.ts#L44)                                                                                                                                                                                           |
| `reports.usage`    |     1 | M8 reports                     | [ReportsPage.tsx:40](../../../src/renderer/src/features/reports/components/ReportsPage.tsx#L40)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `session.status`   |     2 | Core through `status.snapshot` | [use-home-data.ts:49](../../../src/renderer/src/features/home/hooks/use-home-data.ts#L49), [AboutSection.tsx:19](../../../src/renderer/src/features/settings/sections/AboutSection.tsx#L19)                                                                                                                                                                                                                                                                                                                                                                                                  |
| `skills.list`      |     1 | M7 automation drafts           | [use-agent-skills.ts:8](../../../src/renderer/src/features/automations/components/use-agent-skills.ts#L8)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `tasks.get`        |     1 | M7 task detail                 | [TaskCard.tsx:19](../../../src/renderer/src/features/chat/components/blocks/entities/TaskCard.tsx#L19)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tasks.list`       |     6 | M7 task lists                  | [AgentHomePanel.tsx:34](../../../src/renderer/src/features/agents/home/AgentHomePanel.tsx#L34), [use-home-data.ts:50](../../../src/renderer/src/features/home/hooks/use-home-data.ts#L50), [use-search-data.ts:39](../../../src/renderer/src/features/search/hooks/use-search-data.ts#L39), [use-sidebar-data.ts:54](../../../src/renderer/src/features/sidebar/hooks/use-sidebar-data.ts#L54), [use-status-data.ts:43](../../../src/renderer/src/features/statusbar/hooks/use-status-data.ts#L43), [use-task-data.ts:9](../../../src/renderer/src/features/tasks/store/use-task-data.ts#L9) |
| `tasks.workflow`   |     2 | M7 workflow                    | [use-home-data.ts:51](../../../src/renderer/src/features/home/hooks/use-home-data.ts#L51), [use-task-data.ts:11](../../../src/renderer/src/features/tasks/store/use-task-data.ts#L11)                                                                                                                                                                                                                                                                                                                                                                                                        |
