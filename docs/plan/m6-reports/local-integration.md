# M6 local integration evidence

Each row identifies the revision containing the checked changes. These runs
overlap. Counts apply to the selected suites, including their controls. The
[merge checks](integration-history.md) and the cross-platform jobs have their
own results.

| Revision   | Scope                                                                          | Passed | Skipped | Worker limit |
| ---------- | ------------------------------------------------------------------------------ | -----: | ------: | -----------: |
| `68dd079b` | Desktop project composition, editor dispatch and reviewed setup arguments      |     34 |       0 |            1 |
| `3788964d` | Active account, form timeout, GitLab push and native operations                |    259 |       1 |            4 |
| `9b001d39` | Git status and commit actions through the desktop caller and the renderer hook |    125 |       2 |            4 |
| `f8b77609` | GitLab review, issue, pipeline and log delivery                                |     86 |       0 |            1 |
| `b4b29c7d` | PostgreSQL policy, transport and account composition                           |     66 |       2 |            1 |
| `b4b29c7d` | Agent on a real TLS database, one selected test                                |      1 |       5 |            1 |
| `b4b29c7d` | Connector on a second real TLS database                                        |      1 |       0 |            1 |
| `4be9a9cf` | Headless Git and reviewed scripts on the bundled terminal host                 |     14 |       0 |            1 |
| `6f2bd932` | Forge assignment availability and public tool catalogue                        |    122 |       0 |            1 |
| `6f2bd932` | Headless and browser contracts, including bundle checks                        |    411 |       1 |            1 |
| `03f14166` | Keyboard and consent flows in the browser                                      |      8 |       0 |            1 |
| `e32c7318` | Code, tasks, legacy reads, transport and forge simulator                       |    216 |       0 |            1 |
| `e32c7318` | Integration and user flows in the browser                                      |     33 |       0 |            1 |

## Git and terminal boundaries

Both SHA-1 and SHA-256 repositories went through project review. The
[desktop tests](../../../src/core/api/compose/m6-code.test.ts) recorded calls
to the OS bridge and a test PTY. Executable files went to the reveal action.
A Markdown file went to the open action. Neither action launched an editor.

The [headless tests](../../../test/contract/m6-real.ts) launched the actual
terminal host through dev attach. A reviewed script exited with code 7.
Replacing the script invalidated its hash. An unapproved retry left the
terminal count unchanged. Approval of the replacement led to an exit code
of 0 and a successful setup state. Before this test, the real contract suite
recorded only refusals for both approval and execution.

The [commit action test](../../../test/fixtures/m6-commit-flow.test.ts) checked
all six actions against Git state. A configured upstream with a missing
tracking ref originally made both formats look published. Reinstating the
ref, reading a pull request from a test peer and removing the ref again
verified both directions of the transition.

## GitLab and native tools

The [desktop GitLab tests](../../../src/core/api/compose/m6-gitlab-project.test.ts)
used an in-memory peer behind the configured account. A stale line produced
no write. The timeline reflected the new thread and its resolution. A log
resumed at a multibyte boundary and at the end. A cursor past the end
requested a resync. Repeating the explanation reused it. A separate run
handled the repair.

The [form tests](../../../src/core/api/compose/m6-native-live.test.ts) covered
approval and disconnection while waiting for input. The
[push tests](../../../src/core/api/compose/m6-native-push-live.test.ts)
checked a reviewed Git operation in both object formats. No live vendor
accounts were used.

## PostgreSQL 15

Each opted-in case ran in an isolated Linux namespace with its own database,
TLS identity and loopback interface. The five tests filtered out of the
agent run ran in the ordinary suite. Both optional tests skipped there
passed in their respective environments.

- The [agent path](../../../src/core/api/compose/m6-postgres.test.ts) returned
  a server-computed result. The 14 refused inputs did not increase the server
  statement count. A write through a function failed. A slow query reached
  the server and timed out. A new query saw an empty table. No pending
  approval or write tool was left for the agent.
- The [connector path](../../../src/core/integrations/postgres/isolated.test.ts)
  checked certificate trust, endpoint identity, read and write roles, rollback,
  cancellation and a single authorized write. A 1,003-row response omitted
  exactly three rows.

These tests use the shared [statement cases](../../../test/fixtures/m6-postgres-statements.ts).
Owner-account smoke remains on the [manual checklist](../../testing/manual-checklist.md).

## Issue assignments and the browser catalogue

The [tool comparison](../../../test/fixtures/tools/fixtures.test.ts) reads
the composed catalogue page by page. The first comparison found 56 tools
in the browser and 74 in the Core. The missing 18 were the forge tools.
The browser now mirrors each public tool description and schema. In the
dual run, the [PWA bundle check](../../../test/contract/renderer-meta.contract.ts)
was skipped because that target is part of M10. Web and desktop were built.

The [browser scenarios](../../../e2e/integrations.spec.ts) use one worker
with retries disabled. They cover CLI notices in two languages, renewal of
database consent after the port changes and an issue assignment before and
after visiting the task board. The assignment links to a worktree and the
matching task. Separate [store tests](../../../src/renderer/src/features/tasks/store/tasks-store.test.ts)
exercise edited fields and repeated changes to the assignee. This proves
the web simulator only. Desktop task creation still depends on M7.
