import type { Db } from '../../db';
import type { Logger } from '../../kernel';
import type { Projection } from './projection';
import type { ProjectionStateStore } from './state';

/** A CLI thread that reported nothing for this long starts again from zero (L21 §2.2). */
export const CUMULATIVE_MS = 7 * 86_400_000;

/** After every hour of a local day, and before the next day. */
const endOf = (day: string) => `${day}T99`;

/** One pass of the nightly work. Each call does one part and says whether more is left. */
export interface NightlyPass {
  step(): boolean;
}

export interface NightlyDeps {
  db: Db;
  logger: Logger;
  state: ProjectionStateStore;
  projection: Projection;
}

/**
 * Compares each day that still has all of its raw rows with the ledger and writes a day that
 * differs again (L21 §5.10 invariant 6, §6). Frozen buckets are outside the check.
 */
export function createDriftCheck(deps: NightlyDeps): NightlyPass {
  const { db, projection } = deps;
  const next = db.conn
    .prepare(
      `select min(bucket) from (
         select min(local_bucket) as bucket from usage_events where local_bucket >= @from
         union all select min(local_bucket) from usage_hourly where local_bucket >= @from)`,
    )
    .pluck();
  let done = '';
  let repaired = 0;
  return {
    step() {
      const frozenBefore = deps.state.read()?.frozenBefore ?? '';
      const from = next.get({ from: frozenBefore > done ? frozenBefore : done }) as string | null;
      if (from === null) {
        if (repaired > 0) deps.logger.warn('usage projection repaired', { days: repaired });
        return false;
      }
      done = endOf(from.slice(0, 10));
      if (projection.equals(from, done)) return true;
      db.write(() => projection.rebuild(from, done));
      repaired += 1;
      return true;
    },
  };
}

/**
 * Deletes the raw rows of whole buckets before `cutoff`, one bucket in one transaction, and moves
 * `frozen_before` past each one (L21 §5.7, R4403). A bucket whose projection lacks rows is kept.
 */
export function createRetention(deps: NightlyDeps & { cutoff: string }): NightlyPass {
  const { db, state, cutoff } = deps;
  const next = db.conn
    .prepare(
      'select min(local_bucket) from usage_events where local_bucket > ? and local_bucket < ?',
    )
    .pluck();
  const present = db.conn
    .prepare(
      `select (select count(*) from usage_events where local_bucket = @bucket) <=
              (select coalesce(sum("rows"), 0) from usage_hourly where local_bucket = @bucket)`,
    )
    .pluck();
  const drop = db.conn.prepare('delete from usage_events where local_bucket = ?');
  let after = '';
  return {
    step() {
      const bucket = next.get(after, cutoff) as string | null;
      if (bucket === null) return false;
      after = bucket;
      if (present.get({ bucket }) === 0) {
        deps.logger.warn('usage rows kept: their hour is not in the projection', { bucket });
        return true;
      }
      db.write((tx) => {
        const now = state.read();
        if (!now) return;
        drop.run(bucket);
        const complete = (next.get(bucket, cutoff) as string | null) ?? cutoff;
        if (now.frozenBefore === null || now.frozenBefore < complete)
          state.write(tx, { ...now, frozenBefore: complete });
      });
      return true;
    },
  };
}

/** Forgets the counters of CLI threads that ended (L21 §2.2). */
export function pruneCumulative(db: Db, now: number): void {
  db.write(({ conn }) =>
    conn.prepare('delete from usage_cumulative where updated_at < ?').run(now - CUMULATIVE_MS),
  );
}
