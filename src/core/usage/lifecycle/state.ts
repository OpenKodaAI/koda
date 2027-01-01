import type { Db, WriteTx } from '../../db';

/** The one row of `usage_projection_state` (L21 §2.5). */
export interface ProjectionState {
  /** The zone of the buckets that are not frozen. Null while they are in more than one. */
  zone: string | null;
  target: string | null;
  /** The last ledger row moved to `target`. */
  cursor: string | null;
  /** The first bucket that still has all of its raw rows. Null before the first deletion. */
  frozenBefore: string | null;
}

export interface ProjectionStateStore {
  read(): ProjectionState | null;
  write(tx: WriteTx, state: ProjectionState): void;
}

export function createProjectionStateStore(db: Pick<Db, 'conn'>): ProjectionStateStore {
  const read = db.conn.prepare(
    `select zone, target_zone as target, cursor, frozen_before as frozenBefore
       from usage_projection_state where id = 1`,
  );
  const write = db.conn.prepare(
    `insert into usage_projection_state (id, zone, target_zone, cursor, frozen_before)
     values (1, @zone, @target, @cursor, @frozenBefore)
     on conflict (id) do update set zone = excluded.zone, target_zone = excluded.target_zone,
       cursor = excluded.cursor, frozen_before = excluded.frozen_before`,
  );
  return {
    read: () => (read.get() as ProjectionState | undefined) ?? null,
    write: (_tx, state) => void write.run(state),
  };
}
