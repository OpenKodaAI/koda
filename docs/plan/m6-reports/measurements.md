# M6 runtime, project and terminal measurements

The following timings describe local runs on Apple silicon and an isolated
Linux arm64 guest. The [runner classes](../../spec/logic/L27-performance.md)
for release measurements require separate runs. The macOS status measurement
exceeded its 150 ms target. All figures in the table are milliseconds.
The first operation is reported separately. Warm p95 uses the nearest rank.

| Operation                    | Revision       |  First | Warm samples | Warm p95 | Target                |
| ---------------------------- | -------------- | -----: | -----------: | -------: | --------------------- |
| Native dispatch on macOS     | `616076d6`     |  18.96 |           20 |     6.40 | ≤50                   |
| External turn on macOS       | `dbe1952f`     | 550.46 |           20 |   416.22 | ≤1,000 each           |
| Policy decision on macOS     | `dbe1952f`     |  13.21 |           50 |     6.83 | ≤20                   |
| SHA-1 checkpoint on macOS    | `05c6b396`     | 816.16 |           20 |   731.00 | ≤2,000                |
| SHA-256 checkpoint on macOS  | `05c6b396`     | 831.85 |           20 |   733.02 | ≤2,000                |
| Core status on macOS         | `96fcb593`     | 761.40 |           20 |  1109.64 | ≤150, missed          |
| Core bounded patch on macOS  | `96fcb593`     |  74.79 |           20 |    77.09 | ≤100 before transport |
| Electron status on macOS     | `90dcde2a9a30` | 536.80 |           20 |   587.30 | ≤150, missed          |
| Electron full patch on macOS | `90dcde2a9a30` | 103.50 |           20 |    67.50 | ≤100                  |
| Electron status on Linux     | `21b760e11762` |  56.60 |           20 |    44.80 | ≤150                  |
| Electron full patch on Linux | `21b760e11762` |  40.20 |           20 |    37.20 | ≤100                  |

## Runtime boundaries

The [dispatch test](../../../src/core/api/compose/m6-dispatch-latency.test.ts)
subtracts context assembly from the delay between sending the message and
entering the native SDK. The [external turn test](../../../src/core/api/compose/m6-runtimes.test.ts)
requires the same local protocol peer for all 21 turns. Its slowest warm turn
took 558.36 ms. The [policy test](../../../src/core/api/compose/m6-bridge-latency.test.ts)
invokes the helper, observes a new policy call and checks the returned decision.
These runs exclude vendor networks and human approval time.

## Project reads and checkpoints

The [composed query](../../../src/core/api/compose/m6-code-latency.test.ts)
reads 1,000 changed files and a bounded patch for a 1 MiB file. This status
run failed. An interleaved comparison on the same local fixture measured
791.78 ms p95 for the application and
817.38 ms p95 for the equivalent Git operations alone.
The Git line count took 594.01 ms p95.
These independent percentiles cannot be added or subtracted to measure overhead.

The [Electron test](../../../e2e/electron/code-panel.electron.ts) measures
receipt in the renderer. It verifies every path and waits for the final line
of the full 1 MiB patch, including headers, with 1,022 additions, one deletion
and no truncation. Full receipt bounds time to first byte. The test does
not time painting. The earlier bounded Core case uses a different patch.

In the macOS Electron run at `90dcde2a9a30`, all 20 warm status requests
took longer than 150 ms. They ranged from 483.10 to
587.90 ms. The test failed on that assertion. All 20 warm
patches arrived in full within 100 ms. First use took 103.50 ms for
the full response. That sample alone cannot establish when its first byte arrived.
The desktop passed all three functional tests, including replacement with
text of the same length in a split diff and terminal input across reload.
This run used a disposable project and one worker without retries.
Repeat both timings on the release hardware in M11.

A second interleaved run at `90dcde2a9a30` used the exact 1 MiB patch
and all 1,000 paths from the Electron input. The local Core and direct Git
alternated order on the same SHA-256 checkout. Both left HEAD and the index
unchanged. Git reported all 1,000 paths. The Core reported 2,021 additions
and 1,000 deletions. Each row uses 20 warm requests, excluding the first.

| Read on macOS              |  First | Warm minimum | Warm median | Warm p95 |
| -------------------------- | -----: | -----------: | ----------: | -------: |
| Core status                | 849.41 |       547.00 |      598.81 |   640.87 |
| Direct Git status sequence | 771.92 |       533.70 |      579.96 |   607.19 |
| Porcelain alone            | 137.67 |       104.71 |      119.30 |   132.71 |
| Line counts alone          | 436.13 |       359.35 |      396.75 |   425.61 |
| Core patch                 |  77.43 |        56.74 |       59.27 |    69.45 |
| Direct Git patch sequence  |  38.42 |        32.10 |       38.03 |    43.73 |

Even the fastest direct line count exceeded the 150 ms budget. The current
refresh still reads the working tree and line counts on every request.
This comparison cannot attribute the delay to a particular machine component.

The [checkpoint test](../../../src/core/code/projects/workload.test.ts)
uses 100,000 tracked files, 2,000 edits, 200 ordinary untracked files and
three 20 MiB files. It verifies the exact exclusions, unchanged index and
HEAD, and cleanup of temporary indexes. The slowest warm runs took
774.50 ms for SHA-1 and 735.99 ms for SHA-256.

## PTY delivery

On Linux at `ae974802d98a`, the [standalone PTY host](../../../src/core/api/compose/terminal-host.test.ts)
sent 5 MiB/s to one client for 30 seconds. The writer completed
157,286,400 payload bytes. The client received
157,286,400 bytes across 2,402 frames, with zero lost.
The parser control was positive before measurement. The Core parser ran zero
times during delivery. Event loop delay was 7.87 ms p99 against
the 20 ms limit. Elapsed time was 30.054 seconds.

The macOS check used the same timer, parser control and publisher at
`ae974802d98a`. Both ends counted 157,286,400 bytes in
30.075 seconds. The client received 2,482 frames. Core
parser calls stayed at zero and the p99 delay was 9.35 ms. Frame counts
vary with the host and do not measure byte loss.

The Linux test build at `21b760e11762` also passed both
[desktop session](../../../e2e/electron/terminals.electron.ts) and
[keyboard input](../../../e2e/electron/terminal-input.electron.ts) cases.
The project terminal accepted one line before a renderer reload and one
after it. The same child acknowledged both. The visible confirmation
dialog left the session running until the test confirmed the close.

## Timer and parser controls

The [panel test](../../../src/core/code/projects/panel.test.ts) generates a
second change just before the 300 ms deadline. The request waits through
another 299 ms, then starts. Blocking the first Git command while sending
three more notifications yields one trailing refresh. Measured concurrency
never exceeds one for the worktree.

The [parser test](../../../src/core/code/projects/parse-status.test.ts) uses
a missing worker as a control. At 2,000 records parsing still succeeds. At
2,001 the absent worker prevents completion. With the real worker, status
and numstat preserve the destination, previous path and line counts.
Cancellation and deadline failures leave no pending parser timer.

The [PTY tests](../../../src/core/host/pty.test.ts) check pause and resume at
the rate and backlog boundaries. With an injected clock, two short chunks
15 ms apart produce one frame at 16 ms. A reader flush and disposal both
leave zero scheduled callbacks. This tests the handoff to the parser.
End-to-end screen paint time remains unmeasured. The
[port monitor](../../../src/core/terminals/port-monitor.test.ts) separately
checks that sampling stops when idle.
