import type { MessageAuthor } from '@koda/contracts/entities/message';
import type {
  MessageBlockEntity,
  ToolCallRowEntity,
} from '@koda/contracts/entities/message-blocks';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import type { EngineLog } from '../log/log';

/**
 * Appending a whole message to the log (user messages, notices, fork copies). A payload is capped
 * at 64 KB (L06 §2.4), so a long message is split: text longer than `TEXT_BLOCK_CHARS` becomes
 * several consecutive `text` blocks (at a line break when one is near), the first events carry as
 * many blocks as fit in `message.created`, and each remaining block follows as its own
 * `message.block_closed` (L06 §5.1; spec note in §2.4). The rows of a large group follow one by one. The projector joins them back.
 */

/** ≤ 4 bytes per UTF-16 unit pair keeps one text block well under 64 KB of JSON. */
export const TEXT_BLOCK_CHARS = 15_000;
const PAYLOAD_BUDGET = 60_000;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** Splits `text` into chunks of at most `max` chars, preferring a line break in the last 20 %. */
export function chunkText(text: string, max = TEXT_BLOCK_CHARS): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.8) cut = max;
    // Never split a surrogate pair.
    const code = rest.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  chunks.push(rest);
  return chunks;
}

export function splitBlocks(blocks: readonly MessageBlockEntity[]): MessageBlockEntity[] {
  return blocks.flatMap((block) =>
    block.type === 'text' && block.markdown.length > TEXT_BLOCK_CHARS
      ? chunkText(block.markdown).map((markdown) => ({ type: 'text' as const, markdown }))
      : [block],
  );
}

/** The rows of a group that fit in one event, and the rest (L06 §3.4 `message.work_updated`). */
function partOf(block: MessageBlockEntity): {
  block: MessageBlockEntity;
  rest: ToolCallRowEntity[];
} {
  if (block.type !== 'work' || bytes(block) <= PAYLOAD_BUDGET) return { block, rest: [] };
  let used = 0;
  const fits = block.calls.findIndex((call) => (used += bytes(call) + 1) > PAYLOAD_BUDGET - 1_000);
  return { block: { ...block, calls: block.calls.slice(0, fits) }, rest: block.calls.slice(fits) };
}

export interface WholeMessage {
  messageId: string;
  ord: number;
  author: MessageAuthor;
  blocks: readonly MessageBlockEntity[];
  replyToId?: string;
  notice?: Record<string, unknown>;
  runId?: string;
  copiedFromId?: string;
  imported?: true;
  deliveredBy?: { runId: string; taint: 'clean' | 'exposed' | 'tainted' };
}

export function nextOrd(tx: WriteTx, conversationId: string): number {
  const max = tx.conn
    .prepare('select max(ord) from messages where conversation_id = ?')
    .pluck()
    .get(conversationId) as number | null;
  return max === null ? 1 : max + 1;
}

/** Appends `message.created` (plus `block_closed` for overflow blocks); returns the last seq. */
export function appendMessage(
  log: EngineLog,
  tx: WriteTx,
  sessionId: string,
  message: WholeMessage,
  principal: Principal,
): number {
  const parts = splitBlocks(message.blocks).map(partOf);
  const blocks = parts.map(({ block }) => block);
  const base: Record<string, unknown> = {
    messageId: message.messageId,
    ord: message.ord,
    author: message.author,
    ...(message.replyToId ? { replyToId: message.replyToId } : {}),
    ...(message.notice ? { notice: message.notice } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
    ...(message.imported ? { imported: true } : {}),
    ...(message.deliveredBy ? { deliveredBy: message.deliveredBy } : {}),
    ...(message.copiedFromId ? { copiedFromId: message.copiedFromId } : {}),
  };
  const first: MessageBlockEntity[] = [];
  let used = bytes(base);
  let index = 0;
  for (; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!block) break;
    const size = bytes(block) + 1;
    if (used + size > PAYLOAD_BUDGET && first.length > 0) break;
    first.push(block);
    used += size;
  }
  const meta = { principal, messageId: message.messageId, runId: message.runId ?? null };
  let seq = log.append(tx, sessionId, {
    ...meta,
    type: 'message.created',
    payload: { ...base, blocks: first },
  }).seq;
  for (; index < blocks.length; index += 1) {
    seq = log.append(tx, sessionId, {
      ...meta,
      type: 'message.block_closed',
      payload: { messageId: message.messageId, index, block: blocks[index] },
    }).seq;
  }
  for (const [at, { block, rest }] of parts.entries()) {
    if (block.type !== 'work') continue;
    const { status, durationSeconds } = block;
    for (const call of rest)
      seq = log.append(tx, sessionId, {
        ...meta,
        type: 'message.work_updated',
        payload: { messageId: message.messageId, index: at, call, status, durationSeconds },
      }).seq;
  }
  return seq;
}
