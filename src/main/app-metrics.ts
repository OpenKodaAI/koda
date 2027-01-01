import type { BridgeResult } from '@koda/contracts/host-bridge';
import type { MainClock } from './crash-history';

/** What Electron counts for one of its processes (`app.getAppMetrics()`). */
export interface ElectronProcess {
  pid: number;
  type: string;
  creationTime: number;
  /** Seconds of processor time since the process started. */
  cpuSeconds: number | undefined;
  workingSetKib: number;
}

type AppMetrics = BridgeResult<'os.appMetrics'>;
interface Seen {
  creationTime: number;
  cpuSeconds: number;
}

const MAX_PROCESSES = 256;
/** An average over a longer time says nothing about now. */
const MAX_GAP_MS = 90_000;

/**
 * Processor and memory of Electron's own processes (L22 §5.3). `percentCPUUsage` covers the time
 * since any code in main last asked, so the share comes from the processor time instead: 100 is
 * every core busy.
 */
export function createAppMetrics(deps: {
  clock: MainClock;
  cores: number;
  read(): readonly ElectronProcess[];
  online(): boolean;
}): () => AppMetrics {
  let last: { at: number; seen: Map<number, Seen> } | undefined;

  return () => {
    const at = deps.clock.now();
    const found = deps.read().slice(0, MAX_PROCESSES);
    const before = last && at > last.at && at - last.at <= MAX_GAP_MS ? last : undefined;
    const seen = new Map<number, Seen>();
    const processes = found.map((item) => {
      const { pid, type, creationTime, cpuSeconds, workingSetKib } = item;
      let cpuPercent: number | null = null;
      if (cpuSeconds !== undefined) {
        seen.set(pid, { creationTime, cpuSeconds });
        if (before) {
          const old = before.seen.get(pid);
          // A new process counts from its start, also when it got the number of an old one.
          const from = old?.creationTime === creationTime ? old.cpuSeconds : 0;
          const share = ((cpuSeconds - from) * 1_000) / ((at - before.at) * deps.cores);
          cpuPercent = Math.max(0, share * 100);
        }
      }
      return { pid, type, memoryBytes: Math.round(workingSetKib * 1_024), cpuPercent };
    });
    last = { at, seen };
    return { processes, online: deps.online() };
  };
}
