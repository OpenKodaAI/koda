# Speed

`docs/spec/logic/L27-performance.md` has the budgets and the reasons. This folder measures them.

```bash
pnpm perf                  # the jobs `core` and `electron`, one after the other, with a new build
pnpm perf --job core       # one job. The others are soak, pwa, ssh and release
pnpm perf --no-build       # with the build that is in `out/`
pnpm perf --baseline       # writes the counters of this run as the baseline of this runner
pnpm perf:seed             # only makes the workspaces
npx vitest run --config perf/vitest.config.ts perf/core/search.perf.ts   # one file of the Core
```

The result is a table, and `test-results/perf/<time>/` keeps the numbers as JSON. A run fails when
an id has no result, when a counter is over its budget, or when a counter is over its baseline. A
time never fails a run, because it depends on the machine: it is reported, and `issues.ts` tells
when the last ten runs became slower.

| Path         | What it holds                                                                 |
| ------------ | ----------------------------------------------------------------------------- |
| `budgets.ts` | Every budget of L27 §5.2 with its limit. A limit never changes to pass a run. |
| `core/`      | Measurements of the Core in this process, with Vitest and one worker          |
| `electron/`  | Measurements of the built app with a window, with Playwright                  |
| `soak/`      | The memory after a day of work, for the weekly job                            |
| `seed/`      | The workspaces                                                                |
| `baselines/` | The reviewed counters of each runner                                          |
| `gate.ts`    | What fails a run                                                              |
| `trend.ts`   | What an alarm is. `issues.ts` writes it as an issue.                          |
| `result.ts`  | The form of a result. `report.ts` draws the table.                            |

## Workspaces

`seed/index.ts` is what other tests may use. `await seededCopy(SMALL)` gives a data directory that
the test may change, with a `cleanup`. The copy is on the disk already, so no `fsync` of the app
pays for it. `idOf('cnv', 3)` names the third conversation, and `seedTime(Date.now())` is a clock
that fits the data. `LARGE` has the 200,000 messages and the 1,000,000 rows of usage of L27 §5.1. A
workspace is made once for each day and kept in `node_modules/.cache/koda-perf`, because its reports
end with the day.

## A new measurement

1. Give it an id in `budgets.ts` when L27 has a budget for it, and call `record(id, value, n)`. A
   budget of another document goes through `recordOther`.
2. Prove the reason of a fix with a counter: statements, rows, nodes or calls. A time alone does not
   show what was wrong. `core/observed.ts` counts what the Core thread does.
3. Take the time of the machine with it. `pnpm perf` writes the load before and after the run. Close
   other programs: a load over two makes most times too long.

The baseline of the counters changes in the commit that changes the counters. Say there why the new
number is right.
