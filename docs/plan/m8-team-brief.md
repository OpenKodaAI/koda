# M8 team brief

Read the [work breakdown](m8-work-breakdown.md), decisions R4400 to R4419 of the
[reconciliation log](../spec/logic/RECONCILIATION.md), then L21 and L22. The freeze has contract
0.9.0 with 12 new procedures, one event and four errors, the migration `usage_reports`, the reader
threads of [ADR 0190](../adr/0190-reader-threads.md) and the ports below. All work of one wave
starts from the same commit.

The coordinator owns `src/contracts`, migrations, `core/api/compose.ts`, the router, `Kernel`, build
entries, dependencies and the evidence index. Ask before you need a change there. M8 adds no
dependency.

## Rules

1. **Two kinds of money.** Billed money and the API price of subscription work never meet in a sum,
   a column or a sentence. `null` is unknown and `0` is no work. Use one mapper for the null rule.
2. **The projection equals the ledger.** Change `usage_hourly` only in the transaction that changes
   its raw rows. Frozen buckets never change.
3. **Heavy reads run on a reader.** Register statements in `core/usage/reads.ts` and call
   `ReaderPool.read`. No SQL crosses the thread and no report reads on the Core thread.
4. **Nothing runs for a hidden bar.** No timer, sample or probe without a visible window.
5. **Names, never arguments.** A process has a purpose or an executable name. No command line, path
   or environment reaches a client or a log.
6. Time comes from the injected clock, also in the reader input. A test never waits for real time.

## Wave 1

Start after the freeze. Merge U1, then U2, then B1.

| Owner        | Files                                                                                                    | Cases                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| U1 lifecycle | `core/usage/lifecycle/`, `core/usage/alerts/`, the catalogue job in `core/catalogue`                     | L21 AC 1, 9, 10, 15, 23 and 31, ledger half. L04 AC 31.             |
| U2 reports   | `core/usage/reports/`, `core/usage/reads.ts`, `core/api/routes/reports.ts`                               | L21 AC 13, 16 to 19, 22, 25, 26, 33 and the report half of 9 and 10 |
| B1 bar       | `core/status/`, `core/processes/`, `src/main/app-metrics.ts` and its bridge handler, `core/code` signals | L22 AC 5 to 12, 14 to 17, 20, 24, 29, 31 and 33, Core half          |

- **U1.** `createUsageLifecycle` owns `usage_projection_state`: the first zone, the batches of a zone
  change, retention by whole buckets and the nightly check. Export `bounds()` with the zone that
  reports read now and `frozenBefore`. `createUsageAlerts` reads `usage_window.updated` and
  `usage_window.reset` and serves `limits` and `setAlertRule`. The window history in L04 uses the
  same 60 second rule, so put that comparison in one exported function. Make `usage.today` count
  cache writes as input (R4400). The catalogue refresh writes its `sync_jobs` row through a refused
  connection, a success and a restart. `CatalogueModule` gains `sync: SyncOwner`, whose `runNow`
  starts that refresh.
- **U2.** `createReports(deps: ReportsDeps)` serves the four `reports.*` queries, the export,
  `usage.agentStats` and `usage.costOf`. Each query builds one input for the reader with the bucket
  bounds already computed. The export reads pages of raw rows and writes the file to the blob store
  as it goes, so 100,000 rows need bounded memory. Write the generated ledger of L21 §5.10 once and
  check all eleven invariants on it. Page sessions by start time and id.
- **B1.** `createProcessProbe(platform)` implements `ProcessProbe` for three systems. Parse with
  fixtures of each system and run the real one on the current system. The sampler owns its timer:
  15 s with a visible bar, 2 s with Memory open, none otherwise. `status.syncNow` reads `sync_jobs`
  for the 30 second rule and calls the owners. `FocusedCode` reads the check state that L20 already
  has and starts no request to a forge. Compute the focus fields after the shared snapshot (R4416).

Ports to implement for others: B1 writes `ProcessOwners` and `FocusedCode`, and U1 the `SyncOwner`
of the catalogue. The coordinator already wrote `PlanSource` (`providers.plans`), `NameSource`
(`compose/m8-names.ts`), `SessionFacts` and `StepFacts` (`compose/m8-session-facts.ts`) and the
`SyncOwner`s of repositories (`forge.sync`) and knowledge (`knowledge.sync`). Those of M7 come with
M7. Say in your report which fact is missing in a port.

## Wave 2

| Owner     | Files                                                          | Cases                                                              |
| --------- | -------------------------------------------------------------- | ------------------------------------------------------------------ |
| V1 client | `features/reports/`, `features/statusbar/`, `services/`, mocks | L22 AC 33 on screen, store row 19, removal of `KodaServices` (L30) |

- Read each report through its query key and the `usage` topic. Delete the mock series, the scaled
  filters, the synthetic session steps and `views/reports.ts`. The mock Core computes reports from
  its own ledger, with the same null rule.
- Show both kinds of money with their own label, "Some calls have no price" with the count, the age
  of an old sample and "not enough data" for a projection. Agent screens gain the API price of
  subscription work and the partial mark.
- Strings in both languages. Check the three accessibility passes and the empty workspace.

## Evidence

Name each test after its criterion (`L21 AC 13: …`). Write the failing test first when you correct
shipped code. Report the commands you ran with counts, the files over 250 lines, every departure
from the L-doc with the text you changed, and what you could not verify. Close timers, threads,
statements and event subscriptions at shutdown and prove it with one test for each owner.

Limits: one worker for your tests and no more than one heavy command on the machine. Take the global
lock for a full project run. Do not push, do not stash and stay in your worktree.
