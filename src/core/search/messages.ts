import { Buffer } from 'node:buffer';
import * as z from 'zod';
import {
  MESSAGE_MATCH_MAX,
  type MessageMatch as DatedMatch,
} from '@koda/contracts/entities/search';
import { KodaError, toIso } from '../kernel';
import type { IndexReader, MessageMatch, MessagePage, MessagePageInput } from './ports';
import { ofKind, prefixQuery } from './query-text';
import { messagesRead } from './reads';
import { snippetOf } from './snippet';

/**
 * `messages.search` over the index (L06 §3.1, L25 §5.1 rule 4): the message documents of one
 * conversation whose body has every query token as a word prefix, best bm25 first. The search
 * is within a conversation the caller already resolved, so the conversation's `hidden` does not
 * apply here (it does in `search.query`). Tool output is never indexed (L06 §5.19), so it never
 * matches.
 */

export async function messageMatches(
  read: IndexReader,
  conversationId: string,
  q: string,
  limit: number,
): Promise<MessageMatch[]> {
  const match = prefixQuery(q, ['body']);
  if (!match) return [];
  const rows = await read(messagesRead, {
    match: ofKind('message', match),
    conversationId,
    after: null,
    limit,
  });
  return rows.map((row) => ({ messageId: row.id, ...snippetOf(row.body, q) }));
}

const LIMIT_DEFAULT = 50;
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

/** `search.inConversation` (L25 §3.1): the same matches, newest first and page by page. */
export async function messagePage(
  read: IndexReader,
  input: MessagePageInput,
): Promise<MessagePage> {
  const limit = Math.min(input.limit ?? LIMIT_DEFAULT, MESSAGE_MATCH_MAX);
  const after: [number, string] = input.cursor
    ? decodeCursor(input.cursor)
    : [Number.MAX_SAFE_INTEGER, ''];
  const match = prefixQuery(input.q, ['body']);
  if (!match) return { items: [], nextCursor: null };
  const rows = await read(messagesRead, {
    match: ofKind('message', match),
    conversationId: input.conversationId,
    after,
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      messageId: row.id as DatedMatch['messageId'],
      ...snippetOf(row.body, input.q),
      at: toIso(row.at),
    })),
    nextCursor:
      last && rows.length > limit
        ? Buffer.from(JSON.stringify([last.at, last.id])).toString('base64url')
        : null,
  };
}
