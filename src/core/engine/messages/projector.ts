import {
  MessageBlockSchema,
  type MessageBlockEntity,
  type WorkChange,
} from '@koda/contracts/entities/message-blocks';
import { foldWork } from '@koda/contracts/work-rows';
import { MessageAuthorSchema } from '@koda/contracts/entities/message';
import type { WriteTx } from '../../db';
import type { StoredEvent } from '../runs/ports';
import { refreshConversation } from './conversation-projection';
import { textOf } from './text';

/**
 * The `messages@1` projector (L06 §2.5, §5.9): `(state, event) → state'` over the `messages`,
 * `message_reactions` and projected conversation columns. It takes ids and times from the event
 * only (no clock, no id generation), so a rebuild from the log equals the incremental projection
 * (criterion 15). Events with no projection effect are ignored here.
 */

export const PROJECTION_NAME = 'messages';
export const PROJECTION_VERSION = 1;

interface BlocksRow {
  blocks: string;
  version_of: string | null;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown): number => (typeof value === 'number' ? value : 0);

function parseBlocks(json: string): MessageBlockEntity[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value)
    ? value.flatMap((block) => {
        const parsed = MessageBlockSchema.safeParse(block);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
}

function touch(tx: WriteTx, event: StoredEvent, messageId: string): void {
  tx.conn
    .prepare('update messages set last_seq = ?, updated_at = ? where id = ?')
    .run(event.seq, event.at, messageId);
}

function created(
  tx: WriteTx,
  event: StoredEvent,
  conversationId: string,
  refresh: typeof refreshConversation,
): void {
  const p = event.payload;
  const messageId = str(p['messageId']);
  const author = MessageAuthorSchema.safeParse(p['author']);
  if (!messageId || !author.success) return;
  const blocks = event.tombstone ? [] : (p['blocks'] as MessageBlockEntity[]);
  const status = event.tombstone
    ? 'deleted'
    : author.data.kind === 'agent' && !p['copiedFromId']
      ? 'streaming'
      : 'complete';
  tx.conn
    .prepare(
      `insert into messages (id, conversation_id, session_id, ord, run_id, author_kind,
         author_agent_id, status, branch, version_of, copied_from_id, blocks, reply_to_id, notice,
         text, first_seq, last_seq, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, 'current', null, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      messageId,
      conversationId,
      event.sessionId,
      num(p['ord']),
      str(p['runId']),
      author.data.kind,
      author.data.kind === 'agent' ? author.data.agentId : null,
      status,
      str(p['copiedFromId']),
      JSON.stringify(blocks),
      str(p['replyToId']),
      p['notice'] === undefined || event.tombstone ? null : JSON.stringify(p['notice']),
      textOf(blocks),
      event.seq,
      event.seq,
      event.at,
      event.at,
    );
  if (status === 'complete') refresh(tx, conversationId);
}

function setBlock(tx: WriteTx, event: StoredEvent): void {
  const messageId = str(event.payload['messageId']);
  if (!messageId) return;
  if (event.tombstone) return touch(tx, event, messageId);
  const row = tx.conn.prepare('select blocks from messages where id = ?').get(messageId) as
    BlocksRow | undefined;
  if (!row) return;
  const blocks = parseBlocks(row.blocks);
  if (event.type === 'message.blocks_discarded') {
    blocks.splice(num(event.payload['fromIndex']));
  } else {
    const index = num(event.payload['index']);
    const block = event.payload['block'] as MessageBlockEntity;
    if (index >= blocks.length) blocks.push(block);
    else blocks[index] = block;
  }
  const text = event.type === 'message.block_snapshot' ? null : textOf(blocks);
  tx.conn
    .prepare(
      `update messages set blocks = ?, text = coalesce(?, text), last_seq = ?, updated_at = ?
        where id = ?`,
    )
    .run(JSON.stringify(blocks), text, event.seq, event.at, messageId);
}

/**
 * One row of a `work` block. It is not text, so the message keeps its `last_seq`: a row that changes
 * after the reply must not move the reply in the history or in the search index (R4836).
 */
function setWork(tx: WriteTx, event: StoredEvent): void {
  const messageId = str(event.payload['messageId']);
  if (!messageId || event.tombstone) return;
  const row = tx.conn.prepare('select blocks from messages where id = ?').get(messageId) as
    BlocksRow | undefined;
  const blocks = parseBlocks(row?.blocks ?? '[]');
  const index = num(event.payload['index']);
  const block = blocks[index];
  if (!block) return;
  blocks[index] = foldWork(block, event.payload as unknown as WorkChange);
  tx.conn
    .prepare('update messages set blocks = ? where id = ?')
    .run(JSON.stringify(blocks), messageId);
}

function setStatus(tx: WriteTx, event: StoredEvent, messageId: string, status: string): void {
  tx.conn
    .prepare('update messages set status = ?, last_seq = ?, updated_at = ? where id = ?')
    .run(status, event.seq, event.at, messageId);
}

/**
 * `refresh` writes the columns of the conversation, which count its unread messages. A replay of a
 * whole log does that once at its end (R5504).
 */
export function projectEvent(
  tx: WriteTx,
  event: StoredEvent,
  conversationId: string,
  refresh = refreshConversation,
): void {
  const p = event.payload;
  const messageId = str(p['messageId']);
  switch (event.type) {
    case 'message.created':
      return created(tx, event, conversationId, refresh);
    case 'message.blocks_discarded':
    case 'message.block_snapshot':
    case 'message.block_closed':
    case 'message.block_updated':
      return setBlock(tx, event);
    case 'message.work_updated':
      return setWork(tx, event);
    case 'message.completed':
      if (!messageId) return;
      setStatus(tx, event, messageId, p['status'] === 'steered' ? 'complete' : String(p['status']));
      return refresh(tx, conversationId);
    case 'message.superseded': {
      const by = str(p['byMessageId']);
      if (!messageId || !by) return;
      const old = tx.conn
        .prepare('select blocks, version_of from messages where id = ?')
        .get(messageId) as BlocksRow | undefined;
      setStatus(tx, event, messageId, 'superseded');
      tx.conn
        .prepare('update messages set version_of = ? where id = ?')
        .run(old?.version_of ?? messageId, by);
      return refresh(tx, conversationId);
    }
    case 'message.deleted':
      if (!messageId) return;
      tx.conn
        .prepare(
          `update messages set status = 'deleted', blocks = '[]', text = '', notice = null,
             last_seq = ?, updated_at = ? where id = ?`,
        )
        .run(event.seq, event.at, messageId);
      tx.conn.prepare('delete from message_reactions where message_id = ?').run(messageId);
      return refresh(tx, conversationId);
    case 'messages.rewound':
      tx.conn
        .prepare("update messages set branch = 'rewound' where session_id = ? and ord >= ?")
        .run(event.sessionId, num(p['fromOrd']));
      return refresh(tx, conversationId);
    case 'reaction.set':
      if (!messageId) return;
      if (p['on'] === true) {
        tx.conn
          .prepare(
            `insert into message_reactions (message_id, emoji, actor, created_at)
             values (?, ?, ?, ?) on conflict do nothing`,
          )
          .run(messageId, String(p['emoji']), String(p['actor']), event.at);
      } else {
        tx.conn
          .prepare('delete from message_reactions where message_id = ? and emoji = ? and actor = ?')
          .run(messageId, String(p['emoji']), String(p['actor']));
      }
      return;
    case 'queue.paused':
    case 'queue.continued':
      tx.conn
        .prepare('update conversations set queue_state = ? where id = ?')
        .run(event.type === 'queue.paused' ? 'paused_after_failure' : 'open', conversationId);
      return;
    default:
      return;
  }
}
