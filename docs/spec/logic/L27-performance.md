# L27 — Performance

## 1. Purpose and scope

Sets the measurable performance budgets of Koda, the machines and workloads they are measured on,
the techniques every module uses to meet them, and the automated tests and CI gates that keep
them. Budgets apply to the desktop app, the Core (desktop and headless) and the remote PWA.

Not covered: functional behaviour of the features measured (their own documents). Modules cite the
budget they must meet from this document instead of redefining it.

Screens served: all; directly visible in the chat transcript, the status bar, quick search, Reports
and app start.

## 2. Data model

None persisted. Two in-memory structures in the Core:

| Structure   | Contents                                                                                                                                             | Size   |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `perf.ring` | last 600 samples (1 per second, 10 min) of `{ at, eventLoopP99Ms, eventLoopMaxMs, cpuPct, rssBytes, heapUsedBytes, dbWriteMaxMs, dbStatementsSlow }` | ~60 KB |
| `perf.slow` | last 200 slow operations `{ at, kind: 'sql' \| 'rpc' \| 'task', name, ms }` with the SQL text truncated to 200 chars and parameters dropped          | ~60 KB |

`task` is a stall of the event loop over 100 ms, and `rpc` a call over 100 ms that waited for no
person. A second in which the computer slept is no sample (R5361, R5362).

In the repository:

| Path                                               | Contents                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `perf/baselines/<runner-class>.json`               | last accepted value of every counter budget, per runner class (§5.1); changed only by a reviewed commit |
| `perf-history.json` (a cache of CI, not committed) | the last 30 results of every timing budget per runner class, used by the trend alarm (§5.4)             |

## 3. Contract

| Name                   | Shape   | Input → Output                                                                                                                                                                                                                                                       | Principal  | Errors |
| ---------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| `diagnostics.perf`     | query   | `{}` → `{ samples: perf.ring, slow: perf.slow }`                                                                                                                                                                                                                     | local-only | —      |
| `diagnostics.perfLive` | stream  | `{ streamId? }` → one sample per second                                                                                                                                                                                                                              | local-only | —      |
| `diagnostics.mark`     | command | `{ name, atMs }` — renderer timing marks (startup phases, route loads); `name` is a word of the program such as `interactive` or `route:/inbox`, and `atMs` is Unix time. A route is marked when its own screen is on the page, not when the address changes (R5519) | local-only | —      |

Events: `perf.budget_exceeded { metric, valueMs, budgetMs }` emitted at most once per metric per
10 min when a runtime guard (§5.3) trips; it is written to the local log only. It is not a crash and
never enters the opt-in crash upload (L29 §5.9.2, R65), which sends crashes only. No user-facing
notice.

## 4. State machines

None. (Runtime guards in §5.3 are stateless thresholds.)

## 5. Rules and limits

### 5.1 Runner classes and workloads

Budgets are measured on named runner classes, not on personal machines, so every number has an
owner (the CI configuration in L29) and can be reproduced. The `ci-linux` runner class is the machine
of the `linux-ci` tag (L28 §1).

| Id           | Machine                                                                    | Use                                                                                               |
| ------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `ci-linux`   | GitHub-hosted `ubuntu-24.04` (4 vCPU, 16 GB), xvfb with software rendering | every pull request that touches the app, and `main`: counter gates; timing reports                |
| `hosted-mac` | GitHub-hosted `macos-15` (Apple silicon, 3 vCPU, 7 GB)                     | release run in the workflow: indicative timings; counter gates                                    |
| `hosted-win` | GitHub-hosted `windows-2025` (4 vCPU, 16 GB)                               | release run in the workflow, same as `hosted-mac`                                                 |
| `ref-mac`    | a Mac with Apple silicon that the maintainer names in M18                  | reference machine: a person runs `pnpm perf --runner ref-mac`; timing budgets with the raw values |
| `ref-win`    | a computer with Windows 11 that the maintainer names in M18                | reference machine, same as `ref-mac`                                                              |

A hosted runner shares its computer with others, so it is not a reference machine. The table of a run
says in its first line on which machine it ran. Anywhere but on a reference machine its verdict for a
time or for memory is "indicative", never "met" (R5510). No physical computer is a part of a CI gate:
the result of a reference machine goes to manual checklist item M18 (L28 §9).

