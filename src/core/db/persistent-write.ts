import type { CancelTimer, Clock, Logger } from '../kernel';
import type { Db } from './ports';

const FIRST_MS = 1_000;
const LONGEST_MS = 30_000;

/**
 * Runs `work`, which writes, and tries it again until it succeeds. For a timer and for the end of a
 * signal: nobody waits there, so a full disk would end the work for good (R5768). It runs at once
 * when no transaction is open. The answer stops it.
 */
export function writePersistently(
  deps: { db: Pick<Db, 'whenIdle'>; clock: Clock; logger?: Pick<Logger, 'warn'> | undefined },
  what: string,
  work: () => void,
): CancelTimer {
  let stopped = false;
  let cancel: CancelTimer = () => undefined;
  let wait = FIRST_MS;
  const run = () => {
    if (stopped) return;
    try {
      work();
    } catch (error) {
      deps.logger?.warn('a write is tried again later', { what, error });
      cancel = deps.clock.setTimer(wait, () => deps.db.whenIdle(run));
      wait = Math.min(wait * 2, LONGEST_MS);
    }
  };
  deps.db.whenIdle(run);
  return () => {
    stopped = true;
    cancel();
  };
}
