import { existsSync } from 'node:fs';
import { KodaError } from '../kernel';
import type { StorageLayout } from './layout';

/**
 * Restore, import and wipe all stage `koda.db.next` and commit through the one replace marker
 * (L02 §4.4, §5.11), so at most one of them runs at a time (review M1 #7). A restore or an import
 * is also refused while a committed marker waits for the restart: a second replacement would
 * stage over, or delete, the `koda.db.next` the marker points at. A wipe may follow a committed
 * swap (deleting everything supersedes it) but never runs beside another replacement.
 */

export type ReplacementOp = 'restore' | 'import' | 'wipe';

export interface ReplacementGuard {
  /** Fails `storage.busy` when `op` could not start now. */
  check(op: ReplacementOp): void;
  /** The replacement in flight, if any. */
  running(): ReplacementOp | null;
  /** Runs `fn` as the only replacement in flight (after `check`). */
  run<T>(op: ReplacementOp, fn: () => Promise<T>): Promise<T>;
}

export function createReplacementGuard(layout: StorageLayout): ReplacementGuard {
  let running: ReplacementOp | null = null;
  const check = (op: ReplacementOp) => {
    if (running !== null) {
      throw new KodaError('storage.busy', { detail: `${running} in progress` });
    }
    if (op !== 'wipe' && existsSync(layout.replaceMarker)) {
      throw new KodaError('storage.busy', { detail: 'a replacement waits for the restart' });
    }
  };
  return {
    check,
    running: () => running,
    async run(op, fn) {
      check(op);
      running = op;
      try {
        return await fn();
      } finally {
        running = null;
      }
    },
  };
}
