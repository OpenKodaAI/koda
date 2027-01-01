import { statSync } from 'node:fs';
import type { Clock } from '../kernel';
import { checkpointRead } from './checkpoint-read.ts';
import type { Db } from './ports';
import type { ReaderPool } from './reader-pool';

/** Work that writes all the time asks for a checkpoint this often at most. */
export const CHECKPOINT_EVERY_MS = 5_000;
/** A log below this waits, as the 1,000 pages of SQLite do. */
const LOG_BYTES = 4 * 1024 * 1024;
/** Only when no thread kept up does a commit do the work itself, at 64 MB. */
const LAST_RESORT_PAGES = 16_000;

/**
 * SQLite puts a checkpoint into the commit that fills the log, and on a slow disk that commit held
 * the Core thread for half a second. A reader thread does it now (R5518). Nothing is written, no
 * timer: an idle Core stays idle.
 */
export function keepCheckpoints(deps: {
  db: Db;
  readers: Pick<ReaderPool, 'read'>;
  clock: Clock;
}): void {
  const { db, readers, clock } = deps;
  const log = `${db.conn.name}-wal`;
  let waiting = false;
  db.conn.pragma(`wal_autocheckpoint = ${LAST_RESORT_PAGES.toString()}`);

  async function run() {
    try {
      const size = statSync(log, { throwIfNoEntry: false })?.size ?? 0;
      if (size >= LOG_BYTES) await readers.read(checkpointRead, {});
    } catch {
      // The Core closes, or the disk refuses. The next write asks again, and the commit of the last
      // resort would tell of a disk that is broken.
    } finally {
      waiting = false;
    }
  }
  db.onCommit(() => {
    if (waiting) return;
    waiting = true;
    clock.setTimer(CHECKPOINT_EVERY_MS, () => void run());
  });
}
