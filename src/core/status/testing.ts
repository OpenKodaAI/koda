import type { BridgeResult } from '@koda/contracts/host-bridge';
import type { ProcessSample, ProcessProbe } from '../processes';

/** Stand-ins for the machine that the sampler measures. Only tests import this file. */

export type ElectronMetrics = BridgeResult<'os.appMetrics'>;

export const CORE_PID = 100;
export const MIB = 1_024 * 1_024;

export function process(
  pid: number,
  parentPid: number,
  mib: number,
  cpuMs: number | null = 0,
  name = 'node',
): ProcessSample {
  return { pid, parentPid, bytes: mib * MIB, cpuMs, name };
}

export function electron(
  processes: [pid: number, type: string, mib: number | null, cpuPercent: number | null][],
  online = true,
): ElectronMetrics {
  return {
    online,
    processes: processes.map(([pid, type, mib, cpuPercent]) => ({
      pid,
      type,
      memoryBytes: mib === null ? null : mib * MIB,
      cpuPercent,
    })),
  };
}

/** A process table that the test changes. `calls` counts the passes. */
export function fakeProbe(
  tree: () => readonly ProcessSample[] | Promise<readonly ProcessSample[]>,
) {
  const seen = { calls: 0, opened: 0, closed: 0, roots: [] as readonly number[] };
  const probe: ProcessProbe = {
    open() {
      seen.opened += 1;
      return Promise.resolve();
    },
    async tree(roots) {
      seen.calls += 1;
      seen.roots = roots;
      return tree();
    },
    close() {
      seen.closed += 1;
    },
  };
  return { probe, seen };
}
