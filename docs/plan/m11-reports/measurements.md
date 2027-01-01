# M11 measurements

The budgets are those of [L27](../../spec/logic/L27-performance.md), and `pnpm perf` measures them.

## The hosted runner

The job `perf` of [`e2cabab8`](https://github.com/ryan-mf-eloy/koda/actions/runs/53086378130) ran on `ubuntu-latest`, a virtual machine that
shares its computer with others. Counters decide there, and each one is met. **Its times are indicative:** a budget of time is for
the reference machines that the maintainer names, and nobody has run it there yet (checklist M18).

| Budget         | What                                       |    Value |     Limit | Samples | Result   |
| -------------- | ------------------------------------------ | -------: | --------: | ------: | -------- |
| B1.p50         | Cold start to interactive, median          | 2,004 ms | ≤ 1500 ms |      20 | **Over** |
| B1.p95         | Cold start to interactive, p95             | 2,461 ms | ≤ 2500 ms |      20 | Within   |
| B2.p50         | Warm start to interactive, median          | 1,944 ms |  ≤ 800 ms |      20 | **Over** |
| B3.ready       | Core ready after its process started, p95  | 1,161 ms |  ≤ 400 ms |      20 | **Over** |
| B4.wrong       | First frames with the wrong theme          |        0 |       ≤ 0 |     131 | Within   |
| B5.cached      | Route with cached data to content, p95     |   154 ms |  ≤ 100 ms |      24 | **Over** |
| B5.content     | Route without data to content, p95         |   401 ms |  ≤ 800 ms |      24 | Within   |
| B5.skeleton    | Route without data to skeleton, p95        |   278 ms |  ≤ 300 ms |      24 | Within   |
| B6.fps         | Frames under W-stream                      | 59.9 fps |  ≥ 58 fps |   1,796 | Within   |
| B6.frame       | Frame under W-stream, p95                  |  16.7 ms |   ≤ 20 ms |   1,796 | Within   |
| B6.long        | Long tasks over 50 ms under W-stream       |        0 |       ≤ 0 |   1,796 | Within   |
| B7.paint       | Token to screen, p95                       |  51.2 ms |   ≤ 50 ms |      93 | **Over** |
| B8.pages       | Pages of messages before the paint         |        1 |       ≤ 1 |      20 | Within   |
| B8.paint       | Open the long conversation, p95            |   211 ms |  ≤ 300 ms |      20 | Within   |
| B9.frame       | Frame of a fling, p95                      |    50 ms |   ≤ 20 ms |     503 | **Over** |
| B9.nodes       | Most nodes of the transcript               |    2,999 |    ≤ 3000 |     503 | Within   |
| B10.memory     | Window with the long conversation          |  54.7 MB |  ≤ 150 MB |       1 | Within   |
| B11.core       | Idle and visible: Core                     |    2.1 % |   ≤ 0.5 % |       1 | **Over** |
| B11.main       | Idle and visible: main                     |    0.2 % |   ≤ 0.2 % |       1 | Within   |
| B11.renderer   | Idle and visible: window                   |  0.949 % |     ≤ 2 % |       1 | Within   |
| B11.still      | Idle, mascots still: window                |  0.833 % |   ≤ 0.5 % |       1 | **Over** |
| B12.core       | Hidden: Core                               |  0.416 % |   ≤ 0.5 % |       1 | Within   |
| B12.frames     | Frames of a hidden window in 60 s          |        0 |       ≤ 0 |       1 | Within   |
| B12.timers     | Timers of a hidden window in 60 s          |        0 |       ≤ 0 |       1 | Within   |
| B13.heap       | Heap of the Core after the start           |  76.0 MB |  ≤ 150 MB |       1 | Within   |
| B13.total      | Counted processes after the start          |   835 MB |  ≤ 450 MB |       1 | **Over** |
| B14.max        | Event loop of the Core under load, longest |  45.1 ms |   ≤ 50 ms |      36 | Within   |
| B14.p99        | Event loop of the Core under load, p99     |  45.1 ms |   ≤ 20 ms |      36 | **Over** |
| B15.max        | Statement on the Core thread, longest      |  40.6 ms |   ≤ 16 ms |  27,145 | **Over** |
| B15.p99        | Statement on the Core thread, p99          | 0.135 ms |    ≤ 4 ms |  27,145 | Within   |
| B15.write      | Write transaction, p95                     | 0.663 ms |    ≤ 4 ms |     314 | Within   |
| B16.paint      | Quick search, key to results, p95          |  47.1 ms |  ≤ 100 ms |      26 | Within   |
| B17.core       | Statements of a report on the Core thread  |        0 |       ≤ 0 |      20 | Within   |
| B17.paint      | Reports page to the chart, p95             |   220 ms |  ≤ 800 ms |      20 | Within   |
| B17.query      | Report of 90 days, p95                     |   110 ms |  ≤ 500 ms |      20 | Within   |
| B18.p50        | Round trip of a small query, median        | 0.201 ms |    ≤ 2 ms |     500 | Within   |
| B18.p95        | Round trip of a small query, p95           | 0.306 ms |    ≤ 5 ms |     500 | Within   |
| B19.entry      | Entry chunk, gzip                          |   503 KB |  ≤ 600 KB |       1 | Within   |
| B19.route      | Largest route chunk, gzip                  |    92 KB |  ≤ 250 KB |     247 | Within   |
| B21.script     | Scripting of one update, p95               |     0 ms |    ≤ 1 ms |      60 | Within   |
| B21.ticks      | Updates of the status bar in a second      |        1 |       ≤ 1 |      60 | Within   |
| B22.replay     | Replay of the long conversation            |   566 ms | ≤ 3000 ms |       1 | Within   |
| B23.quit       | Quit to the end of the process             | 6,179 ms | ≤ 1500 ms |       5 | **Over** |
| B24.lost       | Lost bytes of a terminal                   |        0 |       ≤ 0 |       1 | Within   |
| B24.p99        | Event loop during a terminal stream, p99   |   7.6 ms |   ≤ 20 ms |       1 | Within   |
| B24.parses     | Terminal parse calls on the Core thread    |        0 |       ≤ 0 |       1 | Within   |
| B25.checkpoint | Checkpoint of W-repo, p95                  |   687 ms | ≤ 2000 ms |      20 | Within   |
| B25.skipped    | Large files listed as skipped              |        3 |       ≥ 3 |      20 | Within   |
| B28.durable    | Durable write, p95                         |   185 ms |   ≤ 30 ms |     100 | **Over** |

13 of the 49 values are over their limit. What is known about them:

- **Start (B1, B2, B3).** Reading the bundle of the Core takes most of it: about 1.2 s in plain Node on the container
  below while other work ran. About 450 ms of that are libraries that could load at their first use. An empty process of Electron needs 68 ms.
- **The Core at rest (B11).** V8 still works in its own threads during the first minute, which the budget looks at. In quiet
  windows of 30 s later the Core took 0.63 %.
- **Memory (B13).** The processes of Electron alone take about 650 MB of it. The heap of the Core is within its limit.
- **End (B23).** The slow end came from the daily work on files, which now starts two minutes later and stops between queries.
  The container is within the limit since then. Why the runner is not was not looked into.
- **A fling through a long conversation (B9.frame).** Neither machine has a graphics card. The frames were not profiled.
- **Durable writes (B28), the longest statement (B15) and the event loop (B14).** One slow commit sets the value, and the
  disk of the runner is shared. This was not looked into further.

The growth over hours (B27) and the capture of a real screen (B29) have not been measured.

## The container of the work

Four processors, 15 GB of memory and nothing else at work, at `6fb4b097`.

| Budget      | What                                                         |   Value |   Limit | Result   |
| ----------- | ------------------------------------------------------------ | ------: | ------: | -------- |
| B5.content  | Route without data to content                                |  491 ms |   ≤ 800 | Within   |
| B5.skeleton | Route without data to skeleton                               |  328 ms |   ≤ 300 | **Over** |
| B5.cached   | Route with cached data to content                            |  287 ms |   ≤ 100 | **Over** |
| B7          | Token to screen                                              | 51.8 ms |    ≤ 50 | **Over** |
| B8.paint    | Open the long conversation                                   |  720 ms |   ≤ 300 | **Over** |
| B9.frame    | Frame of a fling                                             |   50 ms |    ≤ 20 | **Over** |
| B10         | Window with the long conversation, after a forced collection |   50 MB |   ≤ 150 | Within   |
| B11.core    | The Core at rest                                             |  1.32 % |   ≤ 0.5 | **Over** |
| B12         | Timers and frames of a hidden window                         |       0 |       0 | Within   |
| B21         | Updates of the status bar in a second                        |       1 |     ≤ 1 | Within   |
| B23         | Quit to the end of the process                               |  441 ms | ≤ 1,500 | Within   |
| —           | Import of 1,000 runs of a host, in slices                    |   8.9 s |   ≤ 5 s | **Over** |

Without a forced collection the window of B10 held 425 MB. The times of the relay, the phone and the hosts are in the
[measurements of M9 and M10](../m10-reports/measurements.md).

## What M11 changed

| What                                                           |      Before |      After |
| -------------------------------------------------------------- | ----------: | ---------: |
| `search.query`, on the thread that writes and then on a reader | 60 to 65 ms | about 1 ms |
| Cold start in the container, median                            |    7,500 ms |   2,190 ms |
| Route to Tasks or Agents without data, content                 |    2,405 ms |     491 ms |
| 1,000 runs of a host that come back                            |      20.8 s |      8.9 s |
| Rebuild of the long conversation                               |    3,428 ms |     539 ms |
| End of the app, p95                                            |    1,930 ms |     441 ms |

Two other numbers changed because they were measured wrongly before, and not because the code is faster: B7 counted words that
stood on the screen already, and B10 is read after a collection now (R5689).
