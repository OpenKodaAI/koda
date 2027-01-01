import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createSessionsService } from './service';
import { engineHarness, type EngineHarness } from './testing';

let h: EngineHarness;
let agentId: string;
let conversationId: string;
let service: ReturnType<typeof createSessionsService>;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
});
afterEach(() => h.close());

const USER = 'local-desktop';
const refused = { code: 'message.not_retryable' };

function failed() {
  const { runId } = h.send(conversationId, 'question');
  const messageId = h.core.writer.startAgentMessage(runId, agentId);
  h.core.writer.delta(messageId, 'text', 'half');
  h.core.transitions.apply(runId, 'error', 'system', { errorCode: 'provider.timeout' });
  return { runId, messageId };
}
function answer(runId: string, text: string) {
  h.core.scheduler.pass();
  const messageId = h.core.writer.startAgentMessage(runId, agentId);
  h.core.writer.delta(messageId, 'text', text);
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(runId, 'final', 'system');
  return messageId;
}
const retriesOf = (runId: string) =>
  h.db.conn.prepare('select id from runs where retry_of_run_id = ?').pluck().all(runId);
const shown = () =>
  h.db.conn
    .prepare(
      `select text from messages where conversation_id = ? and author_kind = 'agent'
         and branch = 'current' and status not in ('superseded', 'deleted') order by ord`,
    )
    .pluck()
    .all(conversationId);

describe('one Retry of an answer (L06 §5.7, R5760)', () => {
  it('two windows and the inbox get the same run, and the question one new answer', async () => {
    const { runId, messageId } = failed();
    const first = await service.retry({ messageId }, USER);
    const before = h.db.conn.prepare('select count(*) from session_events').pluck();
    const events = before.get();
    expect((await service.retry({ messageId }, USER)).value).toEqual(first.value);
    expect((await service.retry({ runId }, USER)).value).toEqual(first.value);
    expect(before.get()).toBe(events);
    h.core.scheduler.pass();
    expect(h.status(first.value.runId)).toBe('running');
    expect((await service.retry({ messageId }, USER)).value).toEqual(first.value);
    expect(retriesOf(runId)).toEqual([first.value.runId]);
    answer(first.value.runId, 'whole');
    expect(shown()).toEqual(['whole']);
  });

  it('a press that comes after the first retry has finished starts nothing', async () => {
    const { runId, messageId } = failed();
    const { value } = await service.retry({ messageId }, USER);
    answer(value.runId, 'whole');
    await expect(service.retry({ messageId }, USER)).rejects.toMatchObject(refused);
    await expect(service.retry({ runId }, USER)).rejects.toMatchObject(refused);
    expect(retriesOf(runId)).toHaveLength(1);
    expect(shown()).toEqual(['whole']);
  });

  it('the part before a steer does not stand in for an answer that was retried', async () => {
    const { runId } = h.send(conversationId, 'question');
    const before = h.core.writer.startAgentMessage(runId, agentId);
    h.core.writer.delta(before, 'text', 'before');
    h.core.writer.complete(before, 'steered');
    const last = h.core.writer.startAgentMessage(runId, agentId);
    h.core.writer.delta(last, 'text', 'half');
    h.core.transitions.apply(runId, 'error', 'system', { errorCode: 'provider.timeout' });
    const { value } = await service.retry({ runId }, USER);
    answer(value.runId, 'whole');
    const sessions = service.sessionsList(conversationId).length;
    await expect(service.retry({ runId }, USER)).rejects.toMatchObject(refused);
    expect(service.sessionsList(conversationId)).toHaveLength(sessions);
    expect(shown()).toEqual(['before', 'whole']);
  });

  it('a retry that was stopped before it answered can be asked again', async () => {
    const { messageId } = failed();
    const { value } = await service.retry({ messageId }, USER);
    h.core.commands.stop({ runId: value.runId }, USER);
    const again = await service.retry({ messageId }, USER);
    expect(again.value.runId).not.toBe(value.runId);
    answer(again.value.runId, 'whole');
    expect(shown()).toEqual(['whole']);
  });
});
