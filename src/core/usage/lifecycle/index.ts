import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { ChangeFeed, Db } from '../../db';
import type { CancelTimer, Clock, Logger } from '../../kernel';
import { localBucket, resolveZone } from '../buckets';
import type { TimezoneSetting } from '../ports';
import { createDriftCheck, createRetention, pruneCumulative } from './nightly';
import { prepareProjection } from './projection';
import { createProjectionStateStore } from './state';
import { createZoneMove } from './zone-move';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How often the machine's zone is compared. No system event says that it changed. */
export const ZONE_CHECK_MS = MINUTE;
export const FIRST_NIGHTLY_MS = 15 * MINUTE;

export interface UsageBounds {
  /** The zone of new rows and of the ranges that reports read. */
  zone: string;
  /** The first bucket that still has all of its raw rows. Null: no row was deleted yet. */
  frozenBefore: string | null;
}

export interface UsageLifecycleDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  logger: Logger;
  timezone: TimezoneSetting;
  /** `usage.retentionDays`. */
  retentionDays: () => number;
}

/** The background work of the ledger (L21 §5.6, §5.7). */
export interface UsageLifecycle {
  /** Not in safe mode. `bounds` answers without it. */
  start(): void;
  stop(): void;
  bounds(): UsageBounds;
  /** Compares every day that has all of its rows with the ledger now (L02 §2.4). */
  repair(): Promise<void>;
  /** Compares the zones now: the `timezone` setting changed or the computer woke up. */
  compareZone(): void;
}

type Job = 'move' | 'check' | 'retain';

export function createUsageLifecycle(deps: UsageLifecycleDeps): UsageLifecycle {
  const { db, clock, logger } = deps;
  const state = createProjectionStateStore(db);
  const projection = prepareProjection(db.conn);
  const moveBatch = createZoneMove({ db, state, projection });
  const hasRows = db.conn.prepare('select exists (select 1 from usage_events)').pluck();
  const zone = () => resolveZone(deps.timezone(), clock.zone());

  /** Jobs run one after the other, a batch at a time, so other work gets its turn between two. */
  const queue = new Map<Job, () => boolean>();
  const timers = new Map<string, CancelTimer>();
  let running = false;

  function later(name: string, ms: number, run: () => void): void {
    timers.get(name)?.();
    timers.set(
      name,
      clock.setTimer(ms, () => {
        timers.delete(name);
        run();
      }),
    );
  }

  function turn(): void {
    const [job] = queue;
    if (!job) return;
    const [name, step] = job;
    try {
      if (!step()) queue.delete(name);
    } catch (error) {
      // A batch that failed changed nothing. The next compare or night starts the job again.
      queue.delete(name);
      logger.error('usage background job failed', { job: name, error });
    }
    if (queue.size > 0) later('turn', 0, turn);
  }

  function add(name: Job, step: () => boolean): void {
    if (queue.has(name)) return;
    queue.set(name, step);
    if (!timers.has('turn')) later('turn', 0, turn);
  }

  function move(): boolean {
    const { more } = moveBatch();
    if (!more)
      db.write((tx) =>
        deps.feed.append(tx, [{ topic: 'usage', entityId: null, op: 'invalidate' }]),
      );
    return more;
  }

  function compareZone(): void {
    if (!running) return;
    clock.refreshZone?.();
    const target = zone();
    const now = state.read();
    if (!now && hasRows.get() === 0) {
      db.write((tx) =>
        state.write(tx, { zone: target, target: null, cursor: null, frozenBefore: null }),
      );
      return;
    }
    if (now?.target === target || (now?.target === null && now.zone === target)) {
      if (now.target !== null) add('move', move);
      return;
    }
    // Rows that stopped half way, or were written before this state existed, are in several zones.
    const from = now?.target === null ? now.zone : null;
    const frozenBefore = now?.frozenBefore ?? null;
    db.write((tx) => state.write(tx, { zone: from, target, cursor: null, frozenBefore }));
    add('move', move);
  }

  function watchZone(): void {
    try {
      compareZone();
    } catch (error) {
      logger.error('usage zone not compared', { error });
    }
    later('zone', ZONE_CHECK_MS, watchZone);
  }

  function nightly(): void {
    later('nightly', DAY, nightly);
    const pass = { db, logger, state, projection };
    const check = createDriftCheck(pass);
    add('check', () => check.step());
    let retention: ReturnType<typeof createRetention> | undefined;
    add('retain', () => {
      if (!retention) {
        pruneCumulative(db, clock.now());
        const cutoff = localBucket(clock.now() - deps.retentionDays() * DAY, zone()).bucket;
        retention = createRetention({ ...pass, cutoff });
      }
      return retention.step();
    });
  }

  return {
    start() {
      if (running) return;
      running = true;
      watchZone();
      later('nightly', FIRST_NIGHTLY_MS, nightly);
    },
    stop() {
      running = false;
      queue.clear();
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },
    bounds: () => ({ zone: zone(), frozenBefore: state.read()?.frozenBefore ?? null }),
    compareZone,
    async repair() {
      const check = createDriftCheck({ db, logger, state, projection });
      while (check.step()) await yieldTurn();
      db.write((tx) =>
        deps.feed.append(tx, [{ topic: 'usage', entityId: null, op: 'invalidate' }]),
      );
    },
  };
}
