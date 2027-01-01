# L22 — Status bar

Milestone: M3 (status stream, running agents, needs you, today's numbers, kill switch), M8
(complete bar: process metrics, ports, hosts, sync, usage chips with unknown state), M10 (remote
item).

## 1. Purpose and scope

L22 specifies where every number in the bottom status bar comes from: each `StatusSnapshot` field
and each item of `docs/spec/03-statusbar.md` / `src/renderer/src/features/statusbar` — its source of
truth, update trigger, rate and **unknown** state. It also redefines `sync` for a local-first app
without a cloud, and specifies process-tree CPU/memory measurement.

Out of scope: run states (L06); the needs-you definition and its projection (L25); usage windows and
their sources (L04 §5.11); today's ledger numbers (L21 §5.9.9); git, CI, terminals and listening-port
detection (L20 §5.14); hosts and forwarded ports (L24b); the kill switch and sandbox state (L09);
remote access state (L24); notification delivery (L25). L22 aggregates them, samples what nobody
else owns (process metrics), and streams the result.

Screens served: the status bar and its popovers (Usage, Agents, Needs you, Today, Branch, Terminals,
Ports, Memory, Hosts, Sync, Notifications, kill switch, Remote); the Settings appearance preview of
the bar.

## 2. Data model

L22 persists nothing new except the sync job registry. All other fields are computed from tables
owned by other documents or sampled in memory.

### 2.1 `sync_jobs`

| Column            | Type    | Null | Default  | Notes                                                                                                         |
| ----------------- | ------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `id`              | TEXT PK | no   |          | `<kind>:<target id>`, e.g. `forge:rep_…`, `knowledge:kno_…`, `catalogue:models.dev`                           |
| `kind`            | TEXT    | no   |          | `forge` \| `knowledge` \| `integration-events` \| `task-sync` \| `host-log` \| `host-autonomy` \| `catalogue` |
| `target_id`       | TEXT    | yes  | null     | repo, knowledge item, integration account, task source link, host, or the catalogue source                    |
| `state`           | TEXT    | no   | `'idle'` | `idle` \| `running` \| `failing`                                                                              |
| `last_started_at` | INTEGER | yes  | null     | ms                                                                                                            |
| `last_success_at` | INTEGER | yes  | null     | ms                                                                                                            |
| `last_error`      | TEXT    | yes  | null     | `KodaError.code`                                                                                              |
| `network_error`   | INTEGER | no   | 0        | 1 when the last failure was DNS/connect/TLS/offline                                                           |
| `next_due_at`     | INTEGER | yes  | null     | ms, set by the owning module                                                                                  |

For a forge job, set `network_error` on `net.unreachable` or a timeout identified
by the network layer as a connection timeout. A server response, a rate limit and a
general consumer timeout do not establish that the machine is offline. Use the
reported failure even when a concurrent resource completed successfully. Keep the
retry schedule separate from this flag (L20 §4.4, R3312).

A knowledge or catalogue job follows the same rule (R4420): `net.unreachable`,
`provider.unreachable` and a connection timeout set the flag, and a server that answered with an
error status does not.

Rows are created, updated and removed only by their owners (table in §5.6), each of which updates
its row on start (`running`), success (`idle`, `last_success_at`) and failure (`failing`,
`last_error`, `network_error`) and emits `sync_job.changed { id }` (bus-only). L22 reads them and
offers "Sync now". Index: `(state)`. Rows are machine-local state: a restore or import (L02 §4.4
sealing) deletes every row and each owner recreates its rows on its next run; L22 has no `jobs`
kinds of its own.

### 2.2 In-memory state (Core, `status` module)

- **Base snapshot**: fields shared by every client.
- **Per-subscriber state**: `{ clientId, principal, focus: { conversationId?, worktreeId? },
visible, focused, detail: 'memory' | null, lastSeq }` — `detail` is set while the Memory popover
  is open.
- **Sampler**: process metrics, last sample and timestamp.

## 3. Contract

### 3.1 `StatusSnapshot` (contract version; extends `domain/reports.ts`)

```ts
interface StatusSnapshot {
  runningAgents: number;
  running: {
    agentId: ID;
    runId: ID;
    sessionId: ID;
    conversationId: ID;
    startedAt: ISODate;
    activity: { key: string; params?: Record<string, string> };
  }[];
  needsYou: number;
  todayTokens: number;
  todayCostUsd: number | null; // billed money only (API keys); null = unknown (§5.1)
  todayEquivalentUsd: number | null; // subscription work at API prices; an estimate, never added to todayCostUsd
  today: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    requests: number;
    cliTurns: number;
    unpricedRequests: number;
    estimatedRequests: number;
    topModels: {
      modelId: ID;
      label: string;
      tokens: number;
      billedUsd: number | null;
      equivalentUsd: number | null;
      share: number; // of today's tokens
    }[];
  };
  branch?: string; // absent: no focused worktree
  ci?: 'passing' | 'failing' | 'pending' | 'unknown'; // absent: no checks for HEAD
  worktreeId?: ID;
  terminals: number | null; // null = no source (no PTY registry yet)
  // null = unknown. `localUrl`: where a port of a host is open on this computer (L24b §5.9).
  ports:
    | { port: number; label: string; pid: number | null; hostId: ID | null; localUrl?: string }[]
    | null;
  memoryBytes: number | null; // null = unknown
  cpuPercent: number | null; // 0–100 of the whole machine
  processes:
    | {
        category: 'main' | 'renderer' | 'core' | 'agents' | 'terminals';
        bytes: number;
        count: number;
        cpuPercent: number | null; // share of the whole machine, same scale as cpuPercent
      }[]
    | null;
  hostsOnline: number | null; // null = no host source yet
  hostsTotal: number | null;
  sync: 'synced' | 'syncing' | 'offline' | 'none';
  syncDetail: {
    lastSuccessAt: ISODate | null; // the oldest last_success_at among jobs; null when any job never succeeded or there are none
    failing: number;
    jobs: { kind: string; state: string; lastSuccessAt: ISODate | null }[];
  };
  usage: UsageChip[];
  notificationsUnread: number;
  guardrails: {
    killSwitch: 'off' | 'engaged';
    sandbox: { target: string; status: string } | null;
    owedOnHosts: {
      hostId: ID;
      name: string;
      what: 'kill-switch' | 'uninstall' | 'pause' | 'control';
      count: number;
    }[]; // §5.8
  };
  autonomousHosts: {
    hostId: ID;
    name: string;
    state: 'running-on-its-own' | 'linked' | 'likely-stopped-offline-limit' | 'paused-envelope';
    installed: number;
    lastSyncAt: ISODate | null;
    leaseEndsAt: ISODate | null; // the host's install lease end: last reconcile + autonomy_max_offline_days (R83); null for "until I change it"
  }[];
  remote?: { enabled: boolean; devicesConnected: number; state: string }; // absent when remote access was never set up
  version: string;
  sampledAt: ISODate | null; // last process sample
}
interface UsageChip {
  providerId: ID;
  brand: ProviderBrand;
  name: string;
  plan?: string;
  state: 'reported' | 'stale' | 'unknown';
  windows: {
    id: string;
    label: string;
    used: number | null;
    resetsAt: ISODate | null;
    observedAt: ISODate | null;
  }[];
}
```

`guardrails.sandbox` is the local target's row of L09 `guardrails.state` (`target`, `status` as L09
defines them); `remote.state` takes L24's server state values and `remote.devicesConnected` is `connections` of
L24 `remote.status`. L22 copies them and defines no values of its own.

