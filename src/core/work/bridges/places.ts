import type { WriteTx } from '../../db';
import type { ChatMessage } from './ports';
import { HELD } from './replies';

/** The rows of a chat, of what waits in it and of how far a transport has read. */

export const threadKeyOf = (accountId: string, { chatId, senderId }: ChatMessage) =>
  [accountId, chatId, senderId].join(':');

/** The person wrote: WhatsApp's window opens again, whatever becomes of the message. */
export function wrote(tx: WriteTx, accountId: string, message: ChatMessage): void {
  const { chatId, senderId, sentAt } = message;
  tx.conn
    .prepare(
      `update bridge_chats set last_message_at = max(coalesce(last_message_at, 0), ?)
        where account_id = ? and chat_id = ? and external_user_id = ?`,
    )
    .run(sentAt, accountId, chatId, senderId);
  tx.conn
    .prepare(
      `update bridge_replies set state = 'queued', sent_parts = max(sent_parts - ${HELD}, 0)
        where account_id = ? and chat_id = ? and external_user_id = ? and state = 'held'`,
    )
    .run(accountId, chatId, senderId);
}

export function keepChat(
  tx: WriteTx,
  accountId: string,
  { chatId, senderId, sentAt }: ChatMessage,
  conversationId: string,
): void {
  tx.conn
    .prepare(
      `insert into bridge_chats
         (account_id, chat_id, external_user_id, conversation_id, last_message_at)
       values (?, ?, ?, ?, ?)
       on conflict do update set conversation_id = excluded.conversation_id,
         last_message_at = max(coalesce(last_message_at, 0), excluded.last_message_at)`,
    )
    .run(accountId, chatId, senderId, conversationId, sentAt);
}

export const readCursor = (conn: WriteTx['conn'], accountId: string, channel: string) =>
  (conn
    .prepare('select position from bridge_cursors where account_id = ? and channel = ?')
    .pluck()
    .get(accountId, channel) as string | undefined) ?? null;

export function writeCursor(
  tx: WriteTx,
  accountId: string,
  { channel, position }: { channel: string; position: string },
): void {
  tx.conn
    .prepare(
      `insert into bridge_cursors (account_id, channel, position) values (?, ?, ?)
       on conflict do update set position = excluded.position`,
    )
    .run(accountId, channel, position);
}