The optional [local project panel test](../../../src/core/api/compose/m6-code-latency.test.ts)
measures L20 §8 through the composed Core client with one test worker. It changes 1,000
tracked files in a temporary SHA-256 checkout, including one 1 MiB text file. Report the
first request separately and compute the median and p95 from the next 20 requests for
each operation. The diff timer ends at the complete bounded reply. IPC and the first
byte received by the UI require a separate desktop measurement (R3253).

Seeded workloads (`perf/fixtures`, generated deterministically by `pnpm perf:seed --seed 1`):

| Id         | Contents                                                                                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `W-small`  | 6 agents, 20 conversations, 2,000 messages, 5,000 ledger rows                                                                                                                                                                                                       |
| `W-large`  | 40 agents, 2,000 conversations, 200,000 messages (one conversation with 10,000 messages of mixed blocks: 60 % text, 15 % code, 10 % work blocks with 5 tool calls, 5 % diff, 10 % other), 1,000,000 ledger rows, 50,000 knowledge chunks with embeddings, 300 tasks |
| `W-stream` | 3 sessions streaming at 100 tokens/s each from the fake model (L28) with a tool call every 400 tokens                                                                                                                                                               |
| `W-repo`   | a generated git repository with 100,000 tracked files (10 KB average), 2,000 modified and 200 untracked files, 3 untracked files of 20 MiB                                                                                                                          |
| `W-soak`   | activity equivalent to 24 h, run with the fake clock advanced: 144 routine runs, 50 chat runs with tool calls, status sampling for the whole simulated day, 2 terminals with periodic output                                                                        |

### 5.2 Budgets

Each budget has an id used by tests and a **kind**: `counter` values are deterministic (counts,
sizes) and gate CI; `timing` and `memory` values vary with the runner and are report-only on CI
(§5.4). "p95" over 20 runs unless stated.

