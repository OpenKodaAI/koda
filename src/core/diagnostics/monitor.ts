import { PERF_SAMPLES_MAX, SLOW_OPERATIONS_MAX } from '@koda/contracts/entities/release';
import { toIso, type Clock, type Logger } from '../kernel';
import { createGuard, round, SLOW_CALL_MS, type GuardDeps } from './guard';
import { last } from './last';
import type { PerfMark, PerfMonitor, PerfProbe, PerfSample, SlowOperation } from './ports';

/** L27 §2: one sample a second. */
export const SAMPLE_MS = 1_000;
/** After such a gap the computer slept or the process stood still: nothing was measured in it. */
const GAP_MS = 30_000;
const MARKS_MAX = 200;

export interface MonitorDeps {
  clock: Clock;
  logger: Logger;
  probe: PerfProbe;
  exceeded: GuardDeps['exceeded'];
}

export function createPerfMonitor({ clock, logger, probe, exceeded }: MonitorDeps): PerfMonitor {
  const samples = last<PerfSample>(PERF_SAMPLES_MAX);
  const slow = last<SlowOperation>(SLOW_OPERATIONS_MAX);
  const marks = last<PerfMark>(MARKS_MAX);
  const listeners = new Set<(sample: PerfSample) => void>();
  const guard = createGuard({
    ...{ clock, logger, exceeded },
    elapsed: probe.elapsed,
    strict: probe.strict,
    slow: slow.push,
  });
  let cancel: (() => void) | undefined;
  let from = 0;
  let cpuBefore = 0;

  function sample(): void {
    cancel = clock.setTimer(SAMPLE_MS, sample);
    const now = probe.elapsed();
    const span = now - from;
    const loop = probe.loop();
    const usage = probe.usage();
    const cpuMs = (usage.cpuMicros - cpuBefore) / 1_000;
    const db = guard.take();
    from = now;
    cpuBefore = usage.cpuMicros;
    const measured = span > 0 && span <= GAP_MS;
    guard.loop(measured ? loop : undefined);
    if (!measured) return;
    if (loop.maxMs > SLOW_CALL_MS) guard.slow('task', 'event-loop', loop.maxMs);
    const taken: PerfSample = {
      at: toIso(clock.now()),
      eventLoopP99Ms: round(loop.p99Ms),
      eventLoopMaxMs: round(loop.maxMs),
      cpuPct: round((cpuMs / span) * 100),
      rssBytes: Math.max(0, Math.round(usage.rssBytes)),
      heapUsedBytes: Math.max(0, Math.round(usage.heapUsedBytes)),
      ...db,
    };
    samples.push(taken);
    for (const listener of listeners) listener(taken);
  }

  return {
    observer: guard.observer,
    call: guard.call,
    mark(mark) {
      marks.push(mark);
      logger.info('perf mark', { name: mark.name, atMs: mark.atMs });
    },
    samples: samples.all,
    slow: slow.all,
    marks: marks.all,
    onSample(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start() {
      if (cancel) return;
      from = probe.elapsed();
      cpuBefore = probe.usage().cpuMicros;
      probe.loop();
      cancel = clock.setTimer(SAMPLE_MS, sample);
    },
    stop() {
      cancel?.();
      cancel = undefined;
      listeners.clear();
    },
  };
}
