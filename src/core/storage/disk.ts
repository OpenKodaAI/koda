import type { DiskState } from '@koda/contracts/entities/storage';
import { KodaError, type Clock } from '../kernel';
import type { DiskMonitor } from './ports';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** L02 §5.12 thresholds on free bytes of the data-dir volume. */
export const DISK_THRESHOLDS = { low: 2 * GIB, full: 500 * MIB, critical: 100 * MIB } as const;

/** Free bytes that end the notice of a disk that is almost full: some way above its limit. */
export const DISK_RECOVERED = 2.5 * GIB;

export function diskStateOf(freeBytes: number | undefined): DiskState {
  if (freeBytes === undefined) return 'ok';
  if (freeBytes < DISK_THRESHOLDS.critical) return 'critical';
  if (freeBytes < DISK_THRESHOLDS.full) return 'full';
  if (freeBytes < DISK_THRESHOLDS.low) return 'low';
  return 'ok';
}

/**
 * Disk state of the data dir (L02 §5.12), read on demand from the injected probe. Unknown free
 * space counts as `ok` (the probe failing must not make the database read-only).
 */
export function createDiskMonitor(deps: {
  dataDir: string;
  freeDiskBytes: (dir: string) => number | undefined;
}): DiskMonitor {
  const freeBytes = () => deps.freeDiskBytes(deps.dataDir);
  return {
    freeBytes,
    state: () => diskStateOf(freeBytes()),
    assertWritable() {
      const free = freeBytes();
      const state = diskStateOf(free);
      if (state === 'full' || state === 'critical') {
        throw new KodaError('storage.disk_full', { params: { freeBytes: free ?? 0 } });
      }
    },
  };
}

/**
 * The RPC guard's view (`api/ports.ts` `DiskGuard`, whose state has no `full`): `full` maps to
 * `low` there, because only `critical` changes what the interceptor allows (L02 §5.12).
 */
export function diskGuardState(state: DiskState): 'ok' | 'low' | 'critical' {
  return state === 'full' ? 'low' : state;
}

/** L02 §5.12: the guard re-reads free space at most once a minute (every command asks it). */
export const DISK_GUARD_TTL_MS = 60_000;

export function createDiskGuard(disk: DiskMonitor, clock: Clock) {
  let cached: { at: number; state: 'ok' | 'low' | 'critical' } | undefined;
  return {
    state(): 'ok' | 'low' | 'critical' {
      const now = clock.now();
      if (!cached || now - cached.at >= DISK_GUARD_TTL_MS) {
        cached = { at: now, state: diskGuardState(disk.state()) };
      }
      return cached.state;
    },
  };
}