| Id  | Metric                                                                                                              | Budget                                                                                               | Kind            | How measured                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------ |
| B1  | Cold start to interactive (process start → shell, sidebar and landing route painted with real data, input accepted) | p50 ≤ 1.5 s, p95 ≤ 2.5 s, `W-large`                                                                  | timing          | Electron e2e: process spawn timestamp → `diagnostics.mark('interactive')` after first idle frame |
| B2  | Warm start (OS cache hot)                                                                                           | p50 ≤ 0.8 s                                                                                          | timing          | same                                                                                             |
| B3  | Core ready (DB open, migrations no-op, boot bundle served)                                                          | ≤ 400 ms                                                                                             | timing          | Core marks                                                                                       |
| B4  | First paint with correct theme                                                                                      | 0 frames with the wrong theme                                                                        | counter         | screenshot of first frame vs boot cache                                                          |
| B5  | Route switch, cached data                                                                                           | ≤ 100 ms to content; uncached ≤ 300 ms to skeleton and ≤ 800 ms to content                           | timing          | renderer marks                                                                                   |
| B6  | Streaming under `W-stream` with the chat visible                                                                    | 0 long tasks > 50 ms (counter); p95 frame ≤ 20 ms, ≥ 58 fps average (timing)                         | counter, timing | Chrome tracing in Electron e2e                                                                   |
| B7  | Token-to-screen latency (Core receives delta → glyph painted)                                                       | p95 ≤ 50 ms                                                                                          | timing          | timestamps on deltas + `requestAnimationFrame` probe                                             |
| B8  | Open the 10k-message conversation                                                                                   | ≤ 300 ms to the last 50 messages painted; ≤ 1 messages page fetched before paint                     | timing, counter | renderer marks; RPC count                                                                        |
| B9  | Scroll the 10k-message conversation top to bottom by fling                                                          | DOM nodes in the transcript ≤ 3,000 (counter); p95 frame ≤ 20 ms (timing)                            | counter, timing | `document.querySelectorAll('*').length` scoped; tracing                                          |
| B10 | Renderer memory with the 10k conversation open                                                                      | ≤ 150 MB above baseline                                                                              | memory          | `process.getProcessMemoryInfo` after a collection (R5689)                                        |
| B11 | Idle CPU, window visible, nothing running, animations on                                                            | Core ≤ 0.5 %, main ≤ 0.2 %, renderer ≤ 2 % (≤ 0.5 % with `animateMascots` off), averaged over 60 s   | timing          | `app.getAppMetrics`                                                                              |
| B12 | Idle, window hidden or minimised                                                                                    | renderer schedules 0 timers and 0 animation frames (counter); Core CPU ≤ 0.5 % (timing)              | counter, timing | instrumented `setTimeout`/`requestAnimationFrame` counters; `app.getAppMetrics`                  |
| B13 | Total memory after start, idle, `W-large` (scope below)                                                             | ≤ 450 MB RSS summed over the counted processes; Core heap ≤ 150 MB                                   | memory          | `app.getAppMetrics` + Core `process.memoryUsage`                                                 |
| B14 | Core event-loop delay under `W-stream` + a report query + ingestion of a 20 MB PDF                                  | p99 ≤ 20 ms, max ≤ 50 ms                                                                             | timing          | `perf_hooks.monitorEventLoopDelay`                                                               |
| B15 | **DB stall budget**: any synchronous SQLite call on the Core thread, except `writeDurable` transactions (B28)       | p99 ≤ 4 ms, max ≤ 16 ms; write transaction p95 ≤ 4 ms                                                | timing          | statement timer wrapper in the driver (§5.3)                                                     |
| B16 | Quick search (`mod+K`) on `W-large`                                                                                 | ≤ 100 ms p95 from keystroke to results painted                                                       | timing          | renderer marks                                                                                   |
| B17 | Reports page, 1M ledger rows, 90-day range                                                                          | ≤ 500 ms query (worker), ≤ 800 ms to chart painted; 0 report statements on the Core thread           | timing, counter | marks; connection id                                                                             |
| B18 | Local RPC round trip (renderer ↔ Core, small query)                                                                 | p50 ≤ 2 ms, p95 ≤ 5 ms                                                                               | timing          | contract benchmark                                                                               |
| B19 | Initial renderer JavaScript                                                                                         | ≤ 600 KB gzip for the entry chunk; each route chunk ≤ 250 KB gzip                                    | counter         | build stats                                                                                      |
| B20 | Remote PWA warm open, PWA mobile layer (L28 §5.1) against a headless Core on loopback                               | shell painted from the service-worker precache ≤ 1 s; inbox painted with live data ≤ 2 s             | timing          | marks recorded in the page and read by the Playwright harness (PWA mobile job)                   |
| B21 | Status bar update cost                                                                                              | ≤ 1 tick/s while visible (counter); ≤ 1 ms renderer scripting per tick (timing)                      | counter, timing | tracing                                                                                          |
| B22 | Session event replay to rebuild a 10k-message projection                                                            | ≤ 3 s, in a worker                                                                                   | timing          | Core benchmark                                                                                   |
| B23 | Shutdown with no active runs                                                                                        | ≤ 1.5 s from quit to process exit                                                                    | timing          | e2e                                                                                              |
| B24 | Terminal throughput: one PTY writing 5 MiB/s for 30 s, one client attached                                          | 0 bytes lost; 0 terminal parse calls on the Core thread (PTY host, L20); Core event-loop p99 ≤ 20 ms | counter, timing | byte counts at PTY and client; event-loop monitor                                                |
| B25 | Checkpoint of `W-repo`                                                                                              | ≤ 2 s; untracked files > 10 MiB skipped and listed in the checkpoint record                          | timing, counter | Core benchmark                                                                                   |
| B26 | SSH operations against the OpenSSH fixture on loopback                                                              | connect + auth ≤ 1.5 s p95; `exec` of a no-op ≤ 100 ms p95; SFTP read of 1 MiB ≤ 300 ms p95          | timing          | `ssh` CI job (L29)                                                                               |
| B27 | Memory growth under `W-soak`                                                                                        | Core and renderer heap after forced GC grow ≤ 20 MB each between the 25 % and 100 % marks            | memory          | weekly soak job                                                                                  |
| B28 | Durable write (`db.writeDurable`, L02 §5.3)                                                                         | ≤ 30 ms p95                                                                                          | timing          | statement timer wrapper                                                                          |
| B29 | Desktop capture + resize + encode at 2560×1600 (L23 §8)                                                             | target ≤ 150 ms p95; fixed after the M0 capture-path spike                                           | timing          | Electron e2e with the real capturer (macOS, Windows release runs)                                |

