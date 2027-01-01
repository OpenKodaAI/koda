import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { createSessionsService } from './runs/service';
import { engineHarness, type EngineHarness } from './runs/testing';

let h: EngineHarness;
let service: ReturnType<typeof createSessionsService>;
const local = 'local-desktop';
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
});
afterEach(() => h.close());

it.each(['reopen', 'clear'])(
  'refuses %s of read-only imported history before a new session can be created',
  (operation) => {
    const { conversationId: id } = h.addAgent('Editor');
    h.db.write((tx) =>
      tx.conn
        .prepare(
          "update conversations set origin='import',kind='session',status='archived' where id=?",
        )
        .run(id),
    );
    const run = () =>
      operation === 'reopen' ? h.conversations.reopen({ id }, local) : service.clear(id, local);
    expect(run).toThrow(expect.objectContaining({ code: 'conversation.read_only' }));
    expect(h.conversations.get(id)?.status).toBe('archived');
    expect(h.db.conn.prepare('select count(*) from sessions').pluck().get()).toBe(0);
  },
);

it('stores a forked assistant reply as a completed copy, even after replay', async () => {
  const { agentId, conversationId } = h.addAgent('Editor');
  const sent = h.send(conversationId, 'request');
  const messageId = h.core.writer.startAgentMessage(sent.runId, agentId);
  h.core.writer.delta(messageId, 'text', 'answer');
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(sent.runId, 'final', 'system');
  const fork = (await service.fork({ fromMessageId: messageId }, local)).value;
  service.rebuildProjection(undefined);
  const row = h.db.conn
    .prepare('select status,id from messages where conversation_id=? and copied_from_id=?')
    .get(fork.id, messageId);
  expect(row).toMatchObject({ status: 'complete' });
});

it('replays attachment owners and leaves activity and file refs intact when the projection aborts', () => {
  const { agentId, conversationId } = h.addAgent('Editor');
  const { messageId } = h.send(conversationId, 'import history');
  const sessionId = service.sessionsList(conversationId)[0]?.id;
  expect(sessionId).toBeDefined();
  const blob = 'blb_' + '2'.repeat(64);
  h.db.write(({ conn }) => {
    conn
      .prepare("insert into blobs(id,size_bytes,mime,created_at) values(?,3,'audio/wav',0)")
      .run(blob);
    conn
      .prepare(
        "insert into message_attachments(message_id,ord,blob_id,name,mime,size_bytes) values(?,0,?,'voice','audio/wav',3)",
      )
      .run(messageId, blob);
    for (const kind of ['attachment', 'audio_block'])
      conn
        .prepare('insert into blob_refs(blob_id,owner_kind,owner_id,created_at)values(?,?,?,0)')
        .run(blob, kind, messageId + ':0');
    conn
      .prepare(
        "insert into agent_activity(id,agent_id,at,kind,key) values('activity',?,0,'message','agent.feed.replied')",
      )
      .run(agentId);
  });
  const snapshot = () =>
    ['messages', 'message_attachments', 'blob_refs', 'agent_activity'].map((table) =>
      h.db.conn.prepare('select * from ' + table).all(),
    );
  const initial = snapshot();
  h.db.conn.exec(
    "create temp trigger fail_replay after insert on messages begin select raise(abort,'rollback'); end",
  );
  expect(() => service.rebuildProjection(sessionId)).toThrow('rollback');
  expect(snapshot()).toEqual(initial);
  h.db.conn.exec('drop trigger fail_replay');
  service.rebuildProjection(sessionId);
  expect(snapshot()).toEqual(initial);
});

it('reads a closed imported session without opening a live one', () => {
  const { conversationId } = h.addAgent('Editor');
  const sent = h.send(conversationId, 'Historical reply');
  const sessionId = service.sessionsList(conversationId)[0]?.id;
  expect(sessionId).toBeDefined();
  h.core.transitions.apply(sent.runId, 'final', 'system');
  h.db.write(({ conn }) => {
    conn
      .prepare(
        "update sessions set opened_reason='import',status='closed',closed_at=created_at where id=?",
      )
      .run(sessionId);
    conn
      .prepare(
        "update conversations set origin='import',kind='session',status='archived',active_session_id=null where id=?",
      )
      .run(conversationId);
  });
  const page = service.messagesList({ conversationId, limit: 5 });
  expect(page.asOf.sessionId).toBe(sessionId);
  expect(page.items[0]?.id).toBe(sent.messageId);
  expect(service.sessionsList(conversationId)).toHaveLength(1);
  expect(() =>
    service.messagesReact({ messageId: sent.messageId, emoji: 'ok', on: true }, local),
  ).toThrow(expect.objectContaining({ code: 'conversation.read_only' }));
  expect(() => service.messagesDelete(sent.messageId, local)).toThrow(
    expect.objectContaining({ code: 'conversation.read_only' }),
  );
});
