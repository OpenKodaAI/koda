import { createDiagnosticsService, createPerfMonitor, type PerfProbe } from '../../diagnostics';
import type { Clock } from '../../kernel';
import type { Kernel } from './types';

/** A Core without a probe answers `diagnostics.perf` with nothing measured. */
const unmeasured = (clock: Clock): PerfProbe => ({
  elapsed: () => clock.monotonic(),
  loop: () => ({ p99Ms: 0, maxMs: 0, count: 0, worst: [] }),
  usage: () => ({ cpuMicros: 0, rssBytes: 0, heapUsedBytes: 0 }),
  strict: false,
});

/** The speed of the Core (L27 §2, §5.3), over the writer connection and the calls of clients. */
export function buildPerf(k: Kernel) {
  const { clock, logger, db } = k;
  const probe = k.ports.perf;
  const monitor = createPerfMonitor({
    clock,
    logger: logger.child({ module: 'perf' }),
    probe: probe ?? unmeasured(clock),
    // The statement can be one of a transaction, and a listener may write.
    exceeded: (event) => db.whenIdle(() => k.domainBus.emit('perf.budget_exceeded', event)),
  });
  const { services, close } = createDiagnosticsService({
    ...{ clock, monitor },
    changeSeq: () => k.feed.head(),
  });
  if (probe) db.observe(monitor.observer);
  return {
    services,
    /** For the copy that a person saves (L29 §5.9.1). */
    monitor,
    timed: probe ? monitor.call : undefined,
    start: () => {
      if (probe) monitor.start();
    },
    stop(): void {
      db.observe(undefined);
      monitor.stop();
      close();
    },
  };
}
export type Perf = ReturnType<typeof buildPerf>;
