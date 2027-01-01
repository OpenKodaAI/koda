import { StatusSnapshotSchema, type StatusSnapshotEntity } from '@koda/contracts/entities/status';
import { isRemotePrincipal, type Principal } from '@koda/contracts/principal';
import { toIso, type Clock } from '../kernel';
import type {
  InboxUnread,
  KillSwitchView,
  NeedsYouCount,
  RunningRuns,
  SandboxView,
  TodayUsageSource,
  UsageChips,
} from './ports';
import type { Sampler } from './sampler';
import type { SyncStatus } from './sync';

/**
 * One `StatusSnapshot` (L22 §3.1, §5.1) from real state. A field whose source does not exist yet
 * is unknown, never invented (AGENTS.md rule 12). `remote` is absent until the user set it up. The
 * focus fields belong to one client, so they are not in the shared snapshot (R4416).
 */

export interface SnapshotSources {
  terminals?:
    | {
        activeCount(): number | null;
        ports(): StatusSnapshotEntity['ports'];
        onPortsChanged(fn: () => void): () => void;
      }
    | undefined;
  clock: Clock;
  runs: RunningRuns;
  needsYou: NeedsYouCount;
  inbox: InboxUnread;
  today: TodayUsageSource;
  killSwitch: KillSwitchView;
  sandbox: SandboxView;
  sync?: Pick<SyncStatus, 'view'> | undefined;
  chips?: UsageChips | undefined;
  metrics?: Pick<Sampler, 'current' | 'sampledAt'> | undefined;
  /** This computer and the hosts of the user (L22 §5.7). */
  hosts?: { counts(): { online: number; total: number } } | undefined;
  /** The hosts that work alone, and those that have not heard the newest yet (L22 §5.8). */
  standing?:
    | {
        autonomous(): StatusSnapshotEntity['autonomousHosts'];
        owed(): StatusSnapshotEntity['guardrails']['owedOnHosts'];
      }
    | undefined;
  /** L24. Every change of it is in the change feed. */
  remote?: { snapshot(): StatusSnapshotEntity['remote'] } | undefined;
  version: string;
}

const NO_SYNC = {
  sync: 'none',
  syncDetail: { lastSuccessAt: null, failing: 0, jobs: [] },
} as const;
const MICRO = 1_000_000;
const usd = (micro: number | null): number | null => (micro === null ? null : micro / MICRO);

export function assembleSnapshot(sources: SnapshotSources): StatusSnapshotEntity {
  const running = sources.runs.running().map((run) => ({
    agentId: run.agentId,
    runId: run.runId,
    sessionId: run.sessionId,
    conversationId: run.conversationId,
    startedAt: toIso(run.startedAt),
    activity: run.activity,
  }));
  const today = sources.today.today();
  const metrics = sources.metrics?.current() ?? null;
  const hosts = sources.hosts?.counts();
  const remote = sources.remote?.snapshot();
  const sampledAt = sources.metrics?.sampledAt() ?? null;
  // The parse is the gate: ids and shapes the sources hand over are checked once, here.
  return StatusSnapshotSchema.parse({
    runningAgents: new Set(running.map((run) => run.agentId)).size,
    running,
    needsYou: sources.needsYou.count(),
    todayTokens: today.tokens,
    todayCostUsd: usd(today.billedMicro),
    todayEquivalentUsd: usd(today.equivalentMicro),
    today: {
      inputTokens: today.inputTokens,
      outputTokens: today.outputTokens,
      cachedTokens: today.cachedTokens,
      requests: today.requests,
      cliTurns: today.cliTurns,
      unpricedRequests: today.unpricedRequests,
      estimatedRequests: today.estimatedRequests,
      topModels: today.topModels.map((model) => ({
        modelId: model.modelId,
        label: model.label,
        tokens: model.tokens,
        billedUsd: usd(model.billedMicro),
        equivalentUsd: usd(model.equivalentMicro),
        share: model.share,
      })),
    },
    terminals: sources.terminals?.activeCount() ?? null,
    ports: sources.terminals?.ports() ?? null,
    memoryBytes: metrics?.memoryBytes ?? null,
    cpuPercent: metrics?.cpuPercent ?? null,
    processes: metrics?.processes ?? null,
    hostsOnline: hosts?.online ?? null,
    hostsTotal: hosts?.total ?? null,
    ...(sources.sync?.view() ?? NO_SYNC),
    usage: sources.chips?.chips(sources.clock.now()) ?? [],
    notificationsUnread: sources.inbox.unread(),
    guardrails: {
      killSwitch: sources.killSwitch.isEngaged() ? 'engaged' : 'off',
      sandbox: sources.sandbox.local(),
      owedOnHosts: sources.standing?.owed() ?? [],
    },
    autonomousHosts: sources.standing?.autonomous() ?? [],
    ...(remote ? { remote } : {}),
    version: sources.version,
    sampledAt: sampledAt === null ? null : toIso(sampledAt),
  });
}

/**
 * What a principal may see (L22 §3.2, §7): a remote principal gets no process metrics or ports
 * and `running[].activity` without params (environment details stay on the desktop).
 */
export function forPrincipal(
  snapshot: StatusSnapshotEntity,
  principal: Principal,
): StatusSnapshotEntity {
  if (!isRemotePrincipal(principal)) return snapshot;
  return {
    ...snapshot,
    ports: null,
    processes: null,
    memoryBytes: null,
    cpuPercent: null,
    running: snapshot.running.map((run) => ({ ...run, activity: { key: run.activity.key } })),
  };
}
