import { expect, it, onTestFinished } from 'vitest';
import { createInProcessClient, openTestCore } from '../../src/core/api/testing';
import { record } from '../../test/fixtures/perf-record';
import { idOf, LARGE, LONG_CONVERSATION, seededCopy, seedTime } from '../seed';

/** Writes the log that the messages of the long conversation come from. */
function writeLog(t: ReturnType<typeof openTestCore>, sessionId: string): number {
  return t.core.db.write(({ conn }) => {
    const insert = conn.prepare(
      `insert into session_events (session_id, seq, type, v, at, principal, message_id, payload)
       values (?, ?, ?, 1, ?, 'local-desktop', ?, ?)`,
    );
    const messages = conn
      .prepare('select * from messages where session_id = ? order by ord')
      .all(sessionId) as {
      id: string;
      ord: number;
      author_agent_id: string | null;
      blocks: string;
      created_at: number;
    }[];
    let seq = 0;
    for (const m of messages) {
      const blocks: unknown[] = JSON.parse(m.blocks);
      const add = (type: string, payload: object) =>
        insert.run(sessionId, ++seq, type, m.created_at, m.id, JSON.stringify(payload));
      const agent = m.author_agent_id;
      const author = agent ? { kind: 'agent', agentId: agent } : { kind: 'user' };
      add('message.created', {
        ...{ messageId: m.id, ord: m.ord, author },
        blocks: agent ? [] : blocks,
      });
      if (!agent) continue;
      blocks.forEach((block, index) =>
        add('message.block_closed', { messageId: m.id, index, block }),
      );
      add('message.completed', { messageId: m.id, status: 'complete' });
    }
    conn.prepare('update sessions set last_seq = ? where id = ?').run(seq, sessionId);
    return seq;
  });
}

it('B22: a replay of the events makes the ten thousand messages again', async () => {
  const copy = await seededCopy(LARGE);
  const t = openTestCore({}, copy.dir, { clockStart: seedTime(Date.now()) });
  onTestFinished(() => {
    t.close();
    copy.cleanup();
  });
  const sessionId = idOf('ses', 1);
  const events = writeLog(t, sessionId);
  const client = createInProcessClient(t.core, 'local-desktop');
  const count = () =>
    t.core.db.conn
      .prepare("select count(*) from messages where conversation_id = ? and status = 'complete'")
      .pluck()
      .get(LONG_CONVERSATION);
  expect(count()).toBe(LARGE.long);
  const started = performance.now();
  await client.sessions.rebuildProjection({ sessionId });
  record('B22.replay', performance.now() - started, 1, { events });
  expect(count()).toBe(LARGE.long);
});
