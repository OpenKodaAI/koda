import { monitorEventLoopDelay } from 'node:perf_hooks';
import { LOOP_WORST, type EventLoopMonitor, type LoopDelay, type PerfProbe } from '../api';

/** How often the timer of `perf_hooks` fires. A delay contains it, and only the rest is late. */
const RESOLUTION_MS = 20;
const NS = 1e6;

/** What is used of `IntervalHistogram`, in nanoseconds. */
export interface DelayHistogram {
  readonly mean: number;
  readonly max: number;
  readonly count: number;
  percentile(percentile: number): number;
  reset(): void;
}

/**
 * How late the event loop of this thread is (L01 §8, L27 §2). Two readers share one histogram,
 * because each of them costs 50 wakeups a second: `lagMs` tells the mean since it was read, and
 * `loop` the worst of the last second.
 *
 * `reset` forgets the delay in progress, so a stall that begins there is in no bucket. It shows as
 * time that no delay accounts for, of which up to two intervals are usual.
 */
export function eventLoopDelay(histogram: DelayHistogram, elapsed: () => number) {
  const covered = () => (histogram.count > 0 ? (histogram.mean * histogram.count) / NS : 0);
  const late = (ms: number) => Math.max(0, ms - RESOLUTION_MS);
  /** Of the windows that are over, and what `lagMs` read already. */
  let past = { ms: 0, count: 0 };
  let read = { ms: 0, count: 0 };
  let from = elapsed();
  return {
    lagMs(): number {
      const now = { ms: past.ms + covered(), count: past.count + histogram.count };
      const count = now.count - read.count;
      const mean = count > 0 ? (now.ms - read.ms) / count : RESOLUTION_MS;
      read = now;
      return late(mean);
    },
    loop(): LoopDelay {
      const now = elapsed();
      const seen = covered();
      const unseen = now - from - seen - 2 * RESOLUTION_MS;
      const { count } = histogram;
      // A quarter less than the rank: the histogram rounds, and a fraction must not go one further.
      const worst = Array.from({ length: Math.min(count, LOOP_WORST) }, (_, longer) =>
        late(histogram.percentile((100 * (count - longer - 0.25)) / count) / NS),
      );
      if (unseen > 0) worst.push(unseen);
      worst.sort((a, b) => b - a);
      const maxMs = Math.max(count > 0 ? late(histogram.max / NS) : 0, unseen, 0);
      const p99Ms = Math.min(maxMs, count > 0 ? late(histogram.percentile(99) / NS) : maxMs);
      past = { ms: past.ms + seen, count: past.count + count };
      from = now;
      histogram.reset();
      return {
        p99Ms,
        maxMs,
        count: count + (unseen > 0 ? 1 : 0),
        worst: worst.slice(0, LOOP_WORST),
      };
    },
  } satisfies EventLoopMonitor & Pick<PerfProbe, 'loop'>;
}

/** The measurements of this process for a composed Core. */
export function processProbe(env: Readonly<NodeJS.ProcessEnv>): {
  eventLoop: EventLoopMonitor;
  perf: PerfProbe;
} {
  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  histogram.enable();
  const elapsed = () => performance.now();
  const delay = eventLoopDelay(histogram, elapsed);
  return {
    eventLoop: { lagMs: delay.lagMs },
    perf: {
      elapsed,
      loop: delay.loop,
      usage() {
        const { user, system } = process.cpuUsage();
        const { rss, heapUsed } = process.memoryUsage();
        return { cpuMicros: user + system, rssBytes: rss, heapUsedBytes: heapUsed };
      },
      strict: env['KODA_PERF_STRICT'] === '1',
    },
  };
}
