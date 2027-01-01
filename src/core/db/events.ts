import type { Clock, IdGenerator } from '../kernel';
import type { Db, EventStore } from './ports';

/** Persisted domain events (L02 §2.2 `events`; catalogue in L18). Payloads hold keys, not prose. */
export function createEventStore({
  db,
  clock,
  ids,
}: {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
}): EventStore {
  const insert = db.conn.prepare(
    `insert into events (id, name, at, principal, entity_kind, entity_id, run_id, audit, payload,
       origin)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return {
    append(_tx, event) {
      const id = ids.next('evt');
      const result = insert.run(
        id,
        event.name,
        clock.now(),
        event.principal,
        event.entityKind ?? null,
        event.entityId ?? null,
        event.runId ?? null,
        event.audit ? 1 : 0,
        JSON.stringify(event.payload ?? {}),
        event.origin ?? null,
      );
      return { id, seq: Number(result.lastInsertRowid) };
    },
  };
}
