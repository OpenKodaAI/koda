# Integration and registry performance

## Composition

Construct `createIntegrationCatalogue` from `src/core/integrations/catalogue` once at boot.
Give `createIntegrationAccounts` from `src/core/integrations/accounts` the same catalogue
and database as the policy service. List reads use a single SQLite snapshot. A displayed
link never replaces grant verification during dispatch. Keep the guarded transport in
`createMcpLauncher` from `src/core/mcp/launch` and close the launcher before the database.
Registry expiry refreshes the exact query and cursor in the background. The next search
sees a successful replacement. An offline search retains the age of the last valid page.

## Reproduction

Run on a machine with the project's dependencies and native SQLite binding installed.
The local measurements use a temporary migrated database, synthetic accounts and
a fake transport. They need no provider key or internet access.

```sh
CI=1 KODA_INTEGRATION_BENCH=local pnpm exec vitest run --project node --reporter verbose \
  src/core/integrations/accounts/views.test.ts \
  src/core/integrations/catalogue/workload.test.ts \
  src/core/mcp/launch/registry.test.ts
```

Measure the first invocation and 50 more calls in each worker. Report nearest-rank
p50 and p95 for the latter. Catalogue construction validates all 40 imported entries
and builds the lookup map. Module loading and whole-Core startup are separate.
The list workload uses 100 copies of the GitHub entry with distinct IDs, two accounts
per entry, two agents and two host grants per account, and every scope overridden.
The registry page contains 30 packages. The deterministic tests also hold an expired
page's refresh open, cancel it, and verify shutdown and failed updates.

## Evidence

The original list prepared three statements and executed a prepared scope lookup for
each catalogue scope. `m5-pf-list-red` reproduced the extra prepares. `m5-pf-reg-red`
reproduced a blocked expired page, failed cancellation isolation and an uncatalogued
error on invalid cached data. In `m5-pf-base` the first list took 28.98 ms and warm
p95 was 19.89 ms. First catalogue construction took 9.78 ms in that run and 9.28 ms
in `m5-pf-parse0`. The first run with per-parse JIT disabled took 6.54 ms
(`m5-pf-parse1`). The same Zod schema and policy checks remain mandatory.

On macOS arm64 with Node 26.10.0, `m5-pf-list1` passed 13 tests and `m5-pf-reg1`
passed nine. `m5-pf-qa1` passed Core type checking, scoped lint and the complexity
check at 12. `m5-pf-core` passed 240 tests, skipping the Windows-only case and
three opt-in workloads. All local runs used the shared queue with at most eight
test workers. No provider credentials, external service or CI changes were involved.

The following values are milliseconds. `m5-pf-dist` repeated the command with
`-t '§8'` in five separate Vitest runs. Warm columns show the range of the five
per-run percentiles. The first call was measured before functional tests in each file.

| Operation       | First p50 | First range |    Warm p50 |    Warm p95 | Target |
| --------------- | --------: | ----------: | ----------: | ----------: | -----: |
| List            |     15.93 | 14.57–16.12 |   4.81–5.12 |   5.82–6.24 |     20 |
| Cached registry |      0.87 |   0.82–0.94 | 0.048–0.052 | 0.105–0.126 |     50 |
| Catalogue       |      6.20 |   5.93–7.73 |   1.00–1.06 |   1.70–2.08 |      5 |

The isolated cold catalogue exceeds the target. `m5-pf-bundle1` independently
built the catalogue entry with Vite SSR and timed the first factory invocation
after module import in 20 fresh Node processes. The median was 6.49 ms and
p95 was 7.23 ms. Preserve schema validation and remeasure the actual boot call
in the composed Core. The local timings do not certify reference release machines.

In `m5-pf-after1`, the first catalogue construction after `openTestCore()`
took 4.32–4.95 ms across 12 fresh processes, with p50 4.49 ms and p95 4.95 ms.
For this comparison, use Vite's SSR build with two inputs, `src/core/api/testing.ts`
and `src/core/integrations/catalogue/index.ts`, the Core contracts alias and test
hooks enabled. Import both entries in each process, open the temporary headless
Core, time only `createIntegrationCatalogue()`, assert 40 entries, then close
the Core. This measures the first catalogue call with other modules initialized.
The tested Core at base `bce9779b` does not yet invoke this factory during boot.
The M5 composition owner must time that call at its final position. M11 owns
reference-machine verification.

