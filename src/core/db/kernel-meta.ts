import type { Clock } from '../kernel';
import type { Db, JsonValue, KernelMeta } from './ports';

/** Key/value facts about this data directory (L02 §2.2 `kernel_meta`). */
export function createKernelMeta({ db, clock }: { db: Db; clock: Clock }): KernelMeta {
  const getStmt = db.conn.prepare('select value from kernel_meta where key = ?').pluck();
  const upsert = db.conn.prepare(
    `insert into kernel_meta (key, value, updated_at) values (?, ?, ?)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
  );
  return {
    get(key) {
      const raw = getStmt.get(key) as string | undefined;
      return raw === undefined ? undefined : (JSON.parse(raw) as JsonValue);
    },
    set(_tx, key, value) {
      upsert.run(key, JSON.stringify(value), clock.now());
    },
  };
}
