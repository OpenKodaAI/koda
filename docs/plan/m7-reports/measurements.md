# M7 and M8 measurements

A hosted Linux x86-64 container with four processors and 15 GB of memory took these times, with Node
22.24.0. Each file ran alone, twice in a row, behind the lock that keeps other heavy commands out.
Editors and small checks of other work went on beside it, with a load between 2.8 and 3.8. The
[runner classes](../../spec/logic/L27-performance.md) for release numbers need separate runs. Times
are milliseconds, p95 uses the nearest rank, and the two values are the two runs.

| Operation                                               | Samples |        p95 | Budget | Result     |
| ------------------------------------------------------- | ------: | ---------: | -----: | ---------- |
| `tasks.list` of 10,000 tasks, first page                |      40 |  19.3/16.0 |     40 | Met        |
| `tasks.list`, one column                                |      40 |  16.0/21.3 |     40 | Met        |
| `tasks.counts`                                          |      40 |    6.4/6.9 |     15 | Met        |
| `tasks.move`, median                                    |      60 |    2.5/2.6 |      5 | Met        |
| `tasks.move`                                            |      60 |    4.8/5.2 |      5 | At budget  |
| A committed event and the rule that it fires, median    |     200 |    0.7/0.7 |      3 | Met        |
| `search.query`, the words of 10,000 titles              |      20 |  60.0/64.8 |     50 | **Missed** |
| `search.query`, two of the most common words            |      20 |  53.9/43.1 |     50 | At budget  |
| `search.query`, six other searches                      |      20 |      ≤32.4 |     50 | Met        |
| `automations.list` with 500 automations and their runs  |      40 |  21.1/22.7 |     60 | Met        |
| `workers.list` with 1,000 workers                       |      40 |    3.4/3.3 |     20 | Met        |
| `inbox.list`, a page of 50                              |      40 |    4.4/5.0 |     15 | Met        |
| `needsYou.count`                                        |      40 |    0.1/0.1 |      2 | Met        |
| A schedule, from its time to its stored run             |      20 |    5.5/6.2 |     10 | Met        |
| A webhook of 256 KiB, checked, stored and answered      |      40 |  16.9/18.0 |     50 | Met        |
| A request to an unknown address                         |      40 |    1.3/1.2 |      2 | Met        |
| A request over the limit                                |      40 |    1.2/2.8 |      2 | At budget  |
| A delivery of a vendor of 256 KiB                       |     100 |    6.7/7.1 |     30 | Met        |
| An event inside the transaction of its producer, median |     200 |  0.03/0.03 |    0.2 | Met        |
| A backlog of 1,201 events, each with a rule             |       1 |    893/867 |  1,000 | Met        |
| `reports.usage` for 90 days over one million rows       |      20 | 252 to 281 |    300 | Met        |

The files are [`m7-workload.test.ts`](../../../src/core/api/compose/m7-workload.test.ts),
[`m7-workload-intake.test.ts`](../../../src/core/api/compose/m7-workload-intake.test.ts), the workloads of
[intake](../../../src/core/work/intake/workload.test.ts) and [board](../../../src/core/work/board/workload.test.ts), and the
one of the [reports](../../../src/core/usage/reports/workload.test.ts). `KODA_WORK_BENCH=local` and
`KODA_USAGE_BENCH=local` turn them on.

## The search that misses its budget

The fixture has 10,000 tasks whose titles all hold the two words of the search, 100,000 messages and
500 agents. The first record of this gate gave 193 ms at p95. Native stacks showed the time in the
prefix index of FTS5. For each kind of document it opens one reader per segment of the index, also
for a kind that has no documents, and each reader grows its buffer in small steps. The allocator of
glibc is slow at that in a process that has worked for a while. Kinds without documents are now left
out ([`ranking.ts`](../../../src/core/search/ranking.ts)), which gives the table above. In a process that has just started
the same search takes 28 ms at p95. Merging the segments gave only 13%, so it was not kept.

The miss stays open for M11. The search still reads through the connection that writes, while the
document asks for a read worker. macOS and Windows have other allocators, so both need their own
numbers.

## Not measured at this gate

- The import of 1,000 runs of a host, because the hosts arrive in M10.
- The time from an event to a notification of the system and to the badge. They need a desktop session.
- The routing of a channel message, the update of a worker block, one sample of the status bar and
  its snapshot. M11 measures them with the rest of the [performance document](../../spec/logic/L27-performance.md).
- The lag of the Core while two readers run a report. [`reader-pool.test.ts`](../../../src/core/db/reader-pool.test.ts)
  checks it against 250 ms, a wide limit for a busy machine, and the budget is 50 ms.
