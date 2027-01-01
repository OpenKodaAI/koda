# M5 integration history

The [handoff](../handoff.md) identifies the current boundary. This record distinguishes
the checks observed during integration from the historical runs still available
at recovery. Only a run on the actual candidate can satisfy the exit gate.

## Local merge checks on December 17, 2026

The merge kept both parents. Each row gives the parent before the merge, the
reviewed input and the resulting commit. The full `CI=1 pnpm check` ran on the
combined tree before the commit. The time in UTC is the end of the command.
Each recorded command exited with status 0 on macOS arm64 with Node 24.21.0,
pnpm 10.28.0 and at most eight workers. The counts exclude browser, Electron and
contract runs.

| Result     | Parent     | Input      | End UTC  | Passed | Skipped | Seconds |
| ---------- | ---------- | ---------- | -------- | -----: | ------: | ------: |
| `16a3882c` | `72c0a665` | `05180467` | 13:04:35 |  6,906 |      30 |   281.6 |
| `9b3982ee` | `16a3882c` | `66eda6a4` | 13:12:13 |  6,913 |      30 |   273.7 |
| `56f44530` | `49a3439d` | `7cd72013` | 13:21:20 |  6,920 |      30 |   260.4 |
| `7bbdc83b` | `56f44530` | `efa004a0` | 13:27:56 |  6,923 |      30 |   271.2 |
| `85360b8a` | `7bbdc83b` | `63386808` | 13:36:46 |  6,923 |      31 |   327.1 |
| `53554146` | `6d5b4c1c` | `b0ad2a3f` | 13:46:00 |  6,925 |      31 |   257.4 |
| `d348bfd3` | `53554146` | `0ce25637` | 13:53:16 |  6,925 |      31 |   261.6 |
| `26c21165` | `9c3259c0` | `607cbcc0` | 14:19:36 |  6,927 |      31 |   520.3 |
| `8c23fff1` | `26c21165` | `cb66ee1f` | 14:28:46 |  6,938 |      31 |   450.6 |
| `d9d45db6` | `8c23fff1` | `48ad25fe` | 14:35:45 |  6,938 |      31 |   290.2 |
| `0ab3f7f2` | `d9d45db6` | `b3fb3f8d` | 14:40:56 |  6,963 |      31 |   293.3 |
| `d14c3510` | `87cf6947` | `c1edb42f` | 15:24:42 |  6,965 |      31 |   288.3 |
| `4e6835be` | `d14c3510` | `7ca546bc` | 15:30:26 |  6,975 |      31 |   307.9 |
| `4f6c6380` | `4e6835be` | `38b5dea0` | 15:39:07 |  6,975 |      31 |   277.2 |
| `cb51ce88` | `4b27c6be` | `c998f30c` | 15:44:31 |  6,984 |      31 |   239.4 |
| `5ce8d0af` | `cb51ce88` | `ad02e968` | 15:48:49 |  6,988 |      31 |   239.5 |
| `c7819362` | `5ce8d0af` | `0550443f` | 15:53:45 |  6,999 |      31 |   237.5 |

At recovery a local run at `72c0a665` passed 6,905 tests with 30 skips and one
failure. The local test process inherited a file creation mask of `077` from its log writer. It created
the checkpoint fixture with `0600` instead of the requested `0640`. Restoring
the caller's `022` mask for child commands made all nine focused tests pass. The
restore logic and expected bits stayed unchanged.

### Waiting for the frame producer

The first check of the public metadata change on top of `9c3259c0`
failed in [L15 AC 17](../../../src/core/api/compose/m5-bridge.test.ts).
It recorded 6,926 passes, one failure and 31 skips. Before any app
action the run was still `running` when the matcher's one-second polling
budget expired. A full run of the same tree passed all 6,927 active cases
in 520.3 s. The original 12 bridge cases passed in isolation.

In a separate local control at `9c3259c0`, holding the original resource
read for 1,250 ms reproduced that mismatch. The same run reached
`completed` as soon as the read and model turn finished. This demonstrates
the failure mode. The duration of that read in the first full run was
not instrumented. With R2264 the same delayed input passed. The completed
turn scenarios now wait for the committed decision and check the actual
run state. The tests for a live frame or pending question keep observing
their respective intermediate states. The suite deadline is unchanged.

## Hosted results

The workflow includes an optional smoke job outside these four columns. A
successful job does not by itself prove an active sandbox. A cancelled job with
no runner provides no test result. The run links retain the individual steps.

