import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';
import type { WriteTx } from '../../db';
import { previewOf } from './text';

/**
 * The projected columns of `conversations` (L06 §5.10): `preview`, `last_message_id`,
 * `last_message_at` (and `updated_at`, which follows it) from the latest finished user or agent
 * message on the current branch; `unread_count` = complete agent messages on the current branch
 * with `ord > last_read_ord`. Recomputed from `messages`, so the result depends only on the
 * projected rows (a rebuild reproduces it). System notices never change the preview.
 */

const FINISHED = "status in ('complete', 'stopped', 'failed')";

interface LastRow {
  id: string;
  blocks: string;
  created_at: number;
}

export function blocksOf(json: string): MessageBlockEntity[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  return value.flatMap((block) => {
    const parsed = MessageBlockSchema.safeParse(block);
    return parsed.success ? [parsed.data] : [];
  });
}

export function unreadCount(tx: Pick<WriteTx, 'conn'>, conversationId: string, after: number) {
  return tx.conn
    .prepare(
      `select count(*) from messages where conversation_id = ? and author_kind = 'agent'
         and status = 'complete' and branch = 'current' and ord > ?`,
    )
    .pluck()
    .get(conversationId, after) as number;
}

export function refreshConversation(tx: WriteTx, conversationId: string): void {
  const conversation = tx.conn
    .prepare('select last_read_ord, last_message_id, updated_at from conversations where id = ?')
    .get(conversationId) as
    { last_read_ord: number; last_message_id: string | null; updated_at: number } | undefined;
  if (!conversation) return;
  const last = tx.conn
    .prepare(
      `select id, blocks, created_at from messages
        where conversation_id = ? and author_kind in ('user', 'agent') and branch = 'current'
          and ${FINISHED}
        order by ord desc limit 1`,
    )
    .get(conversationId) as LastRow | undefined;
  const unread = unreadCount(tx, conversationId, conversation.last_read_ord);
  tx.conn
    .prepare(
      `update conversations set preview = ?, last_message_id = ?, last_message_at = ?,
         unread_count = ?, updated_at = max(updated_at, coalesce(?, updated_at))
        where id = ?`,
    )
    .run(
      last ? previewOf(blocksOf(last.blocks)) : '',
      last?.id ?? null,
      last?.created_at ?? null,
      unread,
      last?.created_at ?? null,
      conversationId,
    );
}
