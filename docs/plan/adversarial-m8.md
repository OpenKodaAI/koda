# M8 adversarial review

Two rounds. Two readers examined the reports and the status bar at `63e86caf` and `4e98d652`. A third
one examined the corrections at `a2966aee`. Round one reported **14 findings**: no blocker, 4 major and
10 minor. Round two reported **4**: 1 major and 3 minor. All are corrected, and no blocker was
left for a third round.

Each correction began with a failing test, except 8A-5, 8A-6, 8B-4, 8B-6 and 8B-7. Those defects were
established by reading and got their test with the correction. The decision numbers refer to the
[decision log](../spec/logic/RECONCILIATION.md).

## Reports and the ledger

| ID           | Failure before correction                                               | Correction and case                                                                                          |
| ------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 8A-1 · major | "Notify me at N%" notified nobody, as did three other notices.          | `932a9653` · R4664 · [`m8-inbox-notices.test.ts`](../../src/core/api/compose/m8-inbox-notices.test.ts)       |
| 8A-2 · minor | The budget of the day read 0 while a zone change moved the rows.        | `95734c4a`, `b0403b4a` · R4665 · [`zone-budget.test.ts`](../../src/core/usage/lifecycle/zone-budget.test.ts) |
| 8A-3 · minor | A cancelled export ended a reader thread and failed the next report.    | `6df84fcf` · R4670 · [`reader-pool.test.ts`](../../src/core/db/reader-pool.test.ts)                          |
| 8A-4 · minor | A project with a long name made the report fail.                        | `12026f9b` · R4671 · [`m8-report-sources.test.ts`](../../src/core/api/compose/m8-report-sources.test.ts)     |
| 8A-5 · minor | The calls that make titles were in no session.                          | `ae6a9074` · R4672 · [`runner-title.test.ts`](../../src/core/api/compose/runner-title.test.ts)               |
| 8A-6 · minor | A change of the zone of the machine was not noticed while Koda ran.     | `47653c41` · R4673 · [`clock.test.ts`](../../src/core/kernel/clock.test.ts)                                  |
| 8A-7 · minor | In Pacific/Chatham the 24-hour series repeated hours at a clock change. | `bf6af361` · R4674 · [`range.test.ts`](../../src/core/usage/reports/range.test.ts)                           |

## Status bar and sync jobs

| ID           | Failure before correction                                                                   | Correction and case                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 8B-1 · major | After a restart of the Core the branch and the checks left the status bar.                  | `aa92a846` · R4666 · [`use-status-focus.test.tsx`](../../src/renderer/src/features/statusbar/hooks/use-status-focus.test.tsx) |
| 8B-2 · major | The sync job of a repository outlived its project.                                          | `147491f2` · R4667 · [`registry.test.ts`](../../src/core/code/projects/registry.test.ts)                                      |
| 8B-3 · major | An uploaded file counted as a sync job, so "Last synced" kept the day of the oldest upload. | `c5a50baf` · R4669 · [`run-now.test.ts`](../../src/core/knowledge/run-now.test.ts)                                            |
| 8B-4 · minor | A job that a crash left running showed "Syncing" until its project was opened.              | `147491f2` · R4668 · [`sync.test.ts`](../../src/core/forge/sync.test.ts)                                                      |
| 8B-5 · minor | After two slow passes the sampler stayed at its slowest pace.                               | `3c72e049` · R4675 · [`sampler.test.ts`](../../src/core/status/sampler.test.ts)                                               |
| 8B-6 · minor | An old figure showed its time without its day.                                              | `955d82d2` · R4676 · [`format.test.ts`](../../src/renderer/src/shared/lib/format.test.ts)                                     |
| 8B-7 · minor | The memory list showed identifiers as names.                                                | `64ccf0e9` · R4677 · [`process-names.test.ts`](../../src/renderer/src/features/statusbar/lib/process-names.test.ts)           |

## Round two

| ID           | Failure before correction                                                          | Correction and case                                                                                    |
| ------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 8C-1 · major | A stream that opens again on a live connection still lost the focus of its window. | `7b735c16` · R4730 · [`m8-focus.test.ts`](../../src/core/api/compose/m8-focus.test.ts)                 |
| 8C-2 · minor | The sync job stayed when only the account of the project was removed.              | `1c159d27` · R4731 · [`sync.test.ts`](../../src/core/forge/sync.test.ts)                               |
| 8C-3 · minor | The notice of a second agent near its budget was folded into the one of the first. | `2b2ac957` · R4721 · [`m8-inbox-notices.test.ts`](../../src/core/api/compose/m8-inbox-notices.test.ts) |
| 8C-4 · minor | A budget that is used up made no item in the inbox.                                | `2b2ac957` · R4722 · [`m7-inbox-upkeep.test.ts`](../../src/core/api/compose/m7-inbox-upkeep.test.ts)   |

Twelve of the 14 corrections of round one held. 8C-1 and 8C-2 are second ways to the results of 8B-1
and 8B-2.

## Limits

- The change of the machine's zone is proven on Linux in a mount namespace. macOS, Windows and the
  utility process of Electron were not tried.
- No report was compared with the invoice of a vendor.
- Passes that alternate between slow and good at the slowest pace can turn the memory figure unknown
  between them.
- A report made while a zone change moves the rows can place a row in its old hour.