| Commit     | Run                                                                          | Ubuntu    | macOS     | Windows   | Contract |
| ---------- | ---------------------------------------------------------------------------- | --------- | --------- | --------- | -------- |
| `6141c3bf` | [49882080383](https://github.com/ryan-mf-eloy/koda/actions/runs/49882080383) | failure   | success   | success   | success  |
| `fcd1c02b` | [49888435218](https://github.com/ryan-mf-eloy/koda/actions/runs/49888435218) | cancelled | success   | cancelled | failure  |
| `10a87bf4` | [49892768906](https://github.com/ryan-mf-eloy/koda/actions/runs/49892768906) | success   | cancelled | success   | success  |
| `1b84ad01` | [49897391778](https://github.com/ryan-mf-eloy/koda/actions/runs/49897391778) | success   | cancelled | success   | success  |
| `de088981` | [49903328552](https://github.com/ryan-mf-eloy/koda/actions/runs/49903328552) | failure   | cancelled | failure   | success  |
| `7da5e9dd` | [49912685543](https://github.com/ryan-mf-eloy/koda/actions/runs/49912685543) | success   | success   | success   | success  |
| `bce9779b` | [49921595971](https://github.com/ryan-mf-eloy/koda/actions/runs/49921595971) | failure   | success   | success   | success  |
| `4a84912d` | [49927210596](https://github.com/ryan-mf-eloy/koda/actions/runs/49927210596) | success   | failure   | success   | success  |
| `311a657e` | [49931682173](https://github.com/ryan-mf-eloy/koda/actions/runs/49931682173) | success   | success   | failure   | success  |
| `c7f748ea` | [49937325956](https://github.com/ryan-mf-eloy/koda/actions/runs/49937325956) | success   | success   | failure   | success  |
| `b21229ba` | [49942840210](https://github.com/ryan-mf-eloy/koda/actions/runs/49942840210) | success   | cancelled | success   | success  |
| `58c369ef` | [49955225049](https://github.com/ryan-mf-eloy/koda/actions/runs/49955225049) | success   | success   | failure   | failure  |
| `65b30167` | [49979387620](https://github.com/ryan-mf-eloy/koda/actions/runs/49979387620) | success   | success   | success   | success  |
| `72c0a665` | [49992047711](https://github.com/ryan-mf-eloy/koda/actions/runs/49992047711) | success   | success   | failure   | success  |
| `16a3882c` | [50059500839](https://github.com/ryan-mf-eloy/koda/actions/runs/50059500839) | success   | cancelled | failure   | success  |
| `53554146` | [50067478716](https://github.com/ryan-mf-eloy/koda/actions/runs/50067478716) | success   | cancelled | success   | success  |
| `26c21165` | [50074165552](https://github.com/ryan-mf-eloy/koda/actions/runs/50074165552) | success   | success   | failure   | success  |
| `0ab3f7f2` | [50081151088](https://github.com/ryan-mf-eloy/koda/actions/runs/50081151088) | success   | cancelled | failure   | success  |
| `4b27c6be` | [50091336106](https://github.com/ryan-mf-eloy/koda/actions/runs/50091336106) | success   | cancelled | success   | success  |
| `87103ff7` | [50098037619](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619) | success   | success   | success   | success  |

### Windows fixture observations during the second review

On `26c21165` the second output root had no visible row by the time the
assertion ran. A local experiment held the final file open for 2,250 ms.
The query returned no row before release and a present row afterward.
Waiting for native delivery and then the committed change through the
injected 500 ms window passed the same experiment and 60 related tests
(R2274). The ten-minute rescan cannot satisfy that bound.

On `0ab3f7f2` the skill revision scenario reached the 15-second local
poll without a terminal state. Its hosted log ends at that assertion.
An isolated control on macOS passed in 1.201 seconds. Holding the last
model reply for 16.5 seconds reproduced the assertion and exposed the
later state. The run had one usage event while running and two at
completion. The [proposal fixture](../../../src/core/api/compose/m4-proposal-fixture.ts)
now observes the committed terminal state, still requires completion and
counts the charges (R2275). The controlled delays reproduce both failures
locally. They do not identify what delayed the hosted Windows worker.

### Earlier failures

The following are the failing suites in the recovered job logs. A suite name
identifies the observed failure and does not attribute its cause to the change
that triggered the run. The four original macOS allocation failures ran no steps.

| Commit     | Job                                                                                                | Observation                     |
| ---------- | -------------------------------------------------------------------------------------------------- | ------------------------------- |
| `6141c3bf` | [job 153720092074](https://github.com/ryan-mf-eloy/koda/actions/runs/49882080383/job/153720092074) | `SrcdocFrame.test.tsx`          |
| `fcd1c02b` | [job 153742567559](https://github.com/ryan-mf-eloy/koda/actions/runs/49888435218/job/153742567559) | `m3-coverage.contract.ts`       |
| `10a87bf4` | [job 153758099626](https://github.com/ryan-mf-eloy/koda/actions/runs/49892768906/job/153758099626) | No macOS runner                 |
| `1b84ad01` | [job 153774456609](https://github.com/ryan-mf-eloy/koda/actions/runs/49897391778/job/153774456609) | No macOS runner                 |
| `de088981` | [job 153796217682](https://github.com/ryan-mf-eloy/koda/actions/runs/49903328552/job/153796217682) | `platform.test.ts`              |
| `de088981` | [job 153796217435](https://github.com/ryan-mf-eloy/koda/actions/runs/49903328552/job/153796217435) | No macOS runner                 |
| `de088981` | [job 153796217373](https://github.com/ryan-mf-eloy/koda/actions/runs/49903328552/job/153796217373) | `platform.test.ts`              |
| `bce9779b` | [job 153861388118](https://github.com/ryan-mf-eloy/koda/actions/runs/49921595971/job/153861388118) | `mcp-management.spec.ts`        |
| `4a84912d` | [job 153881077962](https://github.com/ryan-mf-eloy/koda/actions/runs/49927210596/job/153881077962) | `sandbox.posix.test.ts`         |
| `311a657e` | [job 153896591250](https://github.com/ryan-mf-eloy/koda/actions/runs/49931682173/job/153896591250) | `KnowledgeSelection.test.tsx`   |
| `c7f748ea` | [job 153916073823](https://github.com/ryan-mf-eloy/koda/actions/runs/49937325956/job/153916073823) | `runner.test.ts`                |
| `b21229ba` | [job 153935008532](https://github.com/ryan-mf-eloy/koda/actions/runs/49942840210/job/153935008532) | No macOS runner                 |
| `58c369ef` | [job 153976648519](https://github.com/ryan-mf-eloy/koda/actions/runs/49955225049/job/153976648519) | `m5-elicitation-client.test.ts` |
| `58c369ef` | [job 153976647998](https://github.com/ryan-mf-eloy/koda/actions/runs/49955225049/job/153976647998) | `m1-shapes.contract.ts`         |
| `72c0a665` | [job 154097797531](https://github.com/ryan-mf-eloy/koda/actions/runs/49992047711/job/154097797531) | `runner-adversarial.test.ts`    |

The [contract and Windows results](../adversarial-m5-round1.md#hosted-evidence-at-the-original-boundary)
at `58c369ef` have controlled reproductions. The Windows run at `72c0a665` found
an earlier turn still running in the dwell case. R2220 checks the first committed
decision and completes cancellation before retrying. The [test](../../../src/core/api/compose/runner-adversarial.test.ts)
uses the actual decision and run state. The deadline did not change.

### Concurrent timeouts on December 17

At `16a3882c` the [Windows job](https://github.com/ryan-mf-eloy/koda/actions/runs/50059500839/job/154326293788)
passed all 27 runner scenarios, including the corrected dwell test. Three
other tests failed. Compare the durations in seconds from the same job on
[the earlier green commit](https://github.com/ryan-mf-eloy/koda/actions/runs/49979387620/job/154056546623)
and [the first recovery commit](https://github.com/ryan-mf-eloy/koda/actions/runs/49992047711/job/154097797531).

| Case                     | `65b30167` | `72c0a665` | `16a3882c` |
| ------------------------ | ---------: | ---------: | ---------: |
| L09 AC 28, local shell   |      1.765 |      3.675 |     40.290 |
| L02 AC 36, pending reset |      2.388 |      5.929 |     45.167 |
| L02 AC 11, archive       |      1.694 |      2.746 |     34.425 |

The three test files did not change between these runs. Storage reached the
30-second test deadline. The shell case timed out waiting for a decision.
For each file, subtract the reported suite duration from the timestamp on
the summary line and add each preceding case duration. Assign all remaining
suite time before or after the case to estimate a range. The three intervals
then overlap between 13:12:57 and 13:13:28 UTC. The job logged nothing from
13:12:51 to 13:14:03 UTC. Parallel execution and buffered logs limit this
estimate. It suggests a shared delay without establishing a runner or product
cause. No test was omitted and no deadline was extended.

In each suite the next case was its slowest passing case. Even the invalid
export destination, which returns before the archive work, took 13.489 s.
The runner suite had finished at 13:11:23 UTC. The tests use separate
profiles. The shell case already had an open Core and was still waiting for
the decision before launching any command. A run on macOS arm64 at
`53554146` executed all four suites together. All 93 cases passed. The
three cases above took 355, 549 and 390 ms respectively. This local
comparison cannot certify the Windows runner.

On the next [Windows run](https://github.com/ryan-mf-eloy/koda/actions/runs/50067478716/job/154353903178)
at `53554146`, all 93 cases in these four suites passed. The acknowledged
local shell took 1.809 s, the stale reset 1.763 s and the archive 1.415 s.
The job passed 6,839 tests and skipped 116. Both S8 suites passed, including
all three client scenarios. This independent run leaves the cause of
the pause unresolved. The [macOS job](https://github.com/ryan-mf-eloy/koda/actions/runs/50067478716/job/154353903157)
reported that an arm64 runner had no capacity. It ran no tests.

The [Ubuntu job](https://github.com/ryan-mf-eloy/koda/actions/runs/50067478716/job/154353903298)
on the same commit reported 6,935 passes and 21 skips. All 155 web cases and
55 Electron cases passed. The sandbox step recorded `status=active` on Linux.
The Windows workflow skipped that step. Both platforms completed the 12 M5
schema cases and all five S8 cases. The contract job passed separately.

### Platform checks on `26c21165`

| Job                                                                                        | Result    | Passed | Skipped | S8 / M5 schema | Sandbox |
| ------------------------------------------------------------------------------------------ | --------- | -----: | ------: | -------------- | ------- |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/50074165552/job/154377290116)   | Passed    |  6,937 |      21 | 5 / 12         | Active  |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/50074165552/job/154377289706)    | Passed    |  6,927 |      31 | 5 / 12         | Active  |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/50074165552/job/154377289670)  | 1 failure |  6,840 |     116 | 5 / 12         | Skipped |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/50074165552/job/154377289223) | Passed    |    364 |       5 | —              | —       |

The Ubuntu job also passed 155 web and 55 Electron cases.
The contract row counts the combined matrix. Its earlier simulator run passed 187 tests and skipped 182.
The Windows batch case passed. The sole failure was L14 AC 11 at the second output root. The assertion found no row for the new file. This log alone cannot distinguish delayed delivery from a missed event.

### Platform checks on `0ab3f7f2`

| Job                                                                                        | Result    | Passed | Skipped | S8 / M5 schema | Sandbox |
| ------------------------------------------------------------------------------------------ | --------- | -----: | ------: | -------------- | ------- |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/50081151088/job/154401957188)   | Passed    |  6,973 |      21 | 5 / 12         | Active  |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/50081151088/job/154401956994)    | cancelled |      — |       — | —              | —       |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/50081151088/job/154401956203)  | 1 failure |  6,876 |     116 | 5 / 12         | Skipped |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/50081151088/job/154401957404) | Passed    |    366 |       5 | —              | —       |

The Ubuntu job also passed 155 web and 55 Electron cases.
The contract row counts the combined matrix. Its earlier simulator run passed 189 tests and skipped 182.
The Windows batch case passed. The L12 AC 18 proposal test failed while waiting for a terminal state. The hosted log ends before the eventual state can be checked. The macOS job was cancelled before test execution.

### Platform checks on `4b27c6be`

| Job                                                                                        | Result    | Passed | Skipped | S8 / M5 schema | Sandbox |
| ------------------------------------------------------------------------------------------ | --------- | -----: | ------: | -------------- | ------- |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/50091336106/job/154438019296)   | Passed    |  6,985 |      21 | 5 / 12         | Active  |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/50091336106/job/154438019618)    | cancelled |      — |       — | —              | —       |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/50091336106/job/154438019588)  | Passed    |  6,889 |     116 | 5 / 12         | Skipped |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/50091336106/job/154438018684) | Passed    |    366 |       5 | —              | —       |

The Ubuntu job also passed 155 web and 55 Electron cases.
The contract row counts the combined matrix. Its earlier simulator run passed 189 tests and skipped 182.
The platform suite ran the Windows batch case and skipped the Unix case on Windows.
The macOS job never received a hosted runner. The allocation service reported limited arm64 capacity. No step ran.

### Platform checks on `87103ff7`

| Job                                                                                        | Result | Passed | Skipped | S8 / M5 schema | Sandbox |
| ------------------------------------------------------------------------------------------ | ------ | -----: | ------: | -------------- | ------- |
| [Ubuntu](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461864283)   | Passed |  7,009 |      21 | 5 / 12         | Active  |
| [macOS](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461864380)    | Passed |  6,999 |      31 | 5 / 12         | Active  |
| [Windows](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461864369)  | Passed |  6,912 |     117 | 5 / 12         | Skipped |
| [Contract](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619/job/154461863400) | Passed |    366 |       5 | —              | —       |

The Ubuntu job also passed 156 web and 56 Electron cases.
The contract row counts the combined matrix. Its earlier simulator run passed 189 tests and skipped 182.
The platform suite ran the Windows batch case and skipped the Unix case on Windows.

## Historical local evidence

There are 50 first-parent merges between `3a4da74e` and `72c0a665`. The original
local result files were unavailable at recovery. Of those merges, 12 coincide
with a hosted snapshot above. Two further snapshots were single-parent commits.
The [slice reports](./) retain earlier focused results. None of these sources
reconstructs an individual local pass for every historical merge. The commands
below identify the full set.

```sh
git log --reverse --first-parent --merges --format='%h %p %s' 3a4da74e..72c0a665
git log --reverse --first-parent --format='%h %s' 72c0a665..HEAD
```