### 3.2 Procedures

| Name                   | Kind    | Input                                                       | Output                                                                     | Principal      | Errors                                              |
| ---------------------- | ------- | ----------------------------------------------------------- | -------------------------------------------------------------------------- | -------------- | --------------------------------------------------- |
| `status.snapshot`      | query   | `{ focus? }`                                                | `StatusSnapshot`                                                           | remote-allowed | —                                                   |
| `status.watch`         | stream  | `{ clientId, focus?, visible, focused, after?: seq }`       | `{ seq, full: StatusSnapshot } \| { seq, patch: Partial<StatusSnapshot> }` | remote-allowed | `status.too_many_subscribers`                       |
| `status.setFocus`      | command | `{ clientId, conversationId?, worktreeId?, project? }`      | `{ ok }`                                                                   | remote-allowed | —                                                   |
| `status.setVisibility` | command | `{ clientId, visible, focused, detail?: 'memory' \| null }` | `{ ok }`                                                                   | remote-allowed | —                                                   |
| `status.syncNow`       | command | `{ kinds? }`                                                | `{ started: number }`                                                      | remote-allowed | —                                                   |
| `status.openPort`      | command | `{ port, hostId? }`                                         | `{ ok }`                                                                   | local-only     | `status.port_not_listed`, those of a forward (L24b) |
| `status.processes`     | query   | —                                                           | per-process list `{ pid, name, category, bytes }[]` (top 50 by memory)     | local-only     | —                                                   |

`status.watch` sends `full` first (also after any `after` value: status keeps no history, a full
snapshot is small), then `patch` messages that replace whole top-level fields. Remote principals
(`device:`) receive `ports`, `processes`, `memoryBytes` and `cpuPercent` as `null` (no process
metrics leave the desktop, §7), `detail` is ignored for them,
and `running[].activity` comes without params (environment details stay on the desktop). The kill
switch is engaged with L09's `guardrails.engageKillSwitch`; L22 has no command for it.

Consumed — session events (L06): `run.state_changed`, `step.started`; domain events in the L18 §2.6
catalogue or declared bus-only by their owner: `needs_you.changed` (L25), `usage.recorded` (L21),
`usage_window.updated` (L04), `worktree.head_changed`, `checks.updated`, `checks.completed`,
`terminal.exited`, `ports.changed` (L20), `host.status_changed` (L24b), `sync_job.changed` (owners,
§5.6), `guardrails.kill_engaged`, `guardrails.kill_released` (L09); change-feed topics `inbox`,
`guardrails`, `remote`, `terminal:<id>`. Emitted: none (the stream is the output).

## 4. State machines

### 4.1 Process sampler

| State \ Event             | a subscriber becomes visible | all subscribers hidden or gone | a local subscriber sets `detail = memory` | no subscriber has `detail` | tick   |
| ------------------------- | ---------------------------- | ------------------------------ | ----------------------------------------- | -------------------------- | ------ |
| `stopped`                 | `background` (sample now)    | `stopped`                      | `detail` (sample now)                     | `stopped`                  | —      |
| `background` (every 15 s) | `background`                 | `stopped`                      | `detail` (sample now)                     | `background`               | sample |
| `detail` (every 2 s)      | `detail`                     | `stopped`                      | `detail`                                  | `background`               | sample |

Triggers come from `status.setVisibility` (local clients only for `detail`) and stream disconnects
(`system`). When `stopped`, `memoryBytes`/`cpuPercent`/`processes` keep their last values with
`sampledAt` unchanged; a client connecting later gets them marked stale by age (> 30 s → rendered
as unknown, except in `background`, where > 45 s is stale).

### 4.2 Aggregate sync state

| Condition (evaluated in order on every `sync_job.changed` and network change)                                                                                                  | `sync`                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| no rows in `sync_jobs`                                                                                                                                                         | `none`                                                                         |
| main reports the OS offline (`network.changed`, or `os.appMetrics` before the first event; unknown is not offline, R4415), or every job's last attempt has `network_error = 1` | `offline`                                                                      |
| any job `running`                                                                                                                                                              | `syncing`                                                                      |
| otherwise                                                                                                                                                                      | `synced` (with `syncDetail.failing` = jobs in `failing` without network error) |

