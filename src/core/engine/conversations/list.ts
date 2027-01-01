import { Buffer } from 'node:buffer';
import * as z from 'zod';
import type { Conversation } from '@koda/contracts/entities/conversation';
import { KodaError } from '../../kernel';
import type { ListInput } from '../ports';
import type { ConversationsContext } from './context';
import { CONVERSATION_COLUMNS, toConversation, type ConversationRow } from './rows';

/**
 * `conversations.list` (L06 §3.1): live rows, pinned first, then by last activity
 * (`last_message_at`, or `created_at` before the first message), newest first; `id` breaks ties.
 * Hidden rows only with `includeHidden` (§5.10, AC 46). Keyset paging on that order.
 */

const CursorSchema = z.tuple([z.union([z.literal(0), z.literal(1)]), z.number().int(), z.string()]);
type Cursor = z.infer<typeof CursorSchema>;

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(text: string): Cursor {
  try {
    const parsed = CursorSchema.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString()));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through: a cursor that is not ours is invalid input
  }
  throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
}

interface ListedRow extends ConversationRow {
  sort_at: number;
}

export function listConversations(
  ctx: ConversationsContext,
  input: ListInput,
): { items: Conversation[]; nextCursor: string | null } {
  const where = ['deleted_at is null'];
  const params: (string | number)[] = [];
  if (input.status) {
    where.push('status = ?');
    params.push(input.status);
  }
  if (input.kind) {
    where.push('kind = ?');
    params.push(input.kind);
  }
  if (!input.includeHidden) where.push('hidden = 0');
  if (input.cursor) {
    const [pinned, sortAt, id] = decodeCursor(input.cursor);
    where.push('(pinned, coalesce(last_message_at, created_at), id) < (?, ?, ?)');
    params.push(pinned, sortAt, id);
  }
  const rows = ctx.db.conn
    .prepare(
      `select ${CONVERSATION_COLUMNS}, coalesce(last_message_at, created_at) as sort_at
       from conversations where ${where.join(' and ')}
       order by pinned desc, sort_at desc, id desc limit ?`,
    )
    .all(...params, input.limit + 1) as ListedRow[];
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > input.limit && last
      ? encodeCursor([last.pinned === 1 ? 1 : 0, last.sort_at, last.id])
      : null;
  return { items: page.map(toConversation), nextCursor };
}
