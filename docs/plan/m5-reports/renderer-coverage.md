# Renderer at the M5 boundary

## Store ownership

The [store table](../../spec/logic/L30-renderer-data-layer.md#59-store-table-all-32-zustand-files)
classifies each row once. The total is 24 of 32. The [integration store](../../../src/renderer/src/features/integrations/store.ts)
holds transient view state. Its [tests](../../../src/renderer/src/features/integrations/store.test.ts)
check that shape and the identity selected during reconnect. The
[service layer](../../../src/renderer/src/services/integrations.ts) reads the
catalogue and server pages through the contract. It checks for a stale detail
before admitting a draft. [Query tests](../../../src/renderer/src/services/integrations.test.ts)
and the [desktop scenario](../../../e2e/electron/mcp-management.electron.ts)
exercise those boundaries.

| Ownership               | Rows                                            | Count |
| ----------------------- | ----------------------------------------------- | ----- |
| UI or device            | 1, 2, 3, 4, 5, 6, 7, 12, 20, 22, 23, 26, 30, 31 | 14    |
| Core or mixed, migrated | 8, 9, 10, 13, 17, 18, 21, 24, 28, 32            | 10    |
| M6                      | 14, 15, 29                                      | 3     |
| M7                      | 11, 16, 25, 27                                  | 4     |
| M8                      | 19                                              | 1     |

## Read sites

At `c7819362`, the [ratchet](../../../src/renderer/src/services/use-resource.ratchet.test.ts)
counts 44 literal occurrences across 35 files, down from 50 in 39 at M4.
A TypeScript traversal of 1,542 tracked renderer TS and TSX files excluding
`*.test.ts` and `*.test.tsx` found 43 calls in 34 files. The extra text
is the example in [use-resource.ts](../../../src/renderer/src/services/use-resource.ts).
The two counts answer different questions. Some hooks run several methods.
Others call the Core directly.

For a separate census, parse each file with `ts.createSourceFile` and visit
all children. Include named import aliases. Match a call whose callee has two
property accesses rooted in the imported `services` identifier. Check all
other references to the identifier except import and export specifiers.
The only remaining reference is its declaration. There are 55 such calls
in 34 files. None use `integrations` or `mcp`. ID conversion helpers still
resolve links and selected agents. They do not fetch records.

| Calls                                | Sites | Delivery                        |
| ------------------------------------ | ----: | ------------------------------- |
| `code.*` excluding hosts             |    32 | M6                              |
| `code.hosts`                         |     3 | M10                             |
| `tasks.*`                            |     9 | M7                              |
| `inbox.list`                         |     4 | M7                              |
| `automations.list`                   |     2 | M7                              |
| `skills.list` in the automation form |     1 | M7                              |
| `reports.usage`                      |     1 | M8                              |
| `chat.messages` and `session.status` |     3 | Already routed through the Core |

The [adapter](../../../src/renderer/src/services/legacy/adapters.ts) maps the last
three to `messages.list` or `status.snapshot`. Other legacy methods reject
with a dedicated unavailable marker on desktop and PWA. The
[adapter tests](../../../src/renderer/src/services/legacy/legacy.test.ts)
exercise the distinction for task lists, chat and status. Some callers handle
an unavailable secondary source with an empty list, including
[skills in automations](../../../src/renderer/src/features/automations/components/use-agent-skills.ts).
This census cannot prove every rendered fallback. Check each remaining screen
with the corresponding producer and repeat the census at release.