**B13 scope.** Counted: main, the GPU process, one renderer window, the Core with its worker
threads, the network and utility processes Chromium starts by itself. Not counted, each reported on
its own line: the computer-use driver and browsers (L23), MCP servers, agent CLIs, the PTY host
(L20), and the embedding worker, which when loaded has its own allowance of ≤ 250 MB RSS.

**Counter budgets added for the gates (§5.4).** Besides the counter parts above, every perf run
records, per runner class, the number of SQL statements and rows written by each of the ten most
used commands (L28 §5.4 list) and by one representative call of every query that backs a list
screen. These have no fixed number; their budget is the committed baseline.

### 5.3 Techniques (binding on the owning module)

| Area                   | Technique                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Owner                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Startup                | renderer loaded from `app://` with code splitting per page and per dialog of the shell (`lazyPart`, loaded in idle time after `interactive`), the second language as a file of its own (R5509); the boot bundle is L01 `system.boot`, fetched in one RPC; the Core is spawned before the window is created; V8 code cache enabled for the renderer; no synchronous `fs` in main before `ready-to-show`                                                                                                                                | L01, L26, L30                |
| Migrations             | run only when the schema version differs; never on the critical path otherwise                                                                                                                                                                                                                                                                                                                                                                                                                                                        | L02                          |
| Transcript             | virtualised list (variable heights): the rows within 500 px of the view are drawn, and each run of far rows is one empty box with the heights they had when they were last drawn (R5508), without a transition (R5688); messages loaded by cursor pages of 50 around the anchor; per-message store slices and rAF batching as L30 §5.7 specifies; heavy blocks (code highlighting with `shiki`, diffs, charts, Markdown) render lazily when within 1.5 viewports and are memoised by message `rev`; highlighting runs in a Web Worker | L06, L30, chat feature       |
| Streaming              | the Core coalesces token deltas per session into one stream frame per 16 ms (max 60/s) and per remote stream at ≤ 20/s; the renderer applies frames in `requestAnimationFrame`; only the streaming message re-renders                                                                                                                                                                                                                                                                                                                 | L01, L06, L30                |
| Persistence of streams | deltas are never written per token; block snapshots every 500 ms or on block close (L06) in one short transaction                                                                                                                                                                                                                                                                                                                                                                                                                     | L06                          |
| SQLite                 | one writer on the Core thread, WAL, `synchronous=NORMAL` (FULL only inside `writeDurable`, L02), prepared statements cached, every list query backed by an index named in its owning document; reports, search, RAG, FTS and vector KNN, projection rebuilds and `quick_check` run on read-only connections in a worker pool (2 workers, `worker_threads`); ingestion and mirroring write in batches ≤ 500 rows per transaction and yield with `setImmediate` between batches                                                         | L02, L13, L21, L25           |
| Statement guard        | the driver wraps each Core-thread statement with a high-resolution timer; a statement over 16 ms (a `writeDurable` transaction over 60 ms) is written to `perf.slow` and emits `perf.budget_exceeded`; it throws only when `KODA_PERF_STRICT=1`, which CI does not set (an fsync stall on a shared runner is not a code defect). It costs about 0.3 µs a statement (R5360)                                                                                                                                                            | L02                          |
| CPU-heavy work         | document parsing, embeddings (`@huggingface/transformers`), image resize and encoding (L14, L23), diff computation over 1 MB, JSON parse of payloads over 1 MB → worker threads or utility processes, never the Core thread; PTYs and their headless terminal parsers run in the PTY host process with a 5 MiB/s intake cap per terminal (L20)                                                                                                                                                                                        | L13, L14, L20, L23           |
| Idle                   | no polling timers while the window is hidden; status sampling at the cadence L22 sets, never while hidden; scheduler uses one timer to the next due time (L18 §5.1, R4107), not a tick; MCP health checks back off to 5 min when healthy (L15 aligns to this); mascot animation uses CSS animations paused when hidden or `reduceMotion`                                                                                                                                                                                              | L18, L22, L15, design system |
| Lists                  | every growing list is cursor-paged (L00 §4.3); default page 50, max 200; a screen of cards draws the first ones at once and the others in idle moments (R5685)                                                                                                                                                                                                                                                                                                                                                                        | all                          |
| Memory                 | Core caches are bounded LRU (model profiles 2,000 entries, prepared statements 500, rendered Markdown 1,000 messages in renderer); blobs are streamed, never fully buffered above 8 MB                                                                                                                                                                                                                                                                                                                                                | all                          |
| Bundles                | no barrel imports pulling Zod into the web bundle (type-only re-exports, L00 §4.7); icons tree-shaken; `shiki` grammars loaded on demand                                                                                                                                                                                                                                                                                                                                                                                              | renderer                     |
| Checkpoints            | the temporary index is seeded from the real index, so only changed files are hashed; untracked files > 10 MiB are skipped and listed (B25)                                                                                                                                                                                                                                                                                                                                                                                            | L20                          |

