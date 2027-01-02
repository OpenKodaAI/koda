import { Buffer } from 'node:buffer';
import * as z from 'zod';
import { NeedsYouItemSchema, type NeedsYouItem } from '@koda/contracts/entities/inbox';
import { keyText } from '@koda/contracts/text';
import { KodaError, toIso } from '../../kernel';
import type { Db } from '../../db';
import type { NeedsYouFacade } from './ports';
import { NEEDS_YOU_COLUMNS, type NeedsYouDbRow } from './store';

/** `needsYou.list` and `needsYou.count` (L25 §3.1, §8): reads of the projection rows. */

const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 100;

const CursorSchema = z.tuple([z.number().int(), z.string()]);

function decodeCursor(text: string): [number, string] {
  try {
    const parsed = CursorSchema.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString()));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through
  }
  throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
}

function toItem(row: NeedsYouDbRow): NeedsYouItem {
  const parsed = NeedsYouItemSchema.safeParse({
    key: row.key,
    reason: row.reason,
    runId: row.run_id,
    approvalId: row.approval_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    taskId: row.task_id,
    inboxItemId: row.inbox_item_id,
    title: keyText(row.title_key, JSON.parse(row.title_params) as Record<string, string | number>),
    href: row.href,
    pendingSince: toIso(row.pending_since),
    expiresAt: row.expires_at === null ? null : toIso(row.expires_at),
  });
  if (!parsed.success) {
    throw new KodaError('core.internal', { detail: `needs-you row ${row.key} is invalid` });
  }
  return parsed.data;
}

export function createNeedsYouQueries(db: Db): NeedsYouFacade {
  const first = db.conn.prepare(
    `select ${NEEDS_YOU_COLUMNS} from needs_you order by pending_since, key limit @limit`,
  );
  const after = db.conn.prepare(
    `select ${NEEDS_YOU_COLUMNS} from needs_you where (pending_since, key) > (@since, @key)
     order by pending_since, key limit @limit`,
  );
  const stats = db.conn.prepare(
    'select count(*) as count, min(pending_since) as oldest from needs_you',
  );
  const waiting = db.conn.prepare<[], { itemId: string; since: number }>(
    `select inbox_item_id as itemId, min(pending_since) as since from needs_you
     where inbox_item_id is not null group by inbox_item_id order by since, itemId`,
  );
  return {
    waiting: () => waiting.all(),
    list(input) {
      const limit = Math.min(input.limit ?? LIMIT_DEFAULT, LIMIT_MAX);
      const rows = (
        input.cursor
          ? (() => {
              const [since, key] = decodeCursor(input.cursor);
              return after.all({ since, key, limit: limit + 1 });
            })()
          : first.all({ limit: limit + 1 })
      ) as NeedsYouDbRow[];
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > limit && last
          ? Buffer.from(JSON.stringify([last.pending_since, last.key])).toString('base64url')
          : null;
      return { items: page.map(toItem), nextCursor };
    },
    count() {
      const row = stats.get() as { count: number; oldest: number | null };
      return row.oldest === null
        ? { count: row.count }
        : { count: row.count, oldestPendingSince: toIso(row.oldest) };
    },
  };
}