## 5. Rules and limits

### 5.1 Field sources

| Field / item                             | Source of truth                                                                                                                  | Update trigger                                                                          | Rate                       | Unknown state                                                                                            |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------- |
| `runningAgents`                          | L06 `runs` in state `running` → count of distinct `agent_id`                                                                     | `run.state_changed`                                                                     | push, coalesced 250 ms     | never unknown (Core owns runs)                                                                           |
| `running[]` (Agents popover)             | same runs: `started_at`, latest step's activity key (`tool:<name>`, `thinking`, `replying`)                                      | same + `step.started`                                                                   | 250 ms                     | —                                                                                                        |
| `needsYou` (+ popover list)              | L25's `needs_you` projection: `needsYou.count` and `needsYou.list` (definition owned by L25; task needs-you is a separate count) | `needs_you.changed`                                                                     | 250 ms                     | —                                                                                                        |
| `todayTokens`, `today`                   | L21 `usage.today` (local day, workspace time zone)                                                                               | `usage.recorded`                                                                        | ≤ 1 / s                    | `today.unpricedRequests > 0` marks money partial                                                         |
| `todayCostUsd`                           | `usage.today().billedMicro` — money charged to API keys                                                                          | `usage.recorded`                                                                        | ≤ 1 / s                    | `null` when every API row today is unpriced; partial when `unpricedRequests > 0`                         |
| `todayEquivalentUsd`                     | `usage.today().equivalentMicro` — subscription work at API prices                                                                | `usage.recorded`                                                                        | ≤ 1 / s                    | `null` when every subscription row today is unpriced                                                     |
| `branch`, `worktreeId`                   | focused worktree (§5.2) → its HEAD ref (L20); detached HEAD → short SHA                                                          | focus change, `worktree.head_changed` (L20 watches the worktree's `HEAD` file)          | push                       | absent when nothing is focused                                                                           |
| `ci`                                     | L20 checks for the focused worktree's HEAD commit on its forge                                                                   | `checks.updated`, `checks.completed`, `worktree.head_changed` (L20 polls while pending) | push                       | `unknown` when the forge is unreachable or not signed in; absent when the repo has no forge or no checks |
| `terminals`                              | L20 PTY registry: live PTYs on all hosts                                                                                         | topic `terminal:<id>`, `terminal.exited`                                                | push                       | —                                                                                                        |
| `ports`                                  | §5.4: L20 port detection plus L24b forwarded ports                                                                               | `ports.changed`, `host.status_changed`                                                  | push                       | `null` when L20 reports its probe unavailable                                                            |
| `memoryBytes`, `cpuPercent`, `processes` | §5.3                                                                                                                             | sampler (§4.1)                                                                          | 15 s, 2 s with Memory open | `null` until the first sample or when the probe fails twice in a row                                     |
| `hostsOnline`, `hostsTotal`              | L24b hosts + the local machine (always online)                                                                                   | `host.status_changed`                                                                   | push                       | —                                                                                                        |
| `sync`, `syncDetail`                     | §4.2 over `sync_jobs`                                                                                                            | `sync_job.changed`, main online/offline                                                 | push                       | `none` when nothing syncs                                                                                |
| `usage[]` (chips)                        | L04 `usage_windows` of every connection with a `cli` credential or a `credits` window                                            | `usage_window.updated`                                                                  | ≤ 1 / s                    | chip `state = unknown` with `windows = []` when the CLI reports nothing                                  |
| `notificationsUnread` (+ latest 5)       | L25 `inbox.counts` (unread, not snoozed) and `inbox.latest`                                                                      | topic `inbox`                                                                           | 250 ms                     | —                                                                                                        |
| `guardrails`                             | L09 `guardrails.state`: kill switch, local sandbox status                                                                        | `guardrails.kill_engaged`/`_released`, topic `guardrails`                               | push                       | `sandbox = null` before L09 has probed the sandbox                                                       |
| `remote`                                 | L24 remote server state and connected devices                                                                                    | topic `remote`                                                                          | push                       | absent when remote access was never set up                                                               |
| `version`                                | `app.getVersion()` from main at Core start                                                                                       | boot                                                                                    | once                       | —                                                                                                        |

**As built at M3** (`core/status`, `compose/live.ts`): `runningAgents` and `running[]` read runs in
state `running` only (waiting runs are `needsYou`'s); `running[].activity` is the run's
`agent.activity.*` reference (replying, the open tool, thinking). `needsYou` is a count of the
`needs_you` projection; `notificationsUnread`
is `inbox.counts().all`. `remote` is absent until remote access was set up, and `autonomousHosts` and
`owedOnHosts` come from the autonomy of the hosts since M10. `hostsOnline` and `hostsTotal` count this computer, always online, and the
hosts that are neither archived nor a hidden jump host, on both the Core and the mock (M10; they were
`null` before, adv-m3 #31). The stream recomputes on every change-feed append (leading edge, then at
most once per 250 ms), reads `usage.today` at most once a second between `usage.recorded` events,
and attaches its handlers only while a stream is open. `setVisibility.detail` is stored for local
clients and read by the M8 sampler.

Reset countdowns are not pushed: the snapshot carries `resetsAt`; the renderer derives
`resetsInSeconds` every second while visible. No field is incremented on a timer anywhere.

**Money in the bar (work#10).** The Today item shows `todayCostUsd` only: billed money. A
subscription-only user sees "$0.00", not an API-equivalent figure. `todayEquivalentUsd` appears only
in the Today popover, as "≈ $x at API prices (estimate)", on its own line. The two are never added.

**As built at M8.** `compose/m8-status.ts` gives the stream the sampler, the sync rows, the chips and
the focused worktree. Each part tells when its value changed. The Core computes the focus fields for
each client after the shared snapshot (R4416). `ci` reads what L20 stored. The open pull of the
worktree gives its checks when its head is this commit, else the last run of each pipeline of the
commit does. A failed or cancelled
check gives `failing`, then a running or queued one gives `pending`. A commit without checks has no
`ci` (R4426).

### 5.2 Focus

R2393. Each window reports the project in its current Code route and only
the pull number, pipeline or worktree selected by that route. Ignore invalid
routes. Resolve a branch by the focused worktree id when present and never
choose an ambiguous branch by name. The terminal menu reads the global list
once and uses the live PTY count from the status snapshot when available.

A subscriber's focus is set by the renderer on navigation and each time its connection becomes ready,
and goes in the input
of `status.watch` with each opening, also one that replaces a stream on a live connection after `lagged`,
`resync` or 45 quiet seconds (R4730), because the Core forgets it with the last stream of the window (R4666): the open conversation (its session's
worktree, if a code session) or the open worktree route (`/code/:repo/changes/:worktree`). Focus
precedence: worktree route > conversation's worktree > none. With no focus the Branch item is hidden.
Focus is per client, so two windows can show different branches; the Core computes only the
focus-dependent fields per client.

A visible window on this computer keeps the watch of its worktree and asks L20 once a minute for
its open pull and for the pipelines of the project, not for its lists (R4426). The branch comes from the row of the worktree.
A detached head shows the first 7 characters of its commit. A hidden window and a device start no
work, and read what is stored.

Code navigation may also supply `project: {repoId, number?, pipelineId?}`
on watch and focus. A pull number and pipeline ID are mutually exclusive.
Isolate the state by principal, transport connection and window. One or
more visible desktop subscribers for that window hold one interest in
L20 polling. Reuse it on duplicate focus, release it when hidden, when
leaving the route, on final disconnect and at shutdown. Remote focus
cannot change local polling (R2374).

### 5.3 Process-tree CPU and memory

**Roots.** The Core asks main for `os.appMetrics` (L01 main bridge) at each tick; main is the only
process that may call `app.getAppMetrics()`. It lists Browser (main), Tab (renderers), GPU and
Utility processes (the Core is a Utility). The Core adds the **descendants of its own pid** (CLI
runtimes, MCP stdio servers, git, Playwright browsers). The shells are children of a process of main,
so the Core also adds the pid of each live local terminal and its descendants (R4428).

**Enumerating descendants** (one pass per tick, async, off the hot path):

| OS      | Method                                                                                                        | Per process                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Linux   | read `/proc/[0-9]*/stat` (ppid, utime+stime) and, for its own processes, `/proc/<pid>/statm` (resident pages) | RSS = resident × page size; CPU time from ticks / `CLK_TCK` |
| macOS   | one `ps -A -o pid=,ppid=,rss=,time=,ucomm=` (2 s timeout)                                                     | RSS (KB); cumulative CPU time                               |
| Windows | one PowerShell process that stays open while the sampler runs; one `Win32_Process` pass per tick (R4412)      | working set; kernel and user time                           |

The PowerShell helpers of Windows (this one and the ports of a terminal, L20 §5.14) load their
modules at their start, and from the folder of the system alone. Otherwise the first command searches
every module of the machine, which can take longer than a pass may. The sampler also reads the table
once before it says that it is ready, for at most 30 s (R4839).

On macOS this spawns one `ps` per tick: every 15 s while the bar is visible, every 2 s only while
the Memory popover is open (work#42).

**Metrics.**

- `memoryBytes` = Σ RSS (working set on Windows) of Electron processes + descendants. Shared pages
  are counted once per process, so this over-counts; it matches what OS task managers show per
  process, and the Memory popover says "Resident memory".
- `cpuPercent` = Σ Δ CPU time ÷ (Δ wall time × logical cores) × 100, clamped 0–100 (share of the
  whole machine, so it never exceeds 100). Main sends the share of each Electron process on the same
  scale, from its processor time. Electron's `percentCPUUsage` covers the time since any caller last
  asked (R4427). Per category, the same Δ CPU time is summed over the category's
  members (Electron processes by their type, descendants by §5.3's membership) and reported as
  `processes[].cpuPercent` on the same scale, so the categories add up to `cpuPercent` (± rounding).
  A category whose members' CPU time cannot be read in a tick gets `null`.
- **Categories** (Memory popover breakdown; replaces the fixed shares in `MemoryItem.tsx`):

| Category    | Members                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------- |
| `main`      | Browser, GPU, other Utility processes (network service)                                             |
| `renderer`  | Tab processes (windows, artifact viewers)                                                           |
| `core`      | the Core Utility process (includes its worker threads) and children with L06 owner `git`            |
| `agents`    | children with L06 `processes.owner` `runtime`, `mcp`, `browser` or `tool`, and their descendants    |
| `terminals` | children with owner `terminal` and their descendants (dev servers started in a terminal count here) |

Membership comes from L06's `processes` table (`owner` of each spawned child); a descendant inherits
its nearest known ancestor's category; an unknown descendant of the Core counts as `core`. Empty
categories are omitted.

**Limits.** At most 2,000 descendants walked per tick; a sample taking > 500 ms is dropped and
doubles the interval, up to 40 s (20 s with the Memory list open), which is below the age at which the
window calls the value unknown (§4.1). Each shorter sample halves the interval again, and `stopped`
sets it back (R4675). Two failed samples in a row → fields `null` until
the next success.

### 5.4 Listening ports

M6 binds the local PTY registry to status and quit activity. Live terminals
are counted across owners. An idle registry reports zero terminals and
an empty port list. Unavailable samples remain null. Devices receive no
port details. A change of availability wakes status watchers without any
persistent write (R2382).

Notify status watchers when the live PTY count changes. Stop counting
a process on exit, even while its tab waits for the final screen or for
a tmux status check (R3907). The local exit test covers the process count
while the final screen is pending. AC 27 also needs the remote host source
from L24b in M10 (R4003).

Detection is L20's (§5.14 there: ports owned by terminal process trees and agent shell background
processes, its own sampling cadence, `ports.changed`); forwarded ports from remote hosts are L24b's.
L22 does not probe sockets. It:

- merges L20's list of this computer, its list of each host and L24b's open forwards; IPv4 and IPv6
  listeners on the same port are one entry, and so are a port of a host and its forward (`localUrl`);
  sorted by port; at most 50. A forward to another machine behind the host is not in the list. While
  the ports of this computer are unknown, those of hosts are still shown (R4687);
- builds the display label from L20's `label`: suffixed with ` · <worktree name>` when the process
  belongs to a known worktree, and prefixed with `<host name> · ` for a port of a host;
- serves "Open" (`status.openPort { port, hostId? }`): allowed only for a port in the current list;
  main opens `http://localhost:<port>/` with `shell.openExternal`. A port of a host is forwarded
  first (L24b §5.9), and main opens its `localUrl`. It is `local-only`.

Koda's own listeners (remote server, webhook listener, OAuth loopback, bridge MCP, CDP) are not in
L20's trees and therefore never listed.

### 5.5 Usage chips

- A connection gets a chip when it has a `cli` credential (any state) or an OpenRouter `credits`
  window. API-key and local connections have no chip (nothing to report, L04 §5.11).
- `state = reported` when at least one window has a known `used` observed within 15 min (or a
  request-based source refreshed within its period); `stale` when values exist but are older;
  `unknown` when no window of the default credential has a known `used` (never reported, or reset
  and not reported since, L04 §4.3).
- Ordering and overflow (existing `planStatusBar`): most constrained first by tightest known `used`;
  `unknown` chips sort last and collapse into `+N` first.
- Tones (existing `usageTone`): neutral < 0.8 ≤ warning < 0.95 ≤ danger, computed on known values
  only. These are display tones, not alerts; alert rules are L21 §5.11.
- Unknown chip renders the provider icon and "?" (no bar); the popover says the CLI does not report
  usage limits, with "Manage providers". Stale renders values with "as of {time}" in the popover.
  A time that is not of today gives its day as well, here and for an old sample of Memory (R4676).
- "Refresh" in the popover calls `providers.refreshUsage` (only effective for request-based
  sources; L04).

### 5.6 `sync` redefinition

Koda has no cloud, so `sync` no longer means "synced to a server". It summarises **background
synchronisation with outside sources** that Koda performs:

| Job kind             | Row id                        | Owner | What it syncs                                                        |
| -------------------- | ----------------------------- | ----- | -------------------------------------------------------------------- |
| `forge`              | `forge:<rep_id>`              | L20   | pull requests, checks, issues of connected repos                     |
| `knowledge`          | `knowledge:<kno_id>`          | L13   | connected knowledge sources (daily); an upload only while it is read |
| `integration-events` | `integration-events:<acc_id>` | L18   | polled integration events for triggers                               |
| `task-sync`          | `task-sync:<tsl_id>`          | L17   | two-way pushes and MCP-transport refresh of a Linear or Jira link    |
| `host-log`           | `host-log:<hst_id>`           | L24b  | session event logs from remote Cores                                 |
| `host-autonomy`      | `host-autonomy:<hst_id>`      | L24b  | not written: those runs come with `host-log` (R5170)                 |
| `catalogue`          | `catalogue:models.dev`        | L04   | model catalogue refresh (L04 §5.3)                                   |

"Sync now" (`status.syncNow`) starts every job, or the jobs of the given kinds, through the `SyncOwner`
port of each owner (R4413). A job that started less than 30 s ago does not start again. A due time
alone would start nothing, because each owner has its own timer. The popover lists job
kinds with state and last success. A row stands for something that "Sync now" can start or that is at
work, so an uploaded file has none once it was read or failed (R4669, L13 §2), and a
project without a usable account has none (R4731, L20 §4.4). The popover also shows "{n} failing" when `failing > 0`.

### 5.7 Streaming and coalescing

- Changes to the base snapshot are coalesced per client into one `patch` every 250 ms at most
  (4 messages/s), only when a field actually changed (deep equality per top-level field). The
  stream has latest-value semantics (L01 §5.7): a slow client receives the latest values, not every
  intermediate one.
- A hidden client (`visible = false`) receives patches at most every 5 s, except `needsYou` and
  `guardrails`, which are always sent within 250 ms (they drive the dock badge, notifications and
  the kill-switch indicator).
- At most 16 concurrent subscribers, at most 8 per principal, and remote principals together at
  most 12, so a paired device can never take this computer's last 4 slots
  (`status.too_many_subscribers` beyond that; adv-m3 #12); a stream idle without a heartbeat for
  60 s is dropped (L01 transport heartbeat). A client's window state is forgotten with its last
  stream.
- While a stream is open the Core tracks the next local midnight (workspace zone, L21 §5.6).
  The timer, each dispatch, and `power.resumed` check that boundary. When it passes, the Core
  recomputes the today fields and appends a single `usage` feed row, including after a suspended
  machine misses one or more midnights. A wake also schedules the next midnight from the current
  clock (adv-m3 #10, r2 N5).

### 5.8 Hosts that run on their own (R62)

For each remote-core host with "Run on its own" on (L24b §5.33), `autonomousHosts` carries:

| `state`                        | When (derived from L24b's `hosts`, `host_sync` and `host_installs`)                                                                                                     | Hosts item                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `linked`                       | Core link up                                                                                                                                                            | host dot as today; "N automations installed" in the popover       |
| `running-on-its-own`           | link down, and `leaseEndsAt` is null ("until I change it") or later than now                                                                                            | "<host> is running N automations on its own · last synced <time>" |
| `likely-stopped-offline-limit` | link down and now is past `leaseEndsAt` (L24b §5.33.8: the host stops at its last reconcile + the limit); the desktop cannot see the host, so the wording says "likely" | "<host> has likely stopped (offline limit reached <leaseEndsAt>)" |
| `paused-envelope`              | the last sync reported the budget envelope exhausted: it shows a run of the host that is held with `budget` (L24b §5.33.7)                                              | "<host> paused: autonomy budget used up" with "Raise"             |

When more than one condition holds, `state` is the first in this order: `linked` >
`paused-envelope` > `likely-stopped-offline-limit` > `running-on-its-own` (a host past its lease
whose last sync reported the envelope exhausted shows `paused-envelope`). The one lease time is
`leaseEndsAt` (tasks-usage #15; the separate `offlineLimitAt`, counted from the last link, is
removed because the host stops by its last reconcile, R83). `leaseEndsAt` = the host's lease end, `host_sync.reconciled_at` + `autonomy_max_offline_days` (L24b §4.8 rule 2,
§5.33.8; one lease per host, R83; every install's `hostInstall.leaseEndsAt` in L18 §3.1 is the same
value); the popover lists the host's automations with "runs on <host> until <date> unless it
reconnects", since an install whose lease ran out stops firing on the host. `installed` counts installs whose desired state is `installed` (L18 §5.13.4).
Synced runs appear through L18 (`automation.host_runs_synced` refreshes `lastSyncAt`); install
changes come from `host.automation_install_changed` and the reconcile (R78).

**Owed on hosts** (`guardrails.owedOnHosts`): while a host has not acknowledged the current kill
switch state (L24b §5.26 `kill_switch_sent`), the kill-switch item shows "Will stop work on <host>
when it reconnects"; while uninstalls are owed (L24b §4.8 `uninstall_owed`, §5.33.10), it shows
"<host> may still run N automations until it reconnects"; while a desired pause is owed (`pause`:
the user, an agent pause or archive, a needs-confirmation pause or an auto-pause the host has not
reconciled, R78, L18 §5.13.4) it shows "<host> may still run N paused automations until it
reconnects", and owed control changes such as Start fresh (`control`) "N changes will reach <host>
when it reconnects". `control` also counts runs that the host has to stop and a release of the kill
switch that it has not heard. A host that never had a Core of this desktop is not listed: nothing of
Koda runs there (R5124). The counts are L24b's `HostOwedView` (`uninstalls`, `pausesOwed`,
`controlsOwed`, L24b §3.1), kept current by `host.automation_install_changed` and the reconcile. All are sent within 250 ms like the rest of `guardrails` (§5.7).

## 6. Failure and recovery

| Failure                                              | User sees                                                                  | Recovery                    |
| ---------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------- |
| `os.appMetrics` bridge unavailable (main restarting) | Memory shows "—" after 2 failed samples                                    | next sample                 |
| `ps` missing or timing out (macOS)                   | Memory shows "—" with tooltip "Not available on this system"               | retried at the next sample  |
| L20 port probe unavailable                           | Ports shows "—" with the same tooltip                                      | L20 retries                 |
| Process exits mid-sample (ESRCH, ENOENT)             | nothing                                                                    | skipped for that tick       |
| Forge unreachable                                    | CI glyph `unknown` (neutral) with tooltip                                  | L20 retries                 |
| Core restart                                         | the bar shows the last values dimmed until the new stream's `full` arrives | renderer resubscribes (L01) |
| Clock jump                                           | `resetsAt` and `startedAt` are absolute; countdowns recompute              | —                           |

Errors (catalogue entries, R17): `status.too_many_subscribers` (retryable), `status.port_not_listed`.

## 7. Security

- Remote principals never receive process lists, ports, memory or activity params (§3.2): they
  reveal what the user runs locally and are not needed to supervise agents remotely. A device may
  see `guardrails.killSwitch` and engage it through L09 (devices cannot release it, L09 §4.2).
- `status.openPort` only opens loopback URLs for ports currently listed, from main, via
  `shell.openExternal`; the renderer never builds the URL.
- Process enumeration reads only pid, ppid, cpu time, memory and the name of the executable; no argv
  or environment is read or sent. `status.processes` names a process by what Koda started it for, else
  by its executable (R4411). The window has a text in both languages for each purpose and each Electron
  type, and shows an executable as it is (R4677). Port labels come from L20 (process names), not from command lines.

## 8. Performance

- Idle Core with the bar hidden: no sampling, no timers (only event-driven updates) — L27's "idle ≈
  0% CPU" budget. With the bar visible and the Memory popover closed: one sample per 15 s.
- One metrics tick ≤ 15 ms of Core CPU on Linux, ≤ 30 ms on macOS/Windows (child process exec), all
  async.
- Snapshot assembly for a client ≤ 2 ms; `usage.today` (L21) ≤ 10 ms and at most once per second.
- Renderer: patches and the clock change the bar together and at most once a second (L27 B21);
  `AnimatedNumber` tweens; the clock moves every 5 s, because the bar prints minutes, and only while
  the document is visible.

## 9. UI mapping

| Component / hook                                     | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useStatusWatch`                                     | the `status.watch` subscription and the visibility report. Providers, hosts and repos are not read by the bar. A popover reads its list when it opens (R4503)                                                                                                                                                                                                                                                                                                                                                                                 |
| `useLiveStatus`, `lib/live.ts` (`tick`, `applyLive`) | **deleted**: no simulated increments; countdown derives from `resetsAt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `useStatusModel` `running`                           | from `snapshot.running` with the agent list for names; `busySince`, `loadedAt` fabricated start times deleted Stop in the Agents popover is `runs.stop` (final: no Undo).                                                                                                                                                                                                                                                                                                                                                                     |
| `useStatusModel` `pending`                           | from L25 `needsYou.list` (popover) and `snapshot.needsYou` (count); the agent-mood fallback is deleted                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `UsageChip`, `UsageOverflow`, `UsagePopover`         | read `snapshot.usage`; render `unknown` and `stale`; Refresh calls `providers.refreshUsage` instead of a toast                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `TodayItem`, `TodayPopover`                          | item shows `todayCostUsd` (billed; "—" when `null`); popover: `today` breakdown replaces the fixed `split`, top models from `today.topModels`, a separate "≈ $x at API prices (estimate)" line from `todayEquivalentUsd`, "partial" marker when `unpricedRequests > 0`, "N CLI turns" note when `cliTurns > 0`, and, for each `autonomousHosts` entry whose `state` is not `linked`, a line "does not include work on <host> since <lastSyncAt>" (key `status.today_excludes_host`; its spend reaches the ledger at the next sync, L21 §5.12) |
| `BranchItem`, `BranchPopover`                        | `branch`, `ci` (`unknown` adds a neutral glyph), `worktreeId`; the `sessionIds.length + 2` ahead fallback is deleted (shows "—" while loading)                                                                                                                                                                                                                                                                                                                                                                                                |
| `TerminalsItem`                                      | `snapshot.terminals`; the popover list comes from L20 `terminals.list`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `PortsItem`                                          | `ports` (`null` → "—"); "Open" calls `status.openPort`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `MemoryItem`                                         | `memoryBytes` (`null` → "—"), `processes` breakdown (bytes, count, CPU %) replaces fixed shares; adds `core` row and the total CPU % in the popover header; opening and closing the popover call `status.setVisibility({ detail })`                                                                                                                                                                                                                                                                                                           |
| `HostsItem`                                          | `hosts` list from L24b; per-host autonomy line and state from `autonomousHosts` (§5.8) in the popover; `cloud` kind is not produced (L24b)                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SyncItem`                                           | `sync` + `syncDetail`; "Sync now" calls `status.syncNow`; `none` hides the item; fake timer deleted                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `NotificationsItem`                                  | latest 5 from L25 `inbox.latest`; dot from `notificationsUnread`                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| kill-switch item (new, per L09 §9)                   | `guardrails.killSwitch`; engage calls `guardrails.engageKillSwitch`; release opens L09's confirmation (desktop only); sandbox status in its tooltip; `owedOnHosts` lines (§5.8)                                                                                                                                                                                                                                                                                                                                                               |
| remote item (new, per L24)                           | `remote`; hidden when absent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `status-items.tsx`                                   | `sync = 'none'` omits the Sync entry; Ports omitted when `ports` is an empty list; Terminals and Hosts omitted when `null`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| renderer app shell                                   | sends the focus with each `status.watch`, calls `status.setFocus` on route change and when the connection becomes ready, and `status.setVisibility` on `visibilitychange`/focus/blur                                                                                                                                                                                                                                                                                                                                                          |

The bar derives two things from its own clock: the time to `resetsAt`, and whether the sample is
older than the limit of §4.1. Memory and the processor then show "—" and the popover says since when
they were not measured. No other number changes without an item of the stream. While the Core cannot
be reached the bar keeps its last snapshot, dimmed (R4504).

`ActivitySimulator` and `shared/live` drive nothing in the desktop build (mock transport only).

### 9.1 Contract and view type changes (R18; applied by the coordinator at M3/M8)

1. `StatusSnapshot` (`domain/reports.ts`) as §3.1: add `running`, `todayEquivalentUsd`, `today`,
   `worktreeId`, `cpuPercent`, `processes`, `syncDetail`, `usage`, `notificationsUnread`,
   `guardrails`, `remote?`, `sampledAt`; `todayCostUsd` becomes billed-only and nullable; `ports`
   and `memoryBytes` become nullable; `ci` gains `'unknown'`; `sync` gains `'none'`.
2. The status read is the `status.watch` stream plus `status.snapshot`;
   commands `status.setFocus`, `status.setVisibility`, `status.syncNow`, `status.openPort`,
   `status.processes`.

## 10. Acceptance criteria

1. Starting a fake run moves `runningAgents` from 0 to 1 within 250 ms of `run.state_changed`;
   `running[0].startedAt` equals the run's `started_at`.
2. Two runs of the same agent count as one running agent.
3. Recording a usage event updates `todayTokens`, `todayCostUsd` and `todayEquivalentUsd` within
   1 s; they equal `usage.today()` `tokens`, `billedMicro / 1e6` and `equivalentMicro / 1e6`
   exactly.
4. With no `usage.recorded` events, `todayTokens` never changes (no timer increments; fake clock
   advanced 10 minutes).
5. A `cli` connection with no reported windows yields a chip with `state = unknown` and
   `windows = []`; no window `used` is 0 unless a source reported 0.
6. A window not reported for 15 min becomes `stale`.
7. `setVisibility({ visible: false })` on every subscriber stops the sampler: zero probe executions
   over 60 s (spy).
8. Sampler rates (fake clock): one sample per 15 s while visible with no Memory popover open; one
   per 2 s while a local client has `detail = 'memory'`; back to 15 s when it closes; a `device:`
   client changing `detail` has no effect.
9. Linux: with a fixture `/proc` tree containing the Core, a CLI child (`processes.owner =
runtime`) and a PTY grandchild (`owner = terminal`), `memoryBytes` = Σ RSS of Electron metrics +
   the descendants, and categories are `agents` and `terminals` respectively.
10. `cpuPercent` stays within 0–100 for a fixture with 4 cores and Electron reporting 250% per core.
11. A `ports.changed` fixture from L20 with port 5173 (label `vite`, process in a known worktree)
    yields `{ port: 5173, label: 'vite · <worktree>' }`; IPv4 and IPv6 entries for one port merge;
    L22 itself executes no socket probe (spy).
12. `status.openPort` for a port not in the list fails with `status.port_not_listed`.
13. A `device:` subscriber receives `ports`, `processes`, `memoryBytes` and `cpuPercent` as `null`.
14. Sync: no jobs → `none`; one running → `syncing`; OS offline → `offline`; one failing with a
    non-network error → `synced` with `failing = 1`; L04's catalogue refresh appears as job
    `catalogue:models.dev`.
15. `status.syncNow` marks jobs due; a second call within 30 s runs nothing new.
16. Focus on a worktree emits `branch` = its HEAD branch; a commit that moves HEAD emits a patch;
    detached HEAD shows the 7-character short SHA (64-character SHA repositories included).
17. Forge unreachable → `ci = 'unknown'`; repo without forge → `ci` absent.
18. Patches are emitted at most 4 per second per visible client under a burst of 1,000 events.
19. A reconnect with `after` receives a `full` snapshot first.
20. Probe failure twice in a row sets `memoryBytes = null`; the next success restores a number.
21. A subscription-only fixture day: `todayCostUsd = 0`, `todayEquivalentUsd > 0`; the Today item
    renders "$0.00" and the equivalent appears only in the popover, labelled as an estimate.
22. `needsYou` equals L25's `needsYou.count` after each `needs_you.changed` in a fixture with an
    approval, a form and a held run; a hidden client still receives the change within 250 ms.
23. Engaging the kill switch through L09 sets `guardrails.killSwitch = 'engaged'` in every
    subscriber within 250 ms, hidden clients included; with a fake host unlinked, `owedOnHosts`
    lists it with `what = 'kill-switch'` until the host acknowledges.
24. Per-category CPU: with a fake sampler, the categories' `cpuPercent` sum to the total within 1
    point.
25. An autonomous fake host unlinked for 2 days with `autonomy_max_offline_days` at its default 30
    is `running-on-its-own` with `leaseEndsAt` = its last reconcile + 30 days; the day after
    `leaseEndsAt`, it is `likely-stopped-offline-limit`; at the next link it is `linked` and
    `lastSyncAt` updates after the sync. With a last link one day after the last reconcile, the
    state turns `likely-stopped-offline-limit` at the reconcile-based time, not the link-based one.
    A host past `leaseEndsAt` whose last sync reported the envelope exhausted is `paused-envelope`.
    While it is not `linked`, the Today popover shows its "does not include work on <host>" line.
26. Owed pause (R78): pausing an automation installed on an unlinked fake host adds
    `{ what: 'pause', count: 1 }` to `owedOnHosts` for that host; it disappears after the host
    reconciles. With `autonomy_max_offline_days` = 2, `leaseEndsAt` is the last reconcile + 2 days.
27. `terminals` counts live PTYs on every host: opening two terminals locally and one on a fake
    host gives 3; `terminal.exited` of one gives 2.
28. `hostsOnline`/`hostsTotal`: the local machine counts as one online host; with two fake hosts,
    one `online` and one `offline`, the values are 2 and 3, and `host.status_changed` to `online`
    makes them 3 and 3 within 250 ms.
29. `notificationsUnread` equals L25 `inbox.counts` unread (not snoozed) after an item is created,
    read and snoozed.
30. `remote` is absent before remote access was ever set up; after it is enabled with one device
    connected it carries `enabled = true`, `devicesConnected = 1` and L24's state.
31. `syncDetail`: with two jobs whose `last_success_at` are 10:00 and 10:05,
    `syncDetail.lastSuccessAt` = 10:00; with a third job that never succeeded it is `null`;
    `failing` counts the failing jobs without a network error.
32. `paused-envelope`: an unlinked fake host whose last sync reported the budget envelope exhausted
    shows `paused-envelope` with the "Raise" action, not `running-on-its-own`.
33. Stale process metrics (§4.1): after all subscribers hide, a client connecting 40 s later
    receives the last `memoryBytes` with the old `sampledAt` and renders it as unknown; at 20 s it
    renders the value.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Every request made of this document is applied (L01, L09, L13, L17, L18, L20, L24, L24b, L25, the
pid roles of L06 `processes.owner`; L24b's kill-switch and owed-uninstall texts, §5.8; L02's sealing
question, §2.1). Its own requests are answered: L24b reports
the envelope state (L24b §5.33.9) and has one row for each host (R5170), and L17 owns `task-sync:<tsl_id>` rows (L17 §5.10.5, §5.10.8).

Round 6: L24b's `HostOwedView` carries the owed-pause and owed-control counts read by §5.8.

Round 8 (review 06): tasks-usage #15 (§3.1, §3.2, §5.8, §9, ACs 13, 25, 27–33).

### Contracts (coordinator, at the owning milestone)

- The view and contract type changes of §9.1 (R18) and the error codes of §6 (R17).
- Round 8: `autonomousHosts.offlineLimitAt` is removed (never shipped); message key
  `status.today_excludes_host` (en, pt-BR).
- Beside §9.1: `StatusSnapshot.autonomousHosts` (with `leaseEndsAt`), `guardrails.owedOnHosts`
  (with `what` `pause` and `control`),
  `processes[].cpuPercent`; `sync_jobs.kind` values `task-sync` and `host-autonomy`.
