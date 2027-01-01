import type { Conn } from './rows';
import type { EventResource, FieldValue } from './ports';
import type { StoredItem } from './observe';

/** `event_items`, `event_keys` and their retention (L18 §2.3). */

type Account = Pick<EventResource, 'source' | 'accountId'>;
export type Via = 'poll' | 'webhook' | 'stream';

const DAY = 24 * 3_600_000;
export const KEPT = { items: 90 * DAY, keys: 30 * DAY, unsigned: 90 * DAY } as const;

interface ItemRow {
  fields: string;
  vendor_version: string | null;
  change_seq: number;
  updated_at: number;
}

export function readItem(
  conn: Conn,
  { source, accountId }: Account,
  itemId: string,
): StoredItem | undefined {
  const row = conn
    .prepare<[string, string, string], ItemRow>(
      `select fields, vendor_version, change_seq, updated_at from event_items
        where source = ? and account_id = ? and item_id = ?`,
    )
    .get(source, accountId, itemId);
  return (
    row && {
      fields: JSON.parse(row.fields) as Record<string, FieldValue>,
      version: row.vendor_version,
      changeSeq: row.change_seq,
      updatedAt: row.updated_at,
    }
  );
}

export function writeItem(
  conn: Conn,
  { source, accountId }: Account,
  itemId: string,
  item: StoredItem,
): void {
  conn
    .prepare(
      `insert or replace into event_items
         (source, account_id, item_id, fields, vendor_version, change_seq, updated_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      source,
      accountId,
      itemId,
      JSON.stringify(item.fields),
      item.version,
      item.changeSeq,
      item.updatedAt,
    );
}

export const hasKey = (conn: Conn, { source, accountId }: Account, key: string): boolean =>
  conn
    .prepare('select 1 from event_keys where source = ? and account_id = ? and dedup_key = ?')
    .get(source, accountId, key) !== undefined;

/** False when the key was taken already. `eventId` is null for a delivery id only. */
export function takeKey(
  conn: Conn,
  { source, accountId }: Account,
  { key, eventId, via, now }: { key: string; eventId: string | null; via: Via; now: number },
): boolean {
  return (
    conn
      .prepare(
        `insert into event_keys (source, account_id, dedup_key, event_id, via, seen_at)
         values (?, ?, ?, ?, ?, ?) on conflict do nothing`,
      )
      .run(source, accountId, key, eventId, via, now).changes > 0
  );
}

export const deliveryKey = (id: string) => `dlv:${id}`;

/** `unsigned` names the sources whose deliveries carry no signed time, so only the id protects. */
export function pruneStore(conn: Conn, now: number, unsigned: readonly string[]): void {
  conn.prepare('delete from event_items where updated_at < ?').run(now - KEPT.items);
  conn
    .prepare(
      `delete from event_keys where seen_at < ? and not
         (dedup_key glob 'dlv:*' and source in (select value from json_each(?)))`,
    )
    .run(now - KEPT.keys, JSON.stringify(unsigned));
  conn.prepare('delete from event_keys where seen_at < ?').run(now - KEPT.unsigned);
  conn.prepare('delete from vendor_writes where at < ?').run(now - KEPT.keys);
  conn.prepare('delete from automation_handled_keys where at < ?').run(now - KEPT.keys);
}