## Composed measurements on December 17

Run the first command once per fresh process. The second uses a temporary Electron
profile, an enabled fixture and an independent child launch trace.

```sh
CI=1 KODA_INTEGRATION_BENCH=local pnpm exec vitest run --project node --reporter verbose \
  --silent=false src/core/api/compose/m5-boot-metrics.test.ts
CI=1 KODA_MCP_IDLE_PERF=1 pnpm e2e:electron mcp-management.electron.ts --retries=0 --trace off
```

On macOS arm64 with Node 24.21.0 at `72c0a665` plus these tests, all 12 fresh
processes constructed the catalogue exactly once and returned all 40 entries
twice through the composed client. The factory took 4.56–5.37 ms, median
4.91 ms and nearest-rank p95 5.37 ms. Four calls exceeded 5 ms. The measurement
includes validation and indexing at the real boot call. It excludes module
loading and other boot work. Keep the cold miss with M11 until remeasured.

Both Electron scenarios passed. Reopening the same profile took 545 ms to observe
a window and 1,162 ms to confirm the approved server after unlock. The visible
Core reported 0.078% over 60,003 ms via `app.getAppMetrics`. The independent
cumulative delta of 0.653 CPU seconds corresponds to 1.09% of one logical CPU
or 0.078% across 14. The same process stayed alive with no additional server
launch. Explicit start added exactly one launch and discovery sequence.
This local Core sample is below the 0.5% B11 target in Electron's metric. It
does not establish main or renderer CPU, the B1 startup budget, the W-large
workload or any release platform result. M11 owns those checks.

## Integrated retest at `8c23fff1`

On macOS arm64 with Node 24.21.0, each of 12 fresh Vitest processes
constructed the catalogue inside Core startup and checked the two 40-entry
responses. The factory took 4.687–5.767 ms, median
5.082 ms, nearest-rank p95 5.767 ms. Of these,
7 calls exceeded the 5 ms target.

| Separate workload            | First (ms) | Median (ms) | p95 (ms) | Repeats |
| ---------------------------- | ---------: | ----------: | -------: | ------: |
| Catalogue validation         |      6.810 |       1.132 |    2.063 |      50 |
| Cached registry search       |      1.013 |       0.049 |    0.152 |      50 |
| 100 entries and 200 accounts |     16.580 |       6.013 |    9.268 |      50 |

Run the [session workload](tool-performance.md#composed-session-measurement-on-december-17)
separately from the catalogue, list and registry measurements above.
The cold budget and the broader B1 and B11 measurements remain with M11.

## Integrated measurement at `c7819362`

On macOS arm64 with Node 24.21.0, the 12 fresh processes above measured
a catalogue factory median of 4.849 ms and a nearest-rank p95 of
5.961 ms. 3 of the 12 samples exceeded the 5 ms target.

| Workload                         | First (ms) | Median (ms) | p95 (ms) | Repeats |
| -------------------------------- | ---------: | ----------: | -------: | ------: |
| Session RPC for 500 signed tools |      9.296 |       4.479 |    6.094 |      30 |
| Direct inventory                 |     15.418 |       2.456 |    3.017 |      50 |
| Catalogue validation             |      7.063 |       1.047 |    2.162 |      50 |
| Cached registry search           |      0.968 |       0.044 |    0.115 |      50 |
| 100 entries and 200 accounts     |     14.867 |       5.154 |    6.266 |      50 |

The [composed session](tool-performance.md#composed-session-measurement-on-december-17)
returned 500 tools, then 300 after withdrawal. The direct inventory does
less work than the session RPC. Report the first operation separately
from the repeated ones. M11 still owns the earlier budget misses and
the cross-platform measurements.

The cold window appeared in 540 ms. The server was visible after
unlock at 1149 ms. The same Core process reported 0.079% over
60003 ms with 0.663 CPU seconds on the cumulative counter.
No additional server launched until the explicit start. This sample only
covers the temporary desktop profile and the Core process.
