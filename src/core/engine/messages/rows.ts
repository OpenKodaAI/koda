import type { Id } from '@koda/contracts/ids';
import {
  MessageSchema,
  type MessageAuthor,
  type MessageEntity,
} from '@koda/contracts/entities/message';
import { KodaError, toIso } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import type { Db } from '../../db';

/** A `messages` row (L06 §2.5). */
export interface MessageRow {
  id: string;
  conversation_id: string;
  session_id: string;
  ord: number;
  run_id: string | null;
  author_kind: 'user' | 'agent' | 'system';
  author_agent_id: Id<'agt'> | null;
  status: string;
  branch: string;
  version_of: string | null;
  copied_from_id: string | null;
  blocks: string;
  reply_to_id: string | null;
  notice: string | null;
  text: string;
  first_seq: number;
  last_seq: number;
  created_at: number;
  updated_at: number;
}

export function authorOf(row: Pick<MessageRow, 'author_kind' | 'author_agent_id'>): MessageAuthor {
  if (row.author_kind === 'agent' && row.author_agent_id) {
    return { kind: 'agent', agentId: row.author_agent_id };
  }
  return row.author_kind === 'system' ? { kind: 'system' } : { kind: 'user' };
}

export function readMessage(db: Pick<Db, 'conn'>, id: string): MessageRow | undefined {
  return db.conn.prepare('select * from messages where id = ?').get(id) as MessageRow | undefined;
}

export function requireMessage(db: Pick<Db, 'conn'>, id: string): MessageRow {
  const row = readMessage(db, id);
  if (!row) throw new KodaError('message.not_found', { params: { id } });
  return row;
}

interface ReactionRow {
  message_id: string;
  emoji: string;
  count: number;
  mine: number;
}

/** `Reaction[]` of each message (L06 §5.16): `count` = actors, `mine` = actor `user`. */
export function reactionsOf(db: Pick<Db, 'conn'>, ids: readonly string[]) {
  const map = new Map<string, { emoji: string; count: number; mine: boolean }[]>();
  if (ids.length === 0) return map;
  const rows = db.conn
    .prepare(
      `select message_id, emoji, count(*) as count, max(actor = 'user') as mine
         from message_reactions where message_id in (select value from json_each(?))
        group by message_id, emoji order by min(created_at), emoji`,
    )
    .all(JSON.stringify(ids)) as ReactionRow[];
  for (const row of rows) {
    const list = map.get(row.message_id) ?? [];
    list.push({ emoji: row.emoji, count: row.count, mine: row.mine === 1 });
    map.set(row.message_id, list);
  }
  return map;
}

/** The contract `Message` of rows, with reactions; a row the schema refuses is `core.internal`. */
export function toMessages(
  { db, attachments: store }: Pick<EngineCtx, 'db' | 'attachments'>,
  rows: readonly MessageRow[],
): MessageEntity[] {
  const reactions = reactionsOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((row) => {
    const own = reactions.get(row.id);
    const attachments = row.status === 'deleted' ? undefined : store?.list?.(row.id);
    const parsed = MessageSchema.safeParse({
      id: row.id,
      conversationId: row.conversation_id,
      sessionId: row.session_id,
      author: authorOf(row),
      createdAt: toIso(row.created_at),
      blocks: JSON.parse(row.blocks),
      ...(row.status === 'streaming' ? { streaming: true } : {}),
      ...(own ? { reactions: own } : {}),
      ...(attachments?.length ? { attachments } : {}),
      ...(row.reply_to_id ? { replyToId: row.reply_to_id } : {}),
      ...(row.notice ? { notice: JSON.parse(row.notice) } : {}),
      status: row.status,
      ...(row.version_of ? { versionOf: row.version_of } : {}),
      branch: row.branch,
    });
    if (!parsed.success) {
      throw new KodaError('core.internal', { detail: `message row ${row.id} is invalid` });
    }
    return parsed.data;
  });
}
