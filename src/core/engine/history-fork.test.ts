import { expect, it } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { createSessionsService } from './runs/service';
import { engineHarness } from './runs/testing';

it('forking a full-length imported conversation title returns a valid bounded title', async () => {
  const h = engineHarness(migratedTestDb());
  try {
    const { conversationId } = h.addAgent('Editor');
    const { messageId } = h.send(conversationId, 'archive point');
    h.db.conn
      .prepare("update conversations set title=?,origin='import',status='archived' where id=?")
      .run('x'.repeat(120), conversationId);
    const session = createSessionsService(h.core, (id) => h.conversations.get(id));
    const copy = (await session.fork({ fromMessageId: messageId }, 'local-desktop')).value;
    expect(copy.title).toHaveLength(120);
    expect(copy.title).toMatch(/\(fork\)$/);
  } finally {
    h.close();
  }
});

it('copies attachments with the new message and leaves ordinary copies unmarked', async () => {
  const h = engineHarness(migratedTestDb());
  try {
    const { conversationId } = h.addAgent('Writer');
    const input = h.send(conversationId, 'ordinary message');
    const pairs: string[][] = [];
    h.ctx.attachments = {
      copy(tx, source, dest) {
        expect(
          tx.conn.prepare('select copied_from_id from messages where id=?').pluck().get(dest),
        ).toBe(source);
        pairs.push([source, dest]);
      },
      import() {
        throw new Error('unexpected');
      },
    };
    const session = createSessionsService(h.core, (id) => h.conversations.get(id));
    const fork = (await session.fork({ fromMessageId: input.messageId }, 'local-desktop')).value;
    const copy = session.messagesList({ conversationId: fork.id, limit: 5 }).items[0];
    expect(pairs).toEqual([[input.messageId, copy?.id]]);
    expect(
      h.db.conn
        .prepare(
          "select json_extract(payload,'$.imported') from session_events where type='message.created' and message_id=?",
        )
        .pluck()
        .get(copy?.id),
    ).toBeNull();
  } finally {
    h.close();
  }
});
