import type { WriteTx } from '../db';
import { hasRow } from './producers/keys';
import { PENDING } from './resolve';

const DAY = 86_400_000;

/** L25 §2.2: how long an item is kept, and how many. */
export const INBOX_RETENTION = { readMs: 30 * DAY, unreadMs: 90 * DAY, maxRows: 5_000 } as const;

/**
 * What still waits for the user, or comes back later, stays whatever its age. No part of it may be
 * null, because the statements negate it. A key without a row waits as long as it is unread.
 */
const KEPT = `(${PENDING}
  or (read_at is null and needs_you_key is not null and not ${hasRow('needs_you_key')})
  or (snoozed_until is not null and snoozed_until > @now))`;

/** The daily retention of the inbox. Returns how many items went. */
export function pruneInbox(tx: WriteTx, now: number): number {
  const byAge = tx.conn
    .prepare(
      `delete from inbox_items where not ${KEPT}
         and (read_at <= @read or (read_at is null and at <= @unread))`,
    )
    .run({
      now,
      read: now - INBOX_RETENTION.readMs,
      unread: now - INBOX_RETENTION.unreadMs,
    }).changes;
  const over =
    (tx.conn.prepare('select count(*) from inbox_items').pluck().get() as number) -
    INBOX_RETENTION.maxRows;
  if (over <= 0) return byAge;
  const byCount = tx.conn
    .prepare(
      `delete from inbox_items where id in (
         select id from inbox_items where not ${KEPT}
         order by read_at is null, at, id limit @over)`,
    )
    .run({ now, over }).changes;
  return byAge + byCount;
}
