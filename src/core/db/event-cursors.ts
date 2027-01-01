import type { Clock } from '../kernel';
import type { Db, EventCursors, WriteTx } from './ports';

/** Where each durable consumer of the stored events is (L18 §2.5 `event_cursors`). */
export function createEventCursors({ db, clock }: { db: Db; clock: Clock }): EventCursors {
  const read = db.conn
    .prepare<[string], number>('select last_seq from event_cursors where consumer = ?')
    .pluck();
  const upsert = db.conn.prepare(
    `insert into event_cursors (consumer, last_seq, updated_at) values (?, ?, ?)
     on conflict (consumer) do update set last_seq = excluded.last_seq, updated_at = excluded.updated_at`,
  );
  return {
    get: (consumer) => read.get(consumer),
    set(_tx, consumer, seq) {
      upsert.run(consumer, seq, clock.now());
    },
  };
}

/** The position of the slowest consumer: no event after it may be pruned (L18 §2.4). */
export function slowestCursor(conn: Pick<WriteTx['conn'], 'prepare'>): number | undefined {
  return (
    conn.prepare<[], number | null>('select min(last_seq) from event_cursors').pluck().get() ??
    undefined
  );
}
