import type { Db, WriteTx } from '../db';
import type { SuppressReason } from './decide';

export type LogState = 'shown' | 'suppressed' | 'escalated' | 'failed';

export interface LogEntry {
  state: LogState;
  at: number;
}

/** `notification_log` (L25 §2.3): one row for each item and target, the desktop (`os`) or a device. */
export function createNotificationLog(db: Db) {
  const get = db.conn.prepare<[string], LogEntry>(
    "select state, at from notification_log where inbox_item_id = ? and target = 'os'",
  );
  const last = db.conn.prepare<[], { reason: string | null }>(
    "select reason from notification_log where target = 'os' and state in ('shown', 'failed') order by at desc, rowid desc limit 1",
  );
  const put = db.conn.prepare(
    `insert or replace into notification_log (inbox_item_id, target, state, reason, at)
     select id, 'os', ?, ?, ? from inbox_items where id = ?`,
  );
  const told = db.conn.prepare<[string, number]>(
    "select 1 from notification_log where inbox_item_id = ? and target <> 'os' and at >= ?",
  );
  const tell = db.conn.prepare(
    `insert or replace into notification_log (inbox_item_id, target, state, reason, at)
     select id, ?, ?, null, ? from inbox_items where id = ?`,
  );
  return {
    /** Whether a device heard of the item in the episode that began at `since`. */
    told: (itemId: string, since: number) => told.get(itemId, since) !== undefined,
    tell(_tx: WriteTx, itemId: string, deviceId: string, delivered: boolean, at: number): void {
      tell.run(`device:${deviceId}`, delivered ? 'escalated' : 'failed', at, itemId);
    },
    /** Whether the system refused the last notification that it got. */
    blocked: () => last.get()?.reason === 'os-denied',
    get: (itemId: string) => get.get(itemId),
    put(
      _tx: WriteTx,
      itemId: string,
      state: LogState,
      reason: SuppressReason | 'os-denied' | null,
      at: number,
    ): void {
      put.run(state, reason, at, itemId);
    },
  };
}

export type NotificationLog = ReturnType<typeof createNotificationLog>;
