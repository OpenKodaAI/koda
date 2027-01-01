import type { HostMetrics } from '@koda/contracts/entities/host-capabilities';
import { STREAM_LIMITS } from '@koda/contracts/rpc/feed';
import { KodaError, toIso, Waker, type Clock, type Logger } from '../../kernel';
import type { HostConnections, HostLink } from '../ports';
import { runScript } from '../script';
import { metricsRequest, readMetrics, type CpuTimes } from './read';

/** How often a host is measured (L24b §5.9), and how long one answer may take. */
export const METRICS_MS = {
  watched: 5_000,
  quiet: 60_000,
  /** The load of the processors is a difference, so the first answer has none. */
  second: 1_000,
  timeout: 10_000,
  /** PowerShell on a cold Windows computer. */
  windows: 30_000,
} as const;

interface Measured {
  link: HostLink;
  last: HostMetrics | undefined;
  cpu: CpuTimes | undefined;
  /** How many answers there were. It is the place in the stream. */
  count: number;
  reading: boolean;
  cancel(): void;
}
type Waking = Waker<'changed'>;

/** The numbers of the hosts that are online. Nothing connects for them. */
export function createHostMetrics(deps: {
  links: HostConnections;
  clock: Clock;
  logger: Pick<Logger, 'debug'>;
}) {
  const { links, clock, logger } = deps;
  const hosts = new Map<string, Measured>();
  const watching = new Map<string, Set<Waking>>();

  const wake = (id: string) => watching.get(id)?.forEach((waker) => waker.notify('changed'));

  function plan(id: string, host: Measured, wait: number): void {
    host.cancel();
    host.cancel = clock.setTimer(wait, () => void read(id, host));
  }

  async function read(id: string, host: Measured): Promise<void> {
    if (host.reading) return;
    host.reading = true;
    const { link } = host;
    const { command, input } = metricsRequest(link.platform);
    try {
      // It only looks, so a host that nobody uses still goes idle.
      const options = {
        timeoutMs: METRICS_MS[link.platform === 'windows' ? 'windows' : 'timeout'],
        passing: true,
      } as const;
      const { stdout } = await runScript(link.exec, command, input, options, clock);
      const { metrics, cpu } = readMetrics(stdout, host.cpu, toIso(clock.now()));
      host.last = metrics;
      host.cpu = cpu;
      host.count += 1;
    } catch (error) {
      logger.debug('a host did not say how busy it is', { hostId: id, error });
    }
    host.reading = false;
    if (hosts.get(id) !== host) return;
    wake(id);
    const early = host.last?.cpuPct === null && host.cpu !== undefined && host.count === 1;
    const watched = watching.has(id);
    plan(id, host, early ? METRICS_MS.second : METRICS_MS[watched ? 'watched' : 'quiet']);
  }

  function begin(id: string): void {
    const link = links.current(id);
    if (!link || hosts.get(id)?.link === link) return;
    end(id);
    const host: Measured = {
      link,
      last: undefined,
      cpu: undefined,
      count: 0,
      reading: false,
      cancel: () => undefined,
    };
    hosts.set(id, host);
    plan(id, host, 0);
  }
  function end(id: string): void {
    hosts.get(id)?.cancel();
    hosts.delete(id);
  }
  const unlisten = links.onStatus((id, { state }) => {
    if (state === 'online') begin(id);
    else end(id);
  });

  return {
    /** The last numbers of a host that is online. */
    of: (id: string): HostMetrics | undefined => hosts.get(id)?.last,
    /** How often it answered on this connection. */
    count: (id: string): number => hosts.get(id)?.count ?? 0,
    /**
     * One item for each new answer. It waits while the host is away and goes on with its next
     * connection. `host.offline` when there is none at the start.
     */
    async *watch(id: string, signal: AbortSignal) {
      begin(id);
      const now = hosts.get(id);
      if (!now) throw new KodaError('host.offline');
      const waker: Waking = new Waker(clock);
      const others = watching.get(id) ?? new Set();
      watching.set(id, others.add(waker));
      if (others.size === 1 && now.count > 0) plan(id, now, 0);
      let shown: HostMetrics | undefined;
      let cursor = 0;
      try {
        while (!signal.aborted) {
          const last = hosts.get(id)?.last;
          if (last && last !== shown) {
            shown = last;
            yield { type: 'items' as const, items: [last], cursor: ++cursor };
          } else if ((await waker.wait(STREAM_LIMITS.heartbeatMs, signal)) === 'timeout')
            yield { type: 'heartbeat' as const, at: toIso(clock.now()) };
        }
      } finally {
        others.delete(waker);
        if (others.size === 0) watching.delete(id);
      }
    },
    stop(): void {
      unlisten();
      for (const id of [...hosts.keys()]) end(id);
    },
  };
}
export type HostMetricsSampler = ReturnType<typeof createHostMetrics>;
