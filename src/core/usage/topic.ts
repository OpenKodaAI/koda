import type { CancelTimer, Clock, Logger } from '../kernel';
import type { ChangeFeed, Db, WriteTx } from '../db';

/**
 * The `usage` change topic, coalesced to at most one feed row per second (L21 §3, §8): the first
 * insert after a quiet second appends the row in its own transaction; later ones within the
 * second leave one trailing row for when the second ends.
 */

export const USAGE_TOPIC_INTERVAL_MS = 1000;

export interface UsageTopic {
  /** Called inside the recording transaction. */
  touch(tx: WriteTx): void;
  /** Writes a pending trailing row now and cancels the timer. */
  flush(): void;
}

export function createUsageTopic(deps: {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  logger: Logger;
}): UsageTopic {
  const { db, feed, clock, logger } = deps;
  let lastAt: number | undefined;
  let cancel: CancelTimer | undefined;

  const append = (tx: WriteTx) => {
    feed.append(tx, [{ topic: 'usage', entityId: null, op: 'invalidate' }]);
    lastAt = clock.now();
  };

  function trailing(): void {
    cancel = undefined;
    try {
      db.write(append);
    } catch (error) {
      logger.warn('usage topic publish failed', { error });
    }
  }

  return {
    touch(tx) {
      if (cancel) return;
      const since = lastAt === undefined ? Infinity : clock.now() - lastAt;
      if (since >= USAGE_TOPIC_INTERVAL_MS) append(tx);
      else cancel = clock.setTimer(USAGE_TOPIC_INTERVAL_MS - since, trailing);
    },
    flush() {
      if (!cancel) return;
      cancel();
      trailing();
    },
  };
}
