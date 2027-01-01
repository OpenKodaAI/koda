import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { wrote } from './places';
import type { ReplyRow } from './replies';

it('L18 §5.14 rule 8: words that a template carried whole are not sent again before the file', () => {
  const { db, close } = migratedTestDb();
  onTestFinished(close);
  db.conn.pragma('foreign_keys = off');
  const add = db.conn.prepare(
    `insert into bridge_replies (run_id, account_id, chat_id, external_user_id, reply_to,
       message_id, state, sent_parts, created_at)
     values (?, 'acc_1', '7', '7', 'm', ?, 'held', ?, 0)`,
  );
  // Nothing sent yet; a template with the start of it; a template with both texts, and a file left.
  for (const [id, parts] of [
    ['none', 0],
    ['start', 1],
    ['whole', 3],
  ] as const)
    add.run(`run_${id}`, `msg_${id}`, parts);
  db.write((tx) =>
    wrote(tx, 'acc_1', {
      messageId: 'm2',
      chatId: '7',
      senderId: '7',
      senderName: 'Ana',
      group: false,
      text: 'Hello?',
      files: [],
      sentAt: 1,
    }),
  );
  const rows = db.conn
    .prepare<[], ReplyRow>('select * from bridge_replies order by rowid')
    .all()
    .map(({ state, sent_parts: parts }) => [state, parts]);
  expect(rows).toEqual([
    ['queued', 0],
    ['queued', 0],
    ['queued', 2],
  ]);
});
