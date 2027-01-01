import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import type { ChatMessage } from './ports';

/** Messages between the vendor's delivery and the run (`bridge_inbox`, R4304). */

const DAY = 24 * 3_600_000;
export const INBOX_MAX = 500;
/** Counted before each try, so a message that stops the Core does not do it forever. */
const ATTEMPTS = 3;

const MessageSchema = z.strictObject({
  chatId: z.string(),
  messageId: z.string(),
  senderId: z.string(),
  senderName: z.string(),
  group: z.boolean(),
  text: z.string(),
  files: z.array(
    z.strictObject({
      ref: z.string(),
      name: z.string(),
      size: z.number().nullable(),
      voice: z.boolean(),
    }),
  ),
  sentAt: z.number(),
});

interface Row {
  message_id: string;
  message: string;
  received_at: number;
  attempts: number;
}

/** The vendor's message ids are only unique inside a chat. */
export const inboxId = ({ chatId, messageId }: Pick<ChatMessage, 'chatId' | 'messageId'>) =>
  `${chatId}:${messageId}`;

/** False when the account has too many waiting. */
export function put(tx: WriteTx, accountId: string, message: ChatMessage, now: number): boolean {
  const waiting = tx.conn
    .prepare('select count(*) from bridge_inbox where account_id = ?')
    .pluck()
    .get(accountId) as number;
  if (waiting >= INBOX_MAX) return false;
  tx.conn
    .prepare(
      `insert into bridge_inbox (account_id, message_id, message, received_at) values (?, ?, ?, ?)
       on conflict do nothing`,
    )
    .run(accountId, inboxId(message), JSON.stringify(message), now);
  return true;
}

export function take(tx: WriteTx, accountId: string, id: string): void {
  tx.conn
    .prepare('delete from bridge_inbox where account_id = ? and message_id = ?')
    .run(accountId, id);
}

/** The messages that will not be tried again, removed. */
export function expired(tx: WriteTx, accountId: string, now: number): number {
  return tx.conn
    .prepare(
      'delete from bridge_inbox where account_id = ? and (attempts >= ? or received_at <= ?)',
    )
    .run(accountId, ATTEMPTS, now - DAY).changes;
}

/** The next message, with this try already counted. A failed one waits behind the others. */
export function next(
  db: Db,
  accountId: string,
  skip: ReadonlySet<string>,
): { id: string; message: ChatMessage } | null {
  const rows = db.conn
    .prepare<[string, number], Row>(
      `select message_id, message, received_at, attempts from bridge_inbox
        where account_id = ? and attempts < ? order by attempts, rowid`,
    )
    .all(accountId, ATTEMPTS);
  const row = rows.find(({ message_id }) => !skip.has(message_id));
  if (!row) return null;
  count(db, accountId, row.message_id, 1);
  return { id: row.message_id, message: MessageSchema.parse(JSON.parse(row.message)) };
}

/** `-1`: the try ended for a reason that says nothing about the message. */
export function count(db: Db, accountId: string, id: string, by: 1 | -1): void {
  db.write((tx) =>
    tx.conn
      .prepare(
        `update bridge_inbox set attempts = max(0, attempts + ?)
          where account_id = ? and message_id = ?`,
      )
      .run(by, accountId, id),
  );
}
