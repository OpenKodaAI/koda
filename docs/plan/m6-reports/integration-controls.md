# M6 integration controls

The [integration checks](integration-history.md) identify each merged tree.
These targeted observations cover changes made between merges. All account
and provider responses used here are fixtures.

## Feedback on a changing pull request

The [composed GitLab cases](../../../src/core/api/compose/m6-pull-feedback.test.ts)
follow a saved note through cache lookup, file retrieval and submission.
With the earlier implementation, 14 of 16 cases failed. The
[GitHub and Bitbucket cases](../../../src/core/forge/vendors.test.ts)
also failed their two new checks for a changed base. The other four passed.
A test for an extra read before a final GitLab decision failed once when the
review had no separate body. Its control with a body passed.

At `a1389f48`, all 118 related Node tests and 48 renderer tests passed.
The read now uses the active account and records the pull head in the
repository's object format. Rechecking the revision across the file read,
the agent turn and each write stops publication to a changed target.
A confirmed inline comment stays recorded when the next write stops.
The [decision](../../adr/0146-forge-transport.md) records the limit of
a provider that cannot bind a file response to an immutable revision.

## Live project feedback and changes

The [headless case](../../../test/contract/m6-feedback.ts) exercised the
missing-reviewer response and then completed the selected note's run in
its original checkout. The other note stayed pending. A queue receipt alone
would not establish either outcome.

The [desktop case](../../../e2e/electron/code-panel.electron.ts) opened a
SHA-256 worktree, changed one tracked file, switched layouts, and replaced
the text without changing the file size or line counts. It observed the
second edit without reloading and saw the diff disappear on restore. All
three repeats passed on Linux ARM64 in an isolated copy of `ae974802d98a`
with the case added. The test used one worker and no retries.

## Real-Core startup and timeout controls

The initial real contract run with the feedback test had 410 passes, two
timeouts and one skipped case. The same files passed on an unchanged rerun
(412 passed, one skipped). The original machine load alone does not establish
why those two tests took longer.

The [answer](../../../test/contract/m3-answers.contract.ts) and
[history](../../../test/contract/m3-history.contract.ts) cases previously
included a fresh process, onboarding, initial storage and model setup in their
five-second test budget. Replay with the older harness at `7524be4702ac`
measured 1,170 of 1,361 ms and 1,405 of 1,653 ms in setup. Adding 4,100 ms
to startup in the disposable copy reproduced both timeouts. The two mock
controls passed.

With [per-case setup](../../../test/contract/transport.ts), the same simulated
starts took 5,231 and 5,148 ms. Both behaviors completed, and both real
processes closed. A separate control held one tool request open inside the
case. It still failed at the original five-second limit. Its process closed
and the other three cases passed. With no delay, 40 tests passed and the
20 real Cores closed individually.

After the change at `9b7038b04bd0`, 412 tests passed and one skipped on
macOS. Compared with the unchanged rerun, all 449 paths retained the files,
response validations and expected error codes observed on each side. This
includes three test hooks. The mock-only run passed 217 cases and skipped 196. The two forms of the run overlap.

## Storage and the first terminal frame

The [upgrade check](../../../src/core/db/migrations/m6-schema.test.ts)
compares the list of tables against M5 and reads SQLite's strict flag for
each addition. In a disposable copy, removing strict mode from
`conversation_members` made the test fail on that table. The unchanged
migrations at `aab495f6` passed all 169 tests in the 14 selected files.
The [storage inventory](interfaces.md) lists the 19 added tables.

A separate control restarted the PTY timer on every short chunk. Three
earlier cases still passed. The [burst case](../../../src/core/host/pty.test.ts)
caught the missing frame at 16 ms. The implementation at `dbe9c977`
passed 21 checks. The one skipped throughput case requires a dedicated
[measurement](measurements.md#pty-delivery).

## Callback notices on a live terminal

At `c782923e`, two [desktop RPC cases](../../../src/core/api/compose/m6-host-signin.test.ts)
and one [renderer case](../../../src/renderer/src/features/code/terminal/TerminalSessions.test.tsx)
failed. The callbacks had no path to the terminal view. At `88fd8dcc`, all
544 selected cases passed. The active desktop terminal shows affected ports
individually. It offers a device command only for a reviewed installation.
The terminal input and scrollback receive no notice text.

Two more cases interrupted notice delivery. On the first run, ports 1455
and 65535 stayed visible after one recovered and the other disappeared.
Replacing one listener at the 32-port limit produced `rpc.invalid_input`
on the next terminal query. The [callback watcher](../../../src/core/terminals/sign-in-callbacks.ts)
now retries failed removals on the next active poll. A successful forward
stays open during the retry. All 84 selected tests in 11 files passed
at `86552728`. The host was a controlled peer. The test used the composed
desktop callbacks and terminal query. A live SSH login remains an M10 check.

## Consistent discovery and chat fixtures

At `6ac0f6300ab2`, the [Copilot probe](../../../src/core/runtimes/install/probe.test.ts)
and the [desktop client](../../../src/core/api/compose/m6-copilot-client.test.ts)
used the [same protocol peer](../../../test/fixtures/m6-copilot-peer.ts).
The previous discovery fixture returned an empty effort list and a null
default. The shared fixture offers medium and high, with medium selected by
default. Its probe mode exits on any request to open a session. These values
describe the local test peer. No subscriber account was used.

The focused macOS run passed 49 tests across eight files. It skipped two
Windows launcher cases and one opt-in performance measurement.
The [runtime tests](runtimes.md) and [measurements](measurements.md)
record the separate protocol and timing runs.

## File and test boundaries

For each group, the focused Vitest run before and after the split produced
the same test names and outcomes, including repeated names. The comparison
used the full test titles with their suite names. The committed source of
each changed TypeScript file matched the version used for the comparison.
Each row records a separate rerun in the integration checkout. The selections
overlap. Do not add them to estimate the size of the whole suite.

| Group                                                                     | Commit         | Files | Longest file in lines | Passed | Skipped |
| ------------------------------------------------------------------------- | -------------- | ----: | --------------------: | -----: | ------: |
| Git snapshots, CLI output, model decisions and listing                    | `ef18c476b664` |     9 |                   241 |    190 |       1 |
| Checkout, migration, installation, catalog and forge suites               | `b6d4e0150d8a` |    17 |                   221 |    113 |       0 |
| CLI, bridge, transfers, native actions, attachments, panel and RPC suites | `c86d1053987c` |    25 |                   259 |    161 |       0 |

The skip was the opt-in runtime timing check.
See the [measurements](measurements.md) for separate timing runs.
