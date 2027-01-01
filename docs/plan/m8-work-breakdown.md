# M8: reports and status bar

Planning baseline `14ad068c`, the M7 contract freeze. See the [handoff](handoff.md) and the
[M7 breakdown](m7-work-breakdown.md) for inherited work.
[L21](../spec/logic/L21-usage-cost-reports.md) and [L22](../spec/logic/L22-status-bar.md) own the
detailed behavior. Decisions R4400 to R4419 below enter the
[reconciliation log](../spec/logic/RECONCILIATION.md) with the contract freeze. All exit checks are
open.

## 1. Baseline and risk

| Measure      | State before M8                                                                                              | M8 target                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Contract     | 0.8.0 after M7 with 540 production paths.                                                                    | 0.9.0 with 552. Twelve additions, one changed result, no removal.      |
| Renderer     | 31/32 stores after M7 with row 19 open. Seven `useResource` call sites.                                      | 32/32. No call site. `KodaServices` and the legacy adapters are gone.  |
| Usage module | Ledger, cost, spend, `usage.today` and the internal `UsageReader`.                                           | Reports, projection, plan cost, alerts, retention and the zone change. |
| Status       | Runs, needs you, today, kill switch, terminals and local ports. Process metrics, sync and chips are unknown. | Every field of L22 §3.1 that does not need a host.                     |
| Storage      | No reader thread. Search, backups and integrity checks run on the Core thread.                               | A reader pool that serves reports and session usage.                   |

| Risk                                                        | Response                                                                                                          |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A report slows down running agents.                         | Run every report statement on a reader. Prove it with the connection id, the event loop delay and a write budget. |
| A changed time zone makes budgets wrong during the rebuild. | Move each row between buckets in one transaction, so that the projection always equals the raw rows (R4401).      |
| A missing price appears as zero.                            | Apply the null rule in one shared mapper. Property tests compare every aggregate with the raw rows.               |
| A process probe costs more than what it reports.            | Stop with no visible window. Bound each pass. Measure the Core CPU on three platforms.                            |

## 2. Decisions

| #     | Topic                      | Decision                                                                                                                                                                                                                                                                                                                         |
| ----- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4400 | Cached tokens              | Count only cache reads as cached and count cache writes as input, as L21 §5.9 defines. The shipped `usage.today` adds writes to cached tokens and would disagree with the report of the same day.                                                                                                                                |
| R4401 | Time zone change           | Do not rebuild the projection beside the ledger. In batches, move the contribution of each raw row from its old bucket to its new one in the same transaction as its two derived columns. Reports and budgets stay equal to the raw rows after every batch. Persist the target zone and the cursor, and resume at start.         |
| R4402 | Automatic zone             | Compare the resolved zone with the stored one at start and when the setting or the machine zone changes. A machine that moved while Koda was closed also needs the change.                                                                                                                                                       |
| R4403 | Retention boundary         | Delete raw rows by whole buckets and store the first bucket that is still complete. That stored bound decides which rows are frozen and when an answer is `truncated`. The setting alone cannot, because a user can raise it after a deletion. A row that would move into a frozen bucket during a zone change stays put.        |
| R4404 | Truncated export           | `reports.export` returns `truncated` like `usage.costOf`, as L21 §5.7 asks. It is a command, because it stores a file.                                                                                                                                                                                                           |
| R4405 | Projection window          | Use the local dates of this month among today and the six days before. Divide by the days that have elapsed in that window, at least 1. Today counts as the elapsed fraction.                                                                                                                                                    |
| R4406 | Hourly series              | Return one point for each distinct bucket. A day that repeats an hour gives 23 points, and the point of that bucket covers both hours.                                                                                                                                                                                           |
| R4407 | Alert period               | Treat reset times up to 60 seconds apart as the same period, in the alert state and in the window history. A runtime can compute the reset from a relative delay, and each report would otherwise start a period and alert again.                                                                                                |
| R4408 | CSV cells                  | Prefix a text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return with an apostrophe. Labels come from users and vendors, and a spreadsheet would run them as formulas. Columns have fixed English names.                                                                                                       |
| R4409 | Report timeout             | Give the caller its error after 5 seconds and let the thread stop at its next check. A thread that is still busy 5 seconds later is replaced. `terminate()` waits for the running statement, so it would not free anything.                                                                                                      |
| R4410 | Session status             | Map `interrupted`, `cancelled`, `paused` and `held` to `stopped`, and every waiting state to `running`. A session without a run left in history is `completed`.                                                                                                                                                                  |
| R4411 | Names of processes         | `status.processes` returns the registered purpose of a process that Koda started, else the base name of its executable. It never reads arguments. L22 §7 allowed only identifiers, time and memory.                                                                                                                              |
| R4412 | Windows process tree       | Keep one PowerShell process open while the sampler runs and ask it for one `Win32_Process` pass per sample, with parent, working set and CPU times. Starting PowerShell for each sample would pass the 500 ms limit. `@vscode/windows-process-tree` compiles at install on every platform and adds a third native addon to sign. |
| R4413 | Synchronization on request | Give each owner a `SyncOwner` port with `runNow`. Setting `next_due_at` alone starts nothing, because each owner has its own timer. The port refuses a job that ran less than 30 seconds ago.                                                                                                                                    |
| R4414 | Catalogue job              | L04 creates and updates `catalogue:models.dev`. No code writes that row today.                                                                                                                                                                                                                                                   |
| R4415 | Offline                    | Use the online state that main sends with `network.changed`. Before the first message, ask through `os.appMetrics`. Unknown is not offline.                                                                                                                                                                                      |
| R4416 | Focus fields               | Compute `branch`, `worktreeId` and `ci` for each client, after the shared snapshot. A device receives the branch and check state of its own focus and nothing from another window.                                                                                                                                               |
| R4417 | Deleted names              | A deleted agent keeps its tombstone name and a removed project its last known name. When neither exists, return the id with a null label, and let the screen translate "Deleted agent" or "Removed project".                                                                                                                     |
| R4418 | Drawer steps               | Read the kind of a step from its stored tool calls. An unavailable tool journal gives `tool`, never a guess from text.                                                                                                                                                                                                           |
| R4419 | Reader pool                | Build the pool of L02 §5.3 in `core/db` now. Reports use it first. Search, backups and integrity checks move in M11, where their budgets are measured.                                                                                                                                                                           |

