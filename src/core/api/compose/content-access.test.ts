import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb, seedSession } from '../../db/testing';
import { contentVisibility, audioWriter } from './content-access';

let t: ReturnType<typeof migratedTestDb>;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

it('L14 §3: content reads require the live owner and prevent cross-agent and webhook access', () => {
  const { conversationId, agentId } = seedSession(t.db, t.ids);
  const visible = contentVisibility(t.db);
  const agent = `agent:${agentId}` as const;
  const other = `agent:${t.ids.next('agt')}` as const;
  const device = `device:${t.ids.next('dev')}` as const;
  expect(visible.conversation(agent, conversationId)).toBe(true);
  expect(visible.conversation(other, conversationId)).toBe(false);
  expect(visible.conversation(device, conversationId)).toBe(true);
  expect(visible.agent(agent, agentId)).toBe(true);
  expect(visible.agent('webhook:external', agentId)).toBe(false);
  expect(visible.agent('pairing', agentId)).toBe(false);
  expect(visible.agent(other, agentId)).toBe(false);
  expect(visible.skill('system', t.ids.next('skl'))).toBe(false);
  expect(visible.template(device, t.ids.next('tpl'))).toBe(false);
  t.db.conn.prepare('UPDATE conversations SET deleted_at=1 WHERE id=?').run(conversationId);
  expect(visible.conversation(device, conversationId)).toBe(false);
  expect(visible.conversation(agent, conversationId)).toBe(false);
  t.db.conn.prepare("UPDATE agents SET state='deleting' WHERE id=?").run(agentId);
  expect(visible.agent(device, agentId)).toBe(false);
});

it('L14 AC 36: only the selected recording gets a transcript event in the derivative transaction', () => {
  const { conversationId, sessionId } = seedSession(t.db, t.ids);
  const id = t.ids.next('msg');
  const blobId = 'blb_' + 'a'.repeat(64);
  const block = {
    type: 'audio' as const,
    title: 'Voice',
    blobId,
    waveform: [1, 0],
    durationSeconds: 1,
  };
  const blocks = JSON.stringify([{ type: 'text', markdown: 'hello' }, block]);
  const db = t.db.conn;
  db.prepare(
    `insert into messages(id,conversation_id,session_id,ord,author_kind,status,blocks,text,first_seq,last_seq,created_at,updated_at)
 values(?,?,?,1,'user','complete',?,'',1,1,0,0)`,
  ).run(id, conversationId, sessionId, blocks);
  db.prepare("insert into blobs(id,size_bytes,mime,created_at) values(?,1,'audio/wav',0)").run(
    blobId,
  );
  db.prepare(
    "insert into message_attachments(message_id,ord,blob_id,name,mime,size_bytes) values(?,0,?,'a.wav','audio/wav',1)",
  ).run(id, blobId);
  const updateIn = vi.fn(),
    appendIn = vi.fn(() => 2);
  const w = audioWriter(() => ({ updateIn, appendIn }));
  t.db.write((tx) => {
    w.appendTranscript(tx, id, 0, blobId, 'ignored', undefined);
    expect(updateIn).not.toHaveBeenCalled();
    expect(() => w.appendTranscript(tx, id, 1, blobId, 'wrong', 1)).toThrow();
    expect(() => w.appendTranscript(tx, id, 0, blobId, 'wrong', 0)).toThrow();
    w.appendTranscript(tx, id, 0, blobId, 'hello', 1);
    expect(updateIn).toHaveBeenCalledExactlyOnceWith(
      tx,
      id,
      1,
      { ...block, transcript: 'hello' },
      'voice.transcribe',
    );
    w.appendAudio(tx, id, block);
    expect(appendIn).toHaveBeenCalledWith(tx, id, block);
  });
});
