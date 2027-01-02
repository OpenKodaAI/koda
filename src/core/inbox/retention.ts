import type { WriteTx } from '../db';
import { hasRow } from './producers/keys';
import { PENDING } from './resolve';
import { LIVE } from './rows';

const DAY = 86_400_000;

/**
 * L25 §2.2: how long an item is kept, and how many. Read items are a short list of what happened
 * lately. A settled one is in no list: it stays a day, so its notification can still be withdrawn
 * and the same news is not told twice.
 */
export const INBOX_RETENTION = {
  settledMs: DAY,
  readMs: 7 * DAY,
  readRows: 50,
  unreadMs: 90 * DAY,
  maxRows: 5_000,
} as const;

/**
 * What still waits for the user, or comes back later, stays whatever its age. No part of it may be
 * null, because the statements negate it. A key without a row waits as long as it is unread.
 */
const KEPT = `(${LIVE} and (${PENDING}
  or (read_at is null and needs_you_key is not null and not ${hasRow('needs_you_key')})
  or (snoozed_until is not null and snoozed_until > @now)))`;

/** The daily retention of the inbox. Returns how many items went. */
export function pruneInbox(tx: WriteTx, now: number): number {
  const drop = (where: string, values: Record<string, number>): number =>
    tx.conn
      .prepare(`delete from inbox_items where not ${KEPT} and ${where}`)
      .run({ now, ...values }).changes;
  const byAge = drop(
    `(settled_at <= @settled or (${LIVE} and read_at <= @read)
       or (read_at is null and at <= @unread))`,
    {
      settled: now - INBOX_RETENTION.settledMs,
      read: now - INBOX_RETENTION.readMs,
      unread: now - INBOX_RETENTION.unreadMs,
    },
  );
  const read = drop(
    `id in (select id from inbox_items where read_at is not null and ${LIVE}
       order by at desc, id desc limit -1 offset @rows)`,
    { rows: INBOX_RETENTION.readRows },
  );
  const over =
    (tx.conn.prepare('select count(*) from inbox_items').pluck().get() as number) -
    INBOX_RETENTION.maxRows;
  if (over <= 0) return byAge + read;
  return (
    byAge +
    read +
    drop(
      `id in (select id from inbox_items where not ${KEPT}
         order by read_at is null, at, id limit @over)`,
      { over },
    )
  );
}
