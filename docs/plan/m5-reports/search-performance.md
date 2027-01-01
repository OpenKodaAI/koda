# Scoped tool search and session inventory

The two signed workloads miss the budgets in L08 §8 and L15 §8. Keep them
open for the M11 Core performance pass. Reading one authorized list instead of
two cuts session work. The verified reader still reads the overlay and
checks the stored MAC and version for each definition. Preserve those checks.

## Reproduction

```sh
CI=1 KODA_TOOL_SEARCH_PERF=1 pnpm exec vitest run --project node --no-file-parallelism \
  --reporter verbose --silent=false src/core/tools/registry/performance.test.ts
```

The local queue capped test concurrency at eight. These measurements ran
serially in one worker on macOS arm64 with Vitest 5.1.2. A migrated
SQLite database contains 500 or 5,000
short definitions plus the search tool. Values are milliseconds for the
first operation on the open fixture, followed by p50 and p95 of 40 repeats.
The broad query `cafe` follows the selective `04999` on the same inventory.
Only the selective query includes first index construction in its first
measurement. Search runs the tool pipeline including limits, previews and
session writes. The fixture clears loaded rows between calls outside timing.

| Workload              | b363c047 first / p50 / p95 | Scoped first / p50 / p95 |
| --------------------- | -------------------------- | ------------------------ |
| native discover       | 5.26 / 1.52 / 2.96         | 3.12 / 0.61 / 1.24       |
| native model          | 6.11 / 4.04 / 6.06         | 2.11 / 1.14 / 1.96       |
| native session        | 6.30 / 5.44 / 9.36         | 0.99 / 0.60 / 0.88       |
| native search 04999   | 23.75 / 17.57 / 27.70      | 22.67 / 7.97 / 9.69      |
| native search cafe    | 23.41 / 21.95 / 32.61      | 9.76 / 9.33 / 10.89      |
| native discover 5000  | 13.75 / 14.35 / 16.91      | 6.61 / 5.91 / 6.59       |
| dynamic discover      | 3.69 / 0.95 / 1.75         | 1.51 / 0.69 / 1.33       |
| dynamic model         | 1.23 / 0.95 / 1.76         | 0.80 / 0.68 / 1.23       |
| dynamic session       | 2.79 / 2.43 / 5.54         | 0.78 / 0.68 / 1.19       |
| dynamic search 04999  | 21.98 / 19.79 / 20.95      | 19.74 / 10.83 / 11.77    |
| dynamic search cafe   | 24.87 / 24.43 / 26.25      | 15.10 / 11.67 / 13.03    |
| dynamic discover 5000 | 8.54 / 9.79 / 10.88        | 7.21 / 7.24 / 8.50       |
| signed discover       | 11.60 / 10.70 / 12.80      | 11.49 / 9.95 / 12.44     |
| signed session        | 21.14 / 21.32 / 24.83      | 9.97 / 9.28 / 11.17      |
| signed search 04999   | Unmeasured                 | 110.67 / 103.90 / 115.89 |
| signed search cafe    | Unmeasured                 | 109.44 / 108.12 / 158.45 |

## Scope and handoff

The harness uses the real registry, layout and search with a fake session
log and guardrails. Native and dynamic isolate registry cost using a test
overlay. Signed adds the real unlocked vault and covered reader with a
fixture adapter. Dynamic definitions come from an independent fixture.
These results exclude the production MCP approval source, profile routing,
third-party accounts, IPC and boot. Remeasure with the composed source
and signed reader after integration. Keep `createToolsModule` from
`src/core/tools`, passing the same settings repository to the registry
and facade. No new public port is required.

- `m5-sp-base` reproduced stale native matches, hidden descriptions changing
  rank, and double admission. Its signed workload covered only listing.
- `m5-sp-first` passed 39 tests including the six opt-in workloads, Core
  type checking and lint. The first native search exceeded 20 ms.
- `m5-sp-final` exercises tools and adjacent composition, including nested
  discovery, grant changes, hidden BM25 terms, load order and overrides.
  It passed 345 tests with eight workers, skipped the six separately run
  workloads and passed Core type checking and ESLint with complexity ≤ 12.