## 3. Freeze

### 3.1 Contract 0.9.0

- `reports.usage`, `reports.series`, `reports.sessions`, `reports.sessionSteps`, `reports.limits` and
  `reports.export`.
- `usage.agentStats`, `usage.costOf` and `usage.setAlertRule`.
- `status.syncNow`, `status.openPort` and `status.processes`.
- `agents.get` fills the ledger fields of `stats` that M7 left unknown.
- `views/reports.ts` takes the shapes of L21 §9.1. Its `StatusSnapshot` is deleted for the wire type.
- Topics `usage`, `status` and `providers` invalidate them. `reports.*` are heavy queries.

Persisted event: `usage_alert.triggered`. Bus event: none. `usage.mirror_flagged` waits for M10.
Errors: `usage.invalid_filter`, `usage.not_found`, `usage.report_timeout` and
`status.port_not_listed`.

### 3.2 Storage

One migration, `usage_reports`: `usage_alert_rules`, `usage_alert_state` and the single row table
`usage_projection_state (zone, target_zone, cursor, frozen_before)`. The first start fills `zone`
from the resolved zone. An export and a restore keep the three: an old alert row names an old period,
so it holds back nothing.

### 3.3 Ports

| Port              | Owner     | Consumer | Contract                                                                                    |
| ----------------- | --------- | -------- | ------------------------------------------------------------------------------------------- |
| `ReaderPool.read` | core/db   | usage    | `read(module, name, input, signal)`. Registered statements only. No SQL crosses the thread. |
| `PlanSource`      | providers | usage    | Plan periods that overlap a range, the current windows and seven past windows.              |
| `NameSource`      | compose   | usage    | Names of agents, tombstones, projects and connections.                                      |
| `SessionFacts`    | sessions  | usage    | Title, lead agent, start, active seconds and status of up to 100 sessions.                  |
| `StepFacts`       | engine    | usage    | Steps of a session with start, end, result and the names and classes of their tool calls.   |
| `ProcessProbe`    | processes | status   | One pass over the process table with parent, resident bytes and CPU time.                   |
| `ProcessOwners`   | processes | status   | Owner and purpose of each child that Koda started.                                          |
| `SyncOwner`       | five      | status   | `kind` and `runNow(ids?)`, which answers how many jobs started.                             |
| `FocusedCode`     | code      | status   | Branch, short commit and check state of one worktree, with a change signal.                 |

## 4. Work packages

| Owner | Wave | Folder                                              | Criteria                                                        |
| ----- | ---: | --------------------------------------------------- | --------------------------------------------------------------- |
| U1    |    1 | `core/usage/lifecycle`, `core/usage/alerts`         | L21 AC 1, 9, 10, 15, 23, 31. L04 AC 31.                         |
| U2    |    1 | `core/usage/reports`                                | L21 AC 13, 16, 17, 18, 19, 22, 25, 26, 33.                      |
| B1    |    1 | `core/status`, `core/processes`, `main` app metrics | L22 AC 5 to 12, 14 to 17, 20, 24, 29, 31 and 33, the Core half. |
| V1    |    2 | `features/reports`, `features/statusbar`, mock Core | L22 AC 33 on screen, row 19, L30 removal of `KodaServices`.     |