### 5.4 Tests and gates

- **Benchmarks** (`pnpm perf`): Vitest bench for Core micro-benchmarks (B3, B15, B18, B22, B25,
  B28) and a Playwright + Electron harness (`_electron.launch`) for B1, B2, B4–B14, B16, B17, B19,
  B21, B23, B24, B29 with Chrome tracing; B20 in the PWA mobile job (L28 §5.1, Playwright mobile
  emulation of the real `pwa` bundle against a headless Core on loopback; a device cannot call
  `diagnostics.mark`, so the page records its own marks). Results written as one JSON per run with every budget id,
  its kind, value and runner class.
- **Counter gate** (CI, every runner class): every `counter` budget with a fixed number must hold,
  and no recorded counter may exceed its committed baseline (`perf/baselines/<runner-class>.json`).
  Failure fails the job. Lowering or raising a baseline is a reviewed commit that updates the JSON.
  B6 counts tasks by the clock on the wall, which also runs while a shared runner gives the processor to
  another machine: the same commit had 0 tasks over 50 ms in one run and one of 57 ms in the next. So a
  run that finds one looks again for the same time, and the lower of the two numbers counts. What the
  window does comes again. The result has both.
- **Timing report** (CI): `timing` and `memory` values are written to the job summary and to
  the history (`perf-history.json`, kept by a cache); they never fail the job. **Trend alarm**: when the median of the last 10 runs of a
  metric on `main` is more than 30 % worse than the median of the 10 runs before them, the job
  posts a warning annotation, and the job `perf-trend` opens (or updates) one issue per metric
  labelled `perf-trend`. A median of zero is compared with nothing. Only that job may write, and it runs
  nothing but `perf/issues.ts`.
- **Release run**: the release workflow runs the full suite on `hosted-mac` and `hosted-win` and keeps
  each result as an artifact of the run (`perf-hosted-mac`, `perf-hosted-win`); no other job waits for
  it. A person adds `ref-mac` and `ref-win` where these computers exist. The result table
  (pass/miss per timing budget, value per memory budget) is attached to manual checklist item M18
  (L28 §9). A timing miss does not block by itself; the maintainer publishing the release records
  in M18 either the fix or the reason it ships.
- **Soak** (`W-soak`, B27): weekly scheduled job on `ci-linux` (≤ 2 h), report-only with the trend
  alarm.
- **Runtime guards in every build**: event-loop delay monitor (p99 over 10 s > 50 ms →
  `perf.budget_exceeded` with the metric `event-loop.p99`, R5361), statement guard (§5.3), long-task observer in the renderer (> 200 ms →
  log with the route).
- **Dev overlay**: `KODA_PERF=1` shows fps, event-loop p99, RSS and the last slow operations in a
  corner overlay (renderer + `diagnostics.perfLive`).
- Perf tests run with the fake model (L28) and seeded workloads only; no network except the
  OpenSSH fixture for B26. A measurement works on a copy of its workload, and that copy is on the disk
  before the measurement begins: the first `fsync` of the app would write it out otherwise (R5819).

## 6. Failure and recovery

