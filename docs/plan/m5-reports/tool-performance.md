# MCP inventory performance

## Scope and reproduction

Use `createMcpTools` from `src/core/mcp/tools` once per Core. Its synchronous
`approved({ scope: { agentId, projectId } })` accepts an optional project and
an optional top-level `name`. Keep the same instance across reads. Recheck
grants, account eligibility and the actual definition at dispatch. Reindex
through the owner path, which keeps reviewed definitions during reauthorization.

The test calls `createInventory` from `src/core/mcp/tools/inventory` directly.
It seeds 200, 200 and 100 reviewed user tools in a temporary migrated SQLite
database using production definition, acceptance and storage functions. The
fixture uses short descriptions, one string parameter and a read-only hint.
No server starts. A new inventory performs each first read on the already open
database, followed by 50 reads on the same instance. The exact-name lookup
matches one tool on the second server. Throughput includes the sampling loop
after the first read. Latencies are milliseconds with nearest-rank percentiles.

```sh
CI=1 KODA_MCP_INVENTORY_PERF=1 pnpm exec vitest run --project node \
  --reporter verbose --silent=false src/core/mcp/tools/inventory.test.ts -t "measures scoped"
```

## Measurements

macOS arm64, Node 26.10.0, Vitest 5.1.2. The local queue reported an eight-worker
ceiling. The isolated measurement selects one test file.

| Read | Run               | First |  p50 |  p95 | Reads/s |
| ---- | ----------------- | ----: | ---: | ---: | ------: |
| List | Baseline c00d7997 | 12.81 | 6.25 | 7.62 |     162 |
| List | 1                 | 13.34 | 2.31 | 2.92 |     418 |
| List | 2                 | 12.68 | 2.26 | 2.92 |     425 |
| List | 3                 | 13.95 | 2.37 | 3.11 |     408 |
| Name | Baseline c00d7997 |  2.00 | 2.05 | 2.79 |     465 |
| Name | 1                 |  3.12 | 0.26 | 0.34 |    3411 |
| Name | 2                 |  3.13 | 0.25 | 0.26 |    4003 |
| Name | 3                 |  3.26 | 0.26 | 0.30 |    3686 |

The L15 §8 target of 5 ms holds for repeated isolated reads at p95.
The first full list exceeds it. A concurrent eight-file run also reached
5.33 ms at p95. The first exact lookup grew by about 1 ms. A changed server
or a selection displaced by another query can require full verification again.
The M5 session registry owner should measure the composed path and carry cold
verification and loaded latency into M11 profiling. Boot, the session registry,
signed dispatch, third-party accounts and other platforms remain unmeasured here.

## Evidence

- `m5-ip-red` reproduced two failures on the baseline. An expired default
  account remained visible and concurrent deletion interrupted a read.
- `m5-ip-base` and `m5-ip-perf` recorded the isolated baseline and three runs.
  `m5-ip-green` passed 39 tests across eight files, lint and Core type checking.
- `m5-ip-final` covers the full tools directory including the manual risk
  raise and altered approval case, the opt-in workload, complexity review,
  lint and Core type checking. `m5-ip-docs` checks formatting.

## MCP Apps inventory

The model uses `approved({ scope, name })`. A frame resolver derives the
producing server from the trusted frame binding and uses
`approved({ scope, name, appServerId })`. Missing visibility permits both.
An invalid list permits neither. Preserve the same server on replay.
The signed index contains both audiences. For a shared name, its preferred
metadata belongs to a model-visible tool if available. Search results still
need a fresh, agent-specific definition. Internal sync retains model visibility
and its read-only checks.

The installed MCP Apps SDK 2.0.4 documents those audiences in
`McpUiToolMeta.visibility`. The local tests cover inventory and internal
dispatch only. Electron frame isolation, gestures, composed tool search,
real signing and end-to-end replay remain integration checks.

- `m5-ip-app-red` reproduced ten failures including malformed visibility
  accepted by internal dispatch and app inventory crossing account boundaries.
- `m5-ip-app-preference-red` isolated the remaining shared-name regression.
  The app-only default displaced the available model description.
- `m5-ip-app-green` runs the eight tool suites, the inventory workload,
  formatting, complexity, ESLint and Core type checking.

## Composed session measurement on December 17

The [session workload](../../../src/core/api/compose/m5-session-metrics.test.ts)
uses the production composition with three local stdio peers. They contribute
200, 200 and 100 signed tools. Each request observes 500. Withdrawing the
first server leaves 300. A separate instrumented request observed 500
distinct rows in one batch and no single-row calls in every series.

```sh
CI=1 KODA_MCP_SESSION_PERF=1 pnpm exec vitest run --project node \
  --no-file-parallelism --reporter verbose --silent=false \
  src/core/api/compose/m5-session-metrics.test.ts
```

| Session RPC           | First (ms) | Median (ms) | p95 (ms) | Repeats |
| --------------------- | ---------: | ----------: | -------: | ------: |
| Base `72c0a665`       |     24.766 |      12.503 |   14.941 |      30 |
| `cb66ee1f`, series 1  |      8.660 |       4.454 |    5.649 |      30 |
| `cb66ee1f`, series 2  |      9.546 |       4.782 |    6.455 |      30 |
| `cb66ee1f`, series 3  |      8.633 |       4.153 |    5.750 |      30 |
| Integrated `8c23fff1` |     11.415 |       5.305 |    7.525 |      30 |

The first read and the slow tail still exceeded the 5 ms budget on the topic
branch. M11 owns the first call, sustained p95 and measurements under load.
Run the same command before and after any subsequent optimization. The
repeated measurement excludes the first call. These local macOS arm64
measurements used Node 24.21.0. They are sensitive to competing processes.

The [snapshot decision](../../adr/0132-session-tool-totals.md) addresses a
separate correctness problem. A second SQLite connection disabled one
server and loaded one tool on a different server in a single write. The
control observed 499 pending, which was never a committed state. The new
test requires 500 on the current read, 299 on the next and stable counts
across unrelated writes. It verifies a further decrease to 298 on a signed
override and a return to 299 after restoration.
