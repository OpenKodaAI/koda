import type { Db } from '../../db';
import { localBucket } from '../buckets';
import type { Projection } from './projection';
import type { ProjectionStateStore } from './state';

/** Ledger rows that one transaction moves to another zone. */
export const MOVE_BATCH = 200;

interface MovingRow {
  id: string;
  at: number;
  bucket: string;
  weekday: number;
}

/**
 * Moves the next rows to the target zone (L21 §5.6, R4401). The derived columns and the projection
 * change in one transaction, so sums stay equal to the ledger after every batch. A frozen row keeps
 * its bucket, and so does a row that would move into a frozen bucket (R4403).
 */
export function createZoneMove(deps: {
  db: Db;
  state: ProjectionStateStore;
  projection: Projection;
}): () => { more: boolean } {
  const { db, state, projection } = deps;
  const next = db.conn.prepare(
    `select id, at, local_bucket as bucket, local_weekday as weekday from usage_events
      where id > ? order by id limit ${MOVE_BATCH}`,
  );
  const derive = db.conn.prepare(
    'update usage_events set local_bucket = @bucket, local_weekday = @weekday where id = @id',
  );
  return () =>
    db.write((tx) => {
      const now = state.read();
      if (!now?.target) return { more: false };
      const { target } = now;
      const rows = next.all(now.cursor ?? '') as MovingRow[];
      const last = rows.at(-1);
      if (!last) {
        state.write(tx, { ...now, zone: target, target: null, cursor: null });
        return { more: false };
      }
      const frozen = (bucket: string) => now.frozenBefore !== null && bucket < now.frozenBefore;
      const moves = rows.flatMap((row) => {
        const to = localBucket(row.at, target);
        if (to.bucket === row.bucket || frozen(row.bucket) || frozen(to.bucket)) return [];
        return [{ id: row.id, from: row.bucket, ...to }];
      });
      if (moves.length > 0) {
        const ids = moves.map((move) => move.id);
        projection.take(ids);
        for (const { id, bucket, weekday } of moves) derive.run({ id, bucket, weekday });
        projection.add(ids);
        projection.relabel(moves.flatMap((move) => [move.from, move.bucket]));
      }
      state.write(tx, { ...now, cursor: last.id });
      return { more: true };
    });
}
