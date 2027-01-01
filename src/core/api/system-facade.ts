import type { Activity } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { Boot, Hello, SystemInfo } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { KodaError, type Clock, type EventBus, type KernelEvents } from '../kernel';
import { defaultFreeDiskBytes, type ChangeFeed } from '../db';
import type { Lifecycle } from './lifecycle';
import type { CoreHost, EventLoopMonitor, ProcessStats, StreamRegistry } from './ports';
import type { SystemFacade } from './routes/system';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

/**
 * L01 §5.9: before 1.0 a client needs the same `0.<minor>`; from 1.0 the same major. A version
 * that does not parse is incompatible.
 */
export function isCompatibleContract(core: string, client: string): boolean {
  const c = SEMVER.exec(core);
  const k = SEMVER.exec(client);
  if (!c || !k || c[1] !== k[1]) return false;
  return c[1] !== '0' || c[2] === k[2];
}

/** `Activity` with nothing running: what M1 reports, since runs, terminals and computer use arrive later. */
export const IDLE_ACTIVITY: Activity = {
  runningRuns: 0,
  waitingRuns: 0,
  queuedRuns: 0,
  heldRuns: 0,
  activeTerminals: 0,
  activeComputerUse: false,
  keepAwake: false,
};

export const realProcessStats: ProcessStats = {
  rssBytes: () => process.memoryUsage.rss(),
  cpuMicros: () => {
    const usage = process.cpuUsage();
    return usage.user + usage.system;
  },
};

export interface SystemFacadeDeps {
  clock: Clock;
  bus: EventBus<KernelEvents>;
  feed: ChangeFeed;
  streams: StreamRegistry;
  lifecycle: Lifecycle;
  dataDir: string;
  safeMode: boolean;
  coreVersion: string;
  buildId: string;
  platform: string;
  arch: string;
  startedAt: number;
  info(): SystemInfo;
  hello(principal: Principal): Hello;
  boot(principal: Principal): Promise<Boot>;
  activity(): Activity;
  host: CoreHost | undefined;
  eventLoop: EventLoopMonitor | undefined;
  processStats: ProcessStats;
  freeDiskBytes: ((dir: string) => number | undefined) | undefined;
}

/** The `system.*` facade of `routes/system.ts` (L01 §3.3). */
export function createSystemFacade(deps: SystemFacadeDeps): SystemFacade {
  const uptimeMs = (): number => Math.max(0, deps.clock.now() - deps.startedAt);
  const lagMs = (): number => deps.eventLoop?.lagMs() ?? 0;
  return {
    clock: deps.clock,
    bus: deps.bus,
    feed: deps.feed,
    streams: deps.streams,
    info: deps.info,
    hello(principal, contractVersion) {
      if (!isCompatibleContract(CONTRACT_VERSION, contractVersion)) {
        throw new KodaError('contract.incompatible', {
          params: { core: CONTRACT_VERSION, client: contractVersion.slice(0, 64) },
        });
      }
      return deps.hello(principal);
    },
    boot: deps.boot,
    health: () => ({
      state: deps.lifecycle.state,
      uptimeMs: uptimeMs(),
      eventLoopLagMs: lagMs(),
      // better-sqlite3 runs every write synchronously on the Core thread: nothing ever waits.
      dbWriterQueue: 0,
      activeStreams: deps.streams.count(),
    }),
    activity: deps.activity,
    leaveSafeMode() {
      if (!deps.safeMode) return;
      if (!deps.host) throw new KodaError('core.no_host', { detail: 'system.leaveSafeMode' });
      deps.host.restartNormally();
    },
    version: () => ({
      coreVersion: deps.coreVersion,
      contractVersion: CONTRACT_VERSION,
      buildId: deps.buildId,
      platform: deps.platform,
      arch: deps.arch,
    }),
    metrics() {
      const free = (deps.freeDiskBytes ?? defaultFreeDiskBytes)(deps.dataDir);
      const up = uptimeMs();
      const cpuMs = deps.processStats.cpuMicros() / 1_000;
      return {
        uptimeMs: up,
        rssBytes: Math.max(0, Math.round(deps.processStats.rssBytes())),
        cpuPercent: up > 0 ? Math.max(0, (cpuMs / up) * 100) : 0,
        eventLoopLagMs: lagMs(),
        runningRuns: deps.activity().runningRuns,
        diskFreeBytes: free === undefined ? null : Math.max(0, Math.floor(free)),
      };
    },
  };
}
