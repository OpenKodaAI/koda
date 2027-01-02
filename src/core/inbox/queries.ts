import { Buffer } from 'node:buffer';
import * as z from 'zod';
import { INBOX_LATEST_DEFAULT, INBOX_LIST_LIMIT_DEFAULT } from '@koda/contracts/rpc/search';
import type { InboxCounts, InboxFilter, InboxItem } from '@koda/contracts/entities/inbox';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import type { Db } from '../db';
import type { InboxListInput } from './ports';
import { SHOWN } from './screen';
import {
  AWAKE,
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

/** What a read of the inbox knows about the moment: the time, and the questions on screen. */
export interface Moment {
  now: number;
  /** `Screen.hidden`. */
  hidden: string;
}

export function listItems(
  db: Db,
  { now, hidden }: Moment,
  input: InboxListInput,
  lookups: Lookups,
  projection = false,
  viewer?: Principal,
): { items: InboxItem[]; nextCursor: string | null } {
  const limit = input.limit ?? INBOX_LIST_LIMIT_DEFAULT;
  const where = [AWAKE, SHOWN, filterSql(input.filter, projection)];
  if (input.showRead === false) where.push('read_at is null');
  const bind: Record<string, string | number> = { now, hidden, limit: limit + 1 };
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

/** The unread rows that each filter shows (L25 §5.7), so a tab never counts what it does not list. */
export function countItems(db: Db, { now, hidden }: Moment, projection = false): InboxCounts {
  const sum = (filter: InboxFilter) => `coalesce(sum(${filterSql(filter, projection)}), 0)`;
  return db.conn
    .prepare(
      `select count(*) as "all", ${sum('needs-you')} as needsYou, ${sum('mentions')} as mentions,
         ${sum('finished')} as finished, ${sum('failed')} as failed
       from inbox_items where read_at is null and ${AWAKE} and ${SHOWN}`,
    )
    .get({ now, hidden }) as InboxCounts;
}

/** The newest awake items, read or not (the status bar bell). */
export function latestItems(
  db: Db,
  { now, hidden }: Moment,
  lookups: Lookups,
  count = INBOX_LATEST_DEFAULT,
  viewer?: Principal,
): InboxItem[] {
  const rows = db.conn
    .prepare(
      `select ${INBOX_COLUMNS} from inbox_items where ${AWAKE} and ${SHOWN}
       order by at desc, id desc limit @count`,
    )
    .all({ now, hidden, count }) as InboxRow[];
  return rows.map((row) => toInboxItem(row, now, lookups, viewer));
}
