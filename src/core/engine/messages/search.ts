import { MessageSearchHitSchema, type MessageSearchHit } from '@koda/contracts/entities/message';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import type { MessageIndex } from '../runs/ports';
import { authorOf, type MessageRow } from './rows';

/**
 * `messages.search` (L06 §3.1, criterion 28): in one conversation, all sessions and branches,
 * newest first, 20 per page, `cursor` = the last `ord` of the previous page. Served by L25's index
 * (`ctx.messageIndex`: token-prefix FTS on the message documents of L06 §5.19, tool output never
 * indexed) once compose wires it; without it (unit tests) a case-insensitive scan of the projected
 * `text` answers the same contract.
 */

export const SEARCH_PAGE = 20;
/** Index matches read per query before paging by `ord`. */
const INDEX_CANDIDATES = 1_000;
const SNIPPET_SIDE = 60;

interface Input {
  conversationId: string;
  q: string;
  cursor?: string | undefined;
}

interface Page {
  items: MessageSearchHit[];
  nextCursor: string | null;
}

export async function searchMessages(ctx: EngineCtx, input: Input): Promise<Page> {
  const exists = ctx.db.conn
    .prepare('select 1 from conversations where id = ? and deleted_at is null')
    .get(input.conversationId);
  if (!exists)
    throw new KodaError('conversation.not_found', { params: { id: input.conversationId } });
  const before = input.cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(input.cursor);
  if (!Number.isInteger(before) || before < 0) {
    throw new KodaError('rpc.invalid_input', { params: { field: 'cursor' } });
  }
  return ctx.messageIndex
    ? fromIndex(ctx, ctx.messageIndex, input, before)
    : fromScan(ctx, input, before);
}

function pageOf(
  rows: MessageRow[],
  hit: (row: MessageRow) => Omit<MessageSearchHit, 'messageId' | 'ord' | 'author'>,
): Page {
  const page = rows.slice(0, SEARCH_PAGE);
  const last = page.at(-1);
  return {
    items: page.map((row) =>
      MessageSearchHitSchema.parse({
        messageId: row.id,
        ord: row.ord,
        author: authorOf(row),
        ...hit(row),
      }),
    ),
    nextCursor: rows.length > SEARCH_PAGE && last ? String(last.ord) : null,
  };
}

async function fromIndex(
  ctx: EngineCtx,
  index: MessageIndex,
  input: Input,
  before: number,
): Promise<Page> {
  const matches = await index.matches(input.conversationId, input.q, INDEX_CANDIDATES);
  const byId = new Map(matches.map((m) => [m.messageId, m]));
  const rows = ctx.db.conn
    .prepare(
      `select * from messages
        where id in (select value from json_each(?)) and conversation_id = ? and ord < ?
          and status <> 'deleted'
        order by ord desc limit ?`,
    )
    .all(
      JSON.stringify([...byId.keys()]),
      input.conversationId,
      before,
      SEARCH_PAGE + 1,
    ) as MessageRow[];
  return pageOf(rows, (row) => {
    const match = byId.get(row.id);
    return {
      snippet: match?.snippet.slice(0, 512) ?? '',
      ranges: match?.ranges.slice(0, 32) ?? [],
    };
  });
}

function fromScan(ctx: EngineCtx, input: Input, before: number): Page {
  const needle = input.q.toLowerCase();
  const rows = ctx.db.conn
    .prepare(
      `select * from messages
        where conversation_id = ? and ord < ? and status <> 'deleted'
          and instr(lower(text), ?) > 0
        order by ord desc limit ?`,
    )
    .all(input.conversationId, before, needle, SEARCH_PAGE + 1) as MessageRow[];
  return pageOf(rows, (row) => snippetOf(row.text, needle));
}

function snippetOf(text: string, needle: string): { snippet: string; ranges: [number, number][] } {
  const lower = text.toLowerCase();
  const at = lower.indexOf(needle);
  const start = Math.max(0, at - SNIPPET_SIDE);
  const end = Math.min(text.length, at + needle.length + SNIPPET_SIDE);
  const snippet = text.slice(start, end);
  const ranges: [number, number][] = [];
  const low = snippet.toLowerCase();
  for (let i = low.indexOf(needle); i >= 0 && ranges.length < 32; i = low.indexOf(needle, i + 1)) {
    ranges.push([i, i + needle.length]);
  }
  return { snippet, ranges };
}
