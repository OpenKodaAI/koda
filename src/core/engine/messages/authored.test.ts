import { expect, it, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness } from '../runs/testing';
import { appendMessage, nextOrd } from './append';
import { writtenBy } from './authored';
import { createDeliveries } from './deliver';

it('L10 §5.6.3: counts replies and words in other chats, not copies, older versions or other people', () => {
  const h = engineHarness(migratedTestDb());
  onTestFinished(() => h.close());
  const [ada, bob] = [h.addAgent('Ada'), h.addAgent('Bob')];
  const { runId } = h.send(ada.conversationId, 'go');
  if (!runId) throw new Error('no run');
  const session = String(h.run(runId)['session_id']);
  const write = (status: string | null) => {
    const messageId = h.ids.next('msg');
    h.db.write((tx) => {
      const author = { kind: 'agent' as const, agentId: ada.agentId };
      const ord = nextOrd(tx, ada.conversationId);
      const blocks = [{ type: 'text' as const, markdown: 'Hi' }];
      appendMessage(h.ctx.log, tx, session, { messageId, ord, author, blocks, runId }, 'system');
      if (status)
        h.ctx.log.append(tx, session, {
          type: 'message.completed',
          principal: 'system',
          messageId,
          payload: { messageId, status },
        });
    });
    return messageId;
  };
  const written = (agentId: string = ada.agentId, since = 0) =>
    writtenBy(h.db, agentId, since).length;
  expect(written()).toBe(0);
  const set = (id: string, column: string, value: string | number) =>
    h.db.write(({ conn }) =>
      conn.prepare(`update messages set ${column} = ? where id = ?`).run(value, id),
    );
  const done = write('complete');
  write('stopped');
  expect(written()).toBe(2);
  set(write('complete'), 'copied_from_id', done);
  set(write('complete'), 'status', 'superseded');
  expect(written()).toBe(2);
  h.db.write((tx) =>
    createDeliveries(h.ctx, () => true).post(tx, {
      conversationId: bob.conversationId,
      agentId: ada.agentId,
      runId,
      taint: 'clean',
      content: { fromMessageId: done },
    }),
  );
  expect(written()).toBe(3);
  expect(written(bob.agentId)).toBe(0);
  set(done, 'created_at', 5);
  expect(written(ada.agentId, 6)).toBe(2);
  const plan = h.db.conn
    .prepare(
      'explain query plan select created_at from messages where author_agent_id = ? and created_at >= ?',
    )
    .all(ada.agentId, 0) as { detail: string }[];
  expect(plan.map(({ detail }) => detail).join()).toContain('messages_author');
});
