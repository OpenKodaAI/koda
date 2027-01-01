import type { Db, WriteTx } from '../db';

/** The table `remote_push_subscriptions` (L24 §2.3): one for each device. */

export interface PushRow {
  readonly deviceId: string;
  /** Whoever has it can send to the device, so it is in no log and no event. */
  readonly endpoint: string;
  readonly p256dh: Uint8Array;
  readonly auth: Uint8Array;
  readonly lastOkAt: number | null;
}
const COLUMNS = 'device_id as deviceId, endpoint, p256dh, auth, last_ok_at as lastOkAt';

export function createPushRows(db: Db) {
  const get = db.conn.prepare<[string], PushRow>(
    `select ${COLUMNS} from remote_push_subscriptions where device_id = ?`,
  );
  const same = 'where device_id = @deviceId and endpoint = @endpoint';
  return {
    get: (deviceId: string) => get.get(deviceId),
    save({ conn }: WriteTx, row: Omit<PushRow, 'lastOkAt'>, now: number): void {
      conn
        .prepare(
          `insert into remote_push_subscriptions (device_id, endpoint, p256dh, auth, created_at)
           values (@deviceId, @endpoint, @p256dh, @auth, @now)
           on conflict (device_id) do update set endpoint = excluded.endpoint,
             p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at,
             last_ok_at = null, fail_count = 0`,
        )
        .run({ ...row, now });
    },
    remove: ({ conn }: WriteTx, deviceId: string) =>
      conn.prepare('delete from remote_push_subscriptions where device_id = ?').run(deviceId),
    /** The three below leave a newer subscription alone: the answer is about the old one. */
    gone: ({ conn }: WriteTx, { deviceId, endpoint }: PushRow) =>
      conn.prepare(`delete from remote_push_subscriptions ${same}`).run({ deviceId, endpoint }),
    took: ({ conn }: WriteTx, { deviceId, endpoint }: PushRow, now: number) =>
      conn
        .prepare(`update remote_push_subscriptions set last_ok_at = @now, fail_count = 0 ${same}`)
        .run({ deviceId, endpoint, now }),
    failed: ({ conn }: WriteTx, { deviceId, endpoint }: PushRow) =>
      conn
        .prepare(`update remote_push_subscriptions set fail_count = fail_count + 1 ${same}`)
        .run({ deviceId, endpoint }),
  };
}