The coordinator owns contracts, the migration, the reader pool, `SyncOwner` in the five modules,
composition and the router. Wave 2 starts after U2 merges.

| Criterion         | Test level     | Evidence                                                                                   |
| ----------------- | -------------- | ------------------------------------------------------------------------------------------ |
| L04 AC 31         | module         | The row through `running`, `idle` and `failing` with a refused connection                  |
| L21 AC 1          | composed       | One table over the 17 purposes and their real callers, with routing and automation from M7 |
| L21 AC 9          | module, report | Two rows in one turn and the two CLI turns in the report                                   |
| L21 AC 10         | module, report | Differences, a restart and a counter that went backwards, compared with the report         |
| L21 AC 13         | unit           | Each money component to the micro-USD                                                      |
| L21 AC 15         | module         | A change halfway, a crash between batches and budgets read between batches                 |
| L21 AC 16         | module         | An empty period and a period without a price                                               |
| L21 AC 17         | composed       | Row count, two money columns, escaped labels and 100,000 rows with bounded memory          |
| L21 AC 18         | module         | New sessions during paging and equal start times                                           |
| L21 AC 19         | composed       | A real run with each kind of step                                                          |
| L21 AC 22         | module         | Half a month, no price and a removed credential                                            |
| L21 AC 23         | module         | One period, a restart, two credentials, a jittered reset and an unknown window             |
| L21 AC 25         | module         | Four subjects, before and after a deletion                                                 |
| L21 AC 26         | property       | Each row of three breakdowns                                                               |
| L21 AC 31         | module         | A shorter retention, a longer one afterwards and a zone change                             |
| L21 AC 33         | module         | Null points and the first minutes of a month. The event check waits for M10                |
| L22 AC 5, 6       | module         | Unknown, reported and stale chips                                                          |
| L22 AC 7, 8       | module         | Probe counts on the fake clock                                                             |
| L22 AC 9          | module, Linux  | A fixture tree and the real `/proc`                                                        |
| L22 AC 10, 24     | module         | Clamping and the sum of the categories                                                     |
| L22 AC 11, 12     | module         | Labels, merged listeners and a refused port                                                |
| L22 AC 14, 15, 31 | module         | Each aggregate state, repeated requests and a job without success                          |
| L22 AC 16, 17     | composed       | A real repository, a detached commit and a forge without an answer                         |
| L22 AC 20, 33     | module, screen | Two failures, the next success and the age of a sample                                     |
| L22 AC 29         | composed       | Created, read and snoozed items                                                            |

Retests: L10 AC 13, L18 AC 22 and L19 AC 12 through the public procedures. L21 AC 14 with the
report queries. L22 AC 27 stays with M10, because it needs a host.

## 5. Merge, verification and exit

Merge U1, U2, B1, V1. Follow the rules of the [M7 breakdown](m7-work-breakdown.md) §5.1.

| Workload    | Required observation                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| L21 §8      | `reports.usage` for 90 days over one million rows: ≤300 ms p95. `usage.today` ≤10 ms. `record` ≤0.3 ms.                                       |
| L22 §8      | A sample ≤15 ms of Core CPU on Linux and ≤30 ms elsewhere. A snapshot ≤2 ms. No sample and no timer with a hidden bar.                        |
| Reader      | A write commits in ≤5 ms p99 and the Core loop lags ≤50 ms p99 while two readers run a report of 2 seconds (L02 AC 2, measured again in M11). |
| B14 fixture | Ingestion of the M4 document and a report at the same time. Record the numbers; M11 owns the budget.                                          |

Exit gate, with the evidence in the [exit record](m7-reports/exit.md) that M7 and M8 share:

- [x] Publish the 0.9.0 inventory, the migration, ADR for the reader pool and the port changes.
- [x] Account for the 32 assignments, the retests and four verification references.
- [x] Prove production routes and both contract legs. Recount 32/32 stores and zero legacy calls.
- [x] Compare the report with the ledger of the M6 runtime sessions by purpose and model. Those runs
      use local peers. A comparison with a vendor invoice needs an owner account.
- [x] Close findings with regression evidence and severity counts by round.
- [x] Record serial `pnpm check`, `pnpm format:check`, `pnpm build`, `pnpm test:contract:real`,
      `pnpm e2e --trace off` and Electron smoke. Include coverage and conflict checks.
- [x] Verify Linux, macOS, Windows and contract jobs at the cited revision, with the process probe
      of each platform.
- [x] Update the [handoff](handoff.md), the checklist and the [phase plan](logic-phase.pt-BR.md).

Later owners: M10 adds mirrored rows, hosts, forwarded ports and the remote item. M11 measures B14
and B17 on release hardware and moves search, backups and integrity checks to the readers.
