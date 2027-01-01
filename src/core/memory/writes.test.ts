import { afterEach, expect, it, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { proposalFixture, caller, note } from './testing';
import { day } from './spaces';

const clean: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of clean.splice(0)) await f();
});
function setup() {
  const t = migratedTestDb(),
    run = seedToolRun(t);
  return proposalFixture(t, run, clean);
}
it('L11 AC 1: clean remember writes full provenance and appends a saved memory card', async () => {
  const h = setup();
  const result = await h.remember();
  const record = await h.get(result.memory_id);
  expect(record).toMatchObject({
    source: 'agent',
    status: 'active',
    provenance: {
      ...h.run,
      conversationId: expect.stringMatching(/^cnv_/),
      messageId: h.messageId,
    },
  });
  expect(h.appendBlock).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ status: 'saved', memoryId: record.id }),
  );
});
it('L11 AC 2, L09 AC 21: web taint sends nonblocking writes for review with approval provenance', async () => {
  const h = setup();
  h.d.taint.state = () => 'tainted';
  const result = await h.remember();
  expect((await h.get(result.memory_id)).status).toBe('pending');
  const approval = h.last();
  expect(approval).toMatchObject({
    kind: 'memory.write',
    blocking: false,
    reasonCodes: ['tainted_persistent'],
  });
  await h.answer();
  expect(await h.get(result.memory_id)).toMatchObject({
    status: 'active',
    tainted: true,
    provenance: { approvalId: approval.id },
  });
  await h.remember({ title: 'another' });
  await h.answer('deny');
  expect((await h.remember({ title: 'another' })).status).toBe('duplicate');
});
it('L11 AC 3: workspace asks and coerces project notes to facts', async () => {
  const h = setup();
  const result = await h.remember({ scope: 'workspace', kind: 'project' });
  expect(await h.get(result.memory_id)).toMatchObject({
    scope: 'workspace',
    kind: 'fact',
    status: 'pending',
  });
  expect(h.last().kind).toBe('memory.write');
});
it('L11 AC 4, L09 AC 50: pin requests cannot inherit full access or persistent allow and denial keeps an existing note', async () => {
  const h = setup();
  h.t.db.conn.exec("UPDATE runs SET permission_mode='full-access'");
  const result = await h.remember({ pin: true });
  expect(h.last()).toMatchObject({
    options: ['allow-once', 'deny'],
    reasonCodes: ['pin_request'],
    details: { rows: expect.arrayContaining([{ labelKey: 'approval.memory.pin', value: 'true' }]) },
  });
  expect((await h.get(result.memory_id)).pinned).toBe(false);
  await expect(h.answer('always-allow')).rejects.toMatchObject({
    code: 'approval.always_not_offered',
  });
  await h.answer();
  expect((await h.get(result.memory_id)).pinned).toBe(true);
  const old = await h.remember({ title: 'other' });
  expect((await h.remember({ title: 'other', pin: true })).memory_id).toBe(old.memory_id);
  await h.answer('deny');
  expect(await h.get(old.memory_id)).toMatchObject({ pinned: false, status: 'active' });
});
it('L11 AC 6: updates an eligible close match only, preserving pinned and user text', async () => {
  const h = setup();
  const result = await h.remember();
  const row = h.t.db.conn.prepare('SELECT seq FROM memories').pluck().get();
  h.d.embeddings.retrieve = vi.fn(async () => [
    { seq: Number(row), vectorRank: 1, lexicalRank: null, cosine: 0.95, score: 1 / 61 },
  ]);
  expect((await h.remember({ title: 'near' })).status).toBe('updated');
  const entry = await h.get(result.memory_id);
  expect(entry.revisions[0]?.title).toBe(note.title);
  await h.library.update({ id: result.memory_id, patch: { pinned: true } }, caller);
  expect((await h.remember({ title: 'next' })).status).toBe('saved');
  await h.library.update({ id: result.memory_id, patch: { pinned: false, title: 'mine' } }, caller);
  expect((await h.remember({ title: 'next again' })).status).toBe('saved');
  expect((await h.get(entry.id)).title).toBe('mine');
});
it('L11 AC 15: limits a run to twenty successful writes and rejects an extra pin or active entry', async () => {
  const h = setup();
  for (let i = 0; i < 20; i++) await h.remember({ title: 'note ' + i });
  await expect(h.remember()).rejects.toMatchObject({ code: 'memory.limit_reached' });
  h.t.db.conn.exec('UPDATE memories SET pinned=1');
  const create = () =>
    h.library.create({ ...note, scope: 'agent', agentId: h.run.agentId, pinned: true }, caller);
  expect(create).toThrow('memory.pin_limit');
  h.t.db.conn
    .prepare(
      `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1980)
 INSERT INTO memories(id,agent_id,scope,kind,title,content,source,status,content_hash,created_at,updated_at)
 SELECT 'seed'||x,?,'agent','fact','t','c','user','active',printf('%064d',x),0,0 FROM n`,
    )
    .run(h.run.agentId);
  expect(create).toThrow('memory.limit_reached');
});
it('L11 AC 16: refuses redactor matches before sending or persisting any text', async () => {
  const h = setup();
  h.d.redactor.containsSecret = () => true;
  const embed = vi.spyOn(h.d.embeddings, 'retrieve');
  await expect(h.remember()).rejects.toMatchObject({ code: 'memory.contains_secret' });
  expect(embed).not.toHaveBeenCalled();
  expect(h.appendBlock).not.toHaveBeenCalled();
});
it('L11 AC 17: knowledge exposure asks without promoting the session to tainted', async () => {
  const h = setup();
  h.d.taint.state = () => 'exposed';
  const result = await h.remember();
  expect(await h.get(result.memory_id)).toMatchObject({ status: 'pending', tainted: false });
  expect(h.last().kind).toBe('memory.write');
  expect(h.d.taint.raise).not.toHaveBeenCalled();
});
it('L11 AC 18: rejects the same proposal for seven days without refreshing the rejection date', async () => {
  const h = setup();
  await h.remember({ pin: true });
  await h.answer('deny');
  h.t.clock.advance(3 * day);
  expect((await h.remember({ pin: true })).status).toBe('duplicate');
  h.t.clock.advance(4 * day);
  expect((await h.remember({ pin: true })).status).toBe('pending_approval');
});
it('L11 AC 19: unattended forget asks and an intervening edit invalidates the deletion', async () => {
  const h = setup();
  const r = await h.remember();
  h.t.db.conn.exec('UPDATE runs SET unattended=1');
  await h.writes.forget({ memory_id: r.memory_id }, h.context());
  expect(h.last().kind).toBe('memory.delete');
  await h.library.update({ id: r.memory_id, patch: { title: 'edited' } }, caller);
  await h.answer();
  expect((await h.get(r.memory_id)).title).toBe('edited');
});
it('L11 AC 27: an external write asks with provenance even in full access', async () => {
  const h = setup();
  h.t.db.conn.exec("UPDATE runs SET instruction_source='external',permission_mode='full-access'");
  const r = await h.remember();
  expect(await h.get(r.memory_id)).toMatchObject({ tainted: true, status: 'pending' });
  expect(h.last().details.external).toBe(true);
});
it('L11 AC 33: checks pin capacity again at approval and saves unpinned with a warning', async () => {
  const h = setup();
  const r = await h.remember({ pin: true });
  for (let i = 0; i < 20; i++)
    await h.library.create(
      { ...note, scope: 'agent', agentId: h.run.agentId, title: 'pin' + i, pinned: true },
      caller,
    );
  expect(await h.answer()).toBe('memory.pin_limit');
  expect(h.last().details.warning).toBe('memory.pin_limit');
  expect(await h.answer()).toBe('memory.pin_limit');
  expect(h.appendBlock).toHaveBeenCalledTimes(2);
  expect(await h.get(r.memory_id)).toMatchObject({ status: 'active', pinned: false });
  expect(h.appendBlock).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ status: 'saved', warning: 'memory.pin_limit' }),
  );
});
it('L11 AC 34: approved tainted near duplicates remain separate', async () => {
  const h = setup();
  const first = await h.remember();
  h.d.taint.state = () => 'tainted';
  h.d.embeddings.retrieve = vi.fn(async () => [
    { seq: 1, vectorRank: 1, lexicalRank: null, cosine: 0.95, score: 1 / 61 },
  ]);
  const second = await h.remember({ title: 'near' });
  await h.answer();
  expect((await h.get(first.memory_id)).title).toBe(note.title);
  expect(await h.get(second.memory_id)).toMatchObject({ status: 'active', tainted: true });
  expect(h.d.embeddings.retrieve).not.toHaveBeenCalled();
});
it('L11 AC 6: a delayed match cannot overwrite a concurrent write to its candidate', async () => {
  const h = setup();
  const original = await h.remember();
  const seq = Number(h.t.db.conn.prepare('SELECT seq FROM memories').pluck().get());
  const hits = [{ seq, vectorRank: 1, lexicalRank: null, cosine: 0.96, score: 1 / 61 }];
  h.d.embeddings.retrieve = vi
    .fn(async () => hits)
    .mockImplementationOnce(async () => {
      expect((await h.remember({ title: 'newer' })).status).toBe('updated');
      return hits;
    });
  expect((await h.remember({ title: 'delayed' })).status).toBe('saved');
  expect((await h.get(original.memory_id)).title).toBe('newer');
});
it('L11 AC 15: rejects an exhausted daily budget before sending a query to an embedding provider', async () => {
  const h = setup();
  const key = 'memory.day.' + h.run.agentId + '.' + h.d.dayOf(h.d.clock.now());
  h.t.db.write((tx) => h.d.meta.set(tx, key, 200));
  const retrieve = vi.spyOn(h.d.embeddings, 'retrieve');
  await expect(h.remember()).rejects.toMatchObject({ code: 'memory.limit_reached' });
  expect(retrieve).not.toHaveBeenCalled();
});
it('L11 AC 12: forgotten cards keep their original message and cannot resolve to a later copy', async () => {
  const h = setup();
  const first = await h.remember();
  const card = h.appendBlock.mock.calls[0]?.[1];
  await h.writes.forget({ memory_id: first.memory_id }, h.context());
  expect(h.appendBlock).toHaveBeenCalledTimes(1);
  expect(card).toMatchObject({
    memoryId: first.memory_id,
    messageId: h.messageId,
    status: 'saved',
  });
  expect((await h.remember()).memory_id).not.toBe(first.memory_id);
  expect(() => h.library.get({ id: first.memory_id }, caller)).toThrow('memory.not_found');
});

it('L09 §5.8.1: a rule asks once for clean memory changes and survives a replay', async () => {
  const h = setup();
  const save = { ...h.context(), askReasons: ['rule_ask'] };
  const pending = await h.writes.remember(note, save);
  expect(pending.status).toBe('pending_approval');
  expect(await h.writes.remember(note, save)).toEqual(pending);
  expect(h.last()).toMatchObject({
    blocking: false,
    kind: 'memory.write',
    reasonCodes: ['rule_ask'],
  });
  await h.answer();
  expect(await h.get(pending.memory_id)).toMatchObject({ status: 'active', tainted: false });
  const del = { ...h.context(), askReasons: ['mode_ask'] };
  const remove = { memory_id: pending.memory_id };
  const ask = await h.writes.forget(remove, del);
  expect(ask.status).toBe('pending_approval');
  expect(await h.writes.forget(remove, del)).toEqual(ask);
  expect(h.last()).toMatchObject({
    blocking: false,
    kind: 'memory.delete',
    reasonCodes: ['mode_ask'],
  });
  expect(h.t.db.conn.prepare('select count(*) from approvals').pluck().get()).toBe(2);
  await h.answer('deny');
  expect(await h.get(pending.memory_id)).toMatchObject({ status: 'active' });
});
