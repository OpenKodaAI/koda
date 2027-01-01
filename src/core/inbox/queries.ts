import { Buffer } from 'node:buffer';
import * as z from 'zod';
import { INBOX_LATEST_DEFAULT, INBOX_LIST_LIMIT_DEFAULT } from '@koda/contracts/rpc/search';
import type { InboxCounts, InboxItem } from '@koda/contracts/entities/inbox';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import type { Db } from '../db';
import type { InboxListInput } from './ports';
import {
  AWAKE,
  FILTER_KINDS,
  INBOX_COLUMNS,
  URGENCY_SQL,
  filterSql,
  toInboxItem,
  type InboxRow,
  type Lookups,
} from './rows';

/**
 * `inbox.list`, `inbox.counts`, `inbox.latest` (L25 §3.1, §5.4, §5.7). Order: unread first by
 * urgency, then newest; read after, newest first; `id` breaks ties. Snoozed items are left out.
 */

/** The sort key as ascending columns: read flag, urgency (0 when read), `-at`, id. */
const SORT_KEY = `(read_at is not null) as k_read,
  case when read_at is null then ${URGENCY_SQL} else 0 end as k_urgency, -at as k_at`;

const CursorSchema = z.tuple([z.number().int(), z.number().int(), z.number().int(), z.string()]);
type Cursor = z.infer<typeof CursorSchema>;

function decodeCursor(text: string): Cursor {
  try {
    const parsed = CursorSchema.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString()));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
}

interface SortedRow extends InboxRow {
  k_read: number;
  k_urgency: number;
  k_at: number;
}

export function listItems(
  db: Db,
  now: number,
  input: InboxListInput,
  lookups: Lookups,
  projection = false,
  viewer?: Principal,
): { items: InboxItem[]; nextCursor: string | null } {
  const limit = input.limit ?? INBOX_LIST_LIMIT_DEFAULT;
  const where = [AWAKE, filterSql(input.filter, projection)];
  if (input.showRead === false) where.push('read_at is null');
  const bind: Record<string, string | number> = { now, limit: limit + 1 };
  if (input.cursor) {
    const [read, urgency, at, id] = decodeCursor(input.cursor);
    where.push('(k_read, k_urgency, k_at, id) > (@read, @urgency, @at, @id)');
    Object.assign(bind, { read, urgency, at, id });
  }
  const rows = db.conn
    .prepare(
      `select * from (select ${INBOX_COLUMNS}, needs_you_key, ${SORT_KEY} from inbox_items)
       where ${where.join(' and ')}
       order by k_read, k_urgency, k_at, id limit @limit`,
    )
    .all(bind) as SortedRow[];
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? Buffer.from(JSON.stringify([last.k_read, last.k_urgency, last.k_at, last.id])).toString(
          'base64url',
        )
      : null;
  return { items: page.map((row) => toInboxItem(row, now, lookups, viewer)), nextCursor };
}

/** Unread, awake items per filter (L25 §5.7; needs-you at M1: see `FILTER_KINDS`). */
export function countItems(db: Db, now: number, projection = false): InboxCounts {
  const sum = (kinds: readonly string[]) =>
    `sum(kind in (${kinds.map((kind) => `'${kind}'`).join(', ')}))`;
  const row = db.conn
    .prepare(
      `select count(*) as total, ${sum(FILTER_KINDS['needs-you'])} as needs_you,
         ${sum(FILTER_KINDS.mentions)} as mentions, ${sum(FILTER_KINDS.finished)} as finished,
         ${sum(FILTER_KINDS.failed)} as failed
       from inbox_items where read_at is null and ${AWAKE}`,
    )
    .get({ now }) as Record<'total' | 'needs_you' | 'mentions' | 'finished' | 'failed', number>;
  // L25 §5.7: `needsYou.count` (every projected row, snoozed or not) plus unread `review` items.
  const needsYou = projection
    ? (db.conn.prepare('select count(*) from needs_you').pluck().get() as number) +
      (db.conn
        .prepare(
          `select count(*) from inbox_items where kind = 'review' and read_at is null and ${AWAKE}`,
        )
        .pluck()
        .get({ now }) as number)
    : (row.needs_you ?? 0);
  return {
    all: row.total,
    needsYou,
    mentions: row.mentions ?? 0,
    finished: row.finished ?? 0,
    failed: row.failed ?? 0,
  };
}

/** The newest awake items, read or not (the status bar bell). */
export function latestItems(
  db: Db,
  now: number,
  lookups: Lookups,
  count = INBOX_LATEST_DEFAULT,
  viewer?: Principal,
): InboxItem[] {
  const rows = db.conn
    .prepare(
      `select ${INBOX_COLUMNS} from inbox_items where ${AWAKE}
       order by at desc, id desc limit @count`,
    )
    .all({ now, count }) as InboxRow[];
  return rows.map((row) => toInboxItem(row, now, lookups, viewer));
}