| Failure                           | Result                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Counter budget exceeded in CI     | job fails with the metric, value, budget or baseline, and a trace artifact                                                    |
| Timing regression on CI           | warning annotation; `perf-trend` issue when the 10-run trend alarm fires; no failure                                          |
| Timing miss on a release run      | recorded in M18 with fix or reason (§5.4)                                                                                     |
| Runtime guard trips in production | written to the local log; no user notice; no behaviour change                                                                 |
| Worker pool crash                 | the query fails with a retryable error; the pool restarts the worker; 3 crashes in 1 min fall back to a single worker and log |
| Long migration (> 2 s)            | splash shows "Updating your data…" with progress (L02); not counted against B1 for that launch                                |

## 7. Security

Diagnostics never include message content, SQL parameters, anything between the quotes of a statement
(R5362), file paths beyond `~`-relative, or secrets; `diagnostics.*` is `local-only`. Perf fixtures contain synthetic data only.

## 8. Performance

This document is the performance specification; §5 applies.

## 9. UI mapping

| UI                           | Requirement                                                                                                           |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Chat transcript              | virtualised (R5508); `useResource` replaced by paged queries (L30); streaming message isolated in its own store slice |
| `AnimatedNumber`, status bar | updates batched to ≤ 1/s while visible; paused when hidden                                                            |
| Reports                      | queries in the worker; skeleton within 100 ms                                                                         |
| Quick search                 | debounced 50 ms; results from FTS in the worker                                                                       |
| Mascots                      | CSS animations; paused when the window is hidden or `animateMascots` is off                                           |
| Settings                     | **new** hidden "Diagnostics" panel (About → hold `alt` on the version) showing `diagnostics.perf`                     |

No view type changes.

## 10. Acceptance criteria

Criteria without a tag run on `linux-ci` (L28 §1).

1. A perf run on `ci-linux` writes a result for every budget id of §5.2 (except B20, written by the
   PWA mobile job; B26, by the `ssh` job; B27, by the weekly soak job; B29, by release runs); a
   missing id fails the job, and each excepted id is written by its own job, whose run fails on a
   missing id.
2. With a fixture history in which a timing metric's last 10 runs are 35 % slower than the previous
   10, the trend alarm posts the annotation and the job still passes; at 25 % no alarm.
3. Opening the 10k-message conversation fetches one messages page before paint, and scrolling it
   keeps ≤ 3,000 transcript DOM nodes (B8, B9 counters).
4. With the window hidden for 60 s, the renderer schedules no timers and no animation frames
   (instrumented counters stay at 0) — B12.
5. Under `W-stream` with the chat visible, the long-task count above 50 ms is 0 (B6).
6. Adding one SQL statement to any of the ten most used commands makes the counter gate fail until
   the baseline file is updated.
7. The statement guard, given a fake 20 ms statement, writes it to `perf.slow` and emits
   `perf.budget_exceeded` once per 10 min; a fake 40 ms `writeDurable` transaction is not reported;
   with `KODA_PERF_STRICT=1` the 20 ms statement throws.
8. Build stats meet B19; a test fails if `zod` is present in the web entry chunk.
9. Reports over 1M ledger rows execute on a worker connection (asserted by connection id) — B17.
10. Token deltas are not written to `session_events` individually: after `W-stream` for 10 s the
    number of persisted snapshot rows per streaming block is ≤ 21.
11. B24: with a PTY writing 5 MiB/s for 30 s, the bytes delivered to the attached client equal the
    bytes the PTY produced, and the Core thread performs no terminal parse call.
    Compare the payload counted by completed writes with the attached client's count.
    Exclude the start handshake and the producer's final counter. Verify the Core-side
    parser counter with a positive control before timing the stream (R3280).
12. B25: a checkpoint of `W-repo` lists the three 20 MiB untracked files as skipped and stores
    none of them.
13. The memory report of B13 lists counted and not-counted processes on separate lines as defined
    in §5.2.
14. The release workflow runs the suite on `hosted-mac` and `hosted-win` and attaches the result table,
    which calls itself indicative, for the release checklist `[macos-ci]` `[windows-ci]`.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Round 8: B20 (§5.2) is measured by the PWA mobile job, whose layer L28 §5.1 owns; L24 §8 quotes
B20. Nothing is open. The requests to L01 (`diagnostics.*`, coalescing rates), L02 (statement timer, reader pool),
L06 (500 ms snapshots), L20 (checkpoint skip list, `pty-host` cap) and L22 (sampler cadence) are
satisfied in those documents.
