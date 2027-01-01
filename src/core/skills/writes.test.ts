import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { createLibrary, type Library } from './library';
import { read } from './records';
import { createWrites } from './writes';
import { fixture, form, local, device } from './testing';
import type { SkillWrite } from './ports';

let t: ReturnType<typeof migratedTestDb>, f: ReturnType<typeof fixture>, lib: Library;
let writes: ReturnType<typeof createWrites>, run: ReturnType<typeof seedToolRun>;
const clean = { tainted: false, exposed: false, external: false, sources: [] };
function request(name: string, overrides: Partial<SkillWrite> = {}): SkillWrite {
  return {
    ...clean,
    agentId: run.agentId,
    rootRunId: run.runId,
    runId: run.runId,
    callId: t.ids.ulid(),
    mode: 'ask',
    depth: 0,
    op: 'create_skill',
    input: {
      name,
      title: 'Weekly plan',
      description: 'Plan the week for our team.',
      instructions: 'Plan it.',
    },
    ...overrides,
  };
}
function pendingApproval(id: string) {
  const value = t.db.conn
    .prepare(
      "select id from approvals where kind='skill.write' and state='pending' and subject_ref=?",
    )
    .pluck()
    .get(id);
  return idSchema('apr').parse(value);
}
function decide(skillId: string, answer: 'allow-once' | 'deny' | 'expired' = 'allow-once') {
  t.db.write((tx) => {
    const id = pendingApproval(skillId);
    if (answer === 'expired')
      tx.conn.prepare("update approvals set state='expired' where id=?").run(id);
    else
      tx.conn.prepare("update approvals set state='answered',answer=? where id=?").run(answer, id);
    writes.resolveApproval(tx, id);
    writes.resolveApproval(tx, id);
  });
}
beforeEach(() => {
  t = migratedTestDb();
  f = fixture(t);
  run = seedToolRun(t);
  lib = createLibrary(f.deps);
  writes = createWrites(lib.ctx);
});
afterEach(() => f.close());

it('L12 AC 6: allows own writes but asks for taint, exposure and global revisions', async () => {
  const result = await writes.write(request('one'));
  expect(result.status).toBe('created');
  expect(lib.load(run.agentId, 'one')).toMatchObject({
    agentId: run.agentId,
    scriptsTrusted: false,
    scope: 'agent',
  });
  for (const [name, flags] of [
    ['unsafe', { tainted: true }],
    ['knowledge', { exposed: true, sources: ['attachment'] }],
  ] as const) {
    const ask = await writes.write(request(name, flags));
    expect(ask.status).toBe('pending_approval');
    expect(lib.search(run.agentId, name)).toEqual([]);
    decide(String(ask.skill_id));
    expect(read(lib.ctx, String(ask.skill_id))).toMatchObject({
      trusted: false,
      author: 'agent',
      tainted: name === 'unsafe',
      runId: run.runId,
    });
  }
  const { id } = (await lib.service.create({ form: form('global') }, local)).value;
  const revise = request('global', {
    op: 'revise_skill',
    input: { name: 'global', note: 'Detail', instructions: 'New plan.' },
  });
  expect(await writes.write(revise)).toMatchObject({ skill_id: id, status: 'pending_approval' });
  expect(lib.load(run.agentId, 'global')).toMatchObject({ version: 1, instructions: 'Plan it.' });
  decide(id);
  expect(lib.load(run.agentId, 'global')).toMatchObject({ version: 2, instructions: 'New plan.' });
});

it('L12 AC 18: an untainted global proposal requires an explicit approval with a global flag', async () => {
  const raise = vi.spyOn(lib.ctx.approvals, 'raise');
  const create = request('example');
  create.input = { ...(create.input as object), scope: 'global' };
  const result = await writes.write(create);
  expect(result.status).toBe('pending_approval');
  expect(raise.mock.calls[0]?.[0]).toMatchObject({
    kind: 'skill.write',
    details: { global: true, external: false },
  });
  decide(String(result.skill_id));
  expect(lib.load(run.agentId, 'example')).toMatchObject({
    scope: 'global',
    scriptsTrusted: false,
  });
});

it('L12 AC 19: a full-access external write asks despite an allow rule and stamps the approved version', async () => {
  const raise = vi.spyOn(lib.ctx.approvals, 'raise');
  t.db.write((tx) =>
    tx.conn
      .prepare(
        "update runs set instruction_source='external',permission_mode='full-access' where id=?",
      )
      .run(run.runId),
  );
  t.db.write((tx) =>
    tx.conn
      .prepare(
        `insert into guardrail_rules(id,agent_id,effect,matcher,tool_name,status,source,created_by,created_at)
 values(?,?,'allow','{"kind":"tool"}','create_skill','active','approval','local-desktop',0)`,
      )
      .run(t.ids.next('rul'), run.agentId),
  );
  const result = await writes.write(request('outside', { external: true, mode: 'full-access' }));
  expect(result.status).toBe('pending_approval');
  expect(raise.mock.calls[0]?.[0]).toMatchObject({
    kind: 'skill.write',
    details: { external: true },
    options: ['allow-once', 'deny'],
  });
  decide(String(result.skill_id));
  expect(read(lib.ctx, String(result.skill_id))).toMatchObject({
    tainted: true,
    trusted: false,
    author: 'agent',
  });
});

it('L12 AC 22: persists per-run and local-day write limits across restarts, including proposals', async () => {
  const initial = run;
  const put = (name: string) => writes.write(request(name, { tainted: true }));
  for (let group = 0; group < 5; group++) {
    if (group) {
      const next = seedToolRun(t);
      run = { ...next, agentId: initial.agentId };
      t.db.write((tx) =>
        tx.conn.prepare('update runs set agent_id=? where id=?').run(run.agentId, run.runId),
      );
    }
    for (let i = 0; i < 10; i++) await put('name-' + group + '-' + i);
    writes = createWrites(lib.ctx);
    await expect(put('overflow')).rejects.toMatchObject({ code: 'skill.limit_reached' });
  }
  const next = seedToolRun(t);
  run = { ...next, agentId: initial.agentId };
  t.db.write((tx) =>
    tx.conn.prepare('update runs set agent_id=? where id=?').run(run.agentId, run.runId),
  );
  await expect(put('overflow')).rejects.toMatchObject({ code: 'skill.limit_reached' });
  expect(t.db.conn.prepare('select count(*) from skills').pluck().get()).toBe(50);
  expect(t.db.conn.prepare('select count(*) from approvals').pluck().get()).toBe(50);
  t.clock.advance(86_400_000);
  expect((await put('fresh')).status).toBe('pending_approval');
});

it('L12 AC 20: replays the original host call once, retains source provenance and refuses call-id reuse', async () => {
  const { id } = (await lib.service.create({ form: form('own', run.agentId) }, local)).value;
  const queue: SkillWrite[] = [];
  const host = createWrites({
    ...lib.ctx,
    host: {
      connected: () => false,
      send: () => {
        throw new Error('offline');
      },
      refused: vi.fn(),
      async defer(r) {
        queue.push(r);
      },
    },
  });
  const edit = request('own', {
    op: 'revise_skill',
    input: { name: 'own', note: 'Detail', instructions: 'New method.' },
  });
  const deferred = request('outside', { external: true, tainted: true, sources: ['page'] });
  expect(await host.write(edit)).toMatchObject({ status: 'deferred', callId: edit.callId });
  expect(await host.write(deferred)).toMatchObject({ status: 'deferred', callId: deferred.callId });
  expect(queue).toEqual([edit, deferred]);
  expect(read(lib.ctx, id).version).toBe(1);
  const value = await writes.replay(edit, clean);
  const reopened = createWrites(createLibrary(f.deps).ctx);
  expect(await reopened.replay(edit, clean)).toEqual(value);
  expect(read(lib.ctx, id)).toMatchObject({
    version: 2,
    author: 'agent',
    instructions: 'New method.',
  });
  await expect(
    reopened.replay({ ...edit, input: { name: 'own', note: 'Different' } }, clean),
  ).rejects.toMatchObject({ code: 'db.conflict' });
  const raise = vi.spyOn(lib.ctx.approvals, 'raise');
  const pending = await writes.replay(deferred, clean);
  expect(pending.status).toBe('pending_approval');
  expect(raise.mock.calls[0]?.[0].details.rows).toContainEqual(
    expect.objectContaining({ value: expect.stringContaining('page') }),
  );
  decide(String(pending.skill_id));
  expect(read(lib.ctx, String(pending.skill_id))).toMatchObject({ tainted: true, trusted: false });
  const stricter = await writes.replay(request('later'), {
    ...clean,
    tainted: true,
    sources: ['desktop'],
  });
  expect(stricter.status).toBe('pending_approval');
});

it('rechecks the review grant when bytes return after denial', async () => {
  const { id } = (await lib.service.create({ form: form('pending-read', run.agentId) }, local))
    .value;
  await writes.write(
    request('pending-read', {
      op: 'revise_skill',
      tainted: true,
      input: {
        name: 'pending-read',
        note: 'Review file',
        files: [{ path: 'a.txt', text: 'draft' }],
      },
    }),
  );
  const key = { id, approvalId: pendingApproval(id), path: 'a.txt' };
  const reading = lib.service.file(key, local);
  decide(id, 'deny');
  await expect(reading).rejects.toMatchObject({ code: 'skill.not_found' });
});

it('closes local preview access at expiry before the sweeper runs', async () => {
  const id = String((await writes.write(request('expire', { tainted: true }))).skill_id);
  const key = { id, approvalId: pendingApproval(id) };
  expect((await lib.service.get(key, local)).version).toBe(1);
  t.db.write((tx) =>
    tx.conn
      .prepare('update approvals set expires_at=? where id=?')
      .run(t.clock.now() + 100, key.approvalId),
  );
  t.clock.advance(100);
  await expect(Promise.resolve().then(() => lib.service.get(key, local))).rejects.toMatchObject({
    code: 'skill.not_found',
  });
});

it('drops expired proposals, protects a concurrent edit and releases only pending file references', async () => {
  const draft = request('discard', { tainted: true });
  const pending = await writes.write(draft);
  decide(String(pending.skill_id), 'expired');
  expect(t.db.conn.prepare('select count(*) from skills').pluck().get()).toBe(0);
  const { id } = (await lib.service.create({ form: form('live', run.agentId) }, local)).value;
  const revision = request('live', {
    op: 'revise_skill',
    tainted: true,
    input: { name: 'live', note: 'New file', files: [{ path: 'a.txt', text: 'do not keep' }] },
  });
  await writes.write(revision);
  const proposal = { id, approvalId: pendingApproval(id) };
  expect((await lib.service.get(proposal, local)).version).toBe(2);
  await expect(lib.service.file({ ...proposal, path: 'a.txt' }, device)).rejects.toMatchObject({
    code: 'skill.not_found',
  });
  expect(
    t.db.conn
      .prepare("select count(*) from blob_refs where owner_id glob 'pending:*'")
      .pluck()
      .get(),
  ).toBe(1);
  await lib.service.update(
    { id, baseVersion: 1, form: { ...form('live', run.agentId), instructions: 'User choice' } },
    local,
  );
  await expect(lib.service.file({ ...proposal, path: 'a.txt' }, local)).rejects.toMatchObject({
    code: 'skill.not_found',
  });
  decide(id);
  expect(read(lib.ctx, id)).toMatchObject({ version: 2, instructions: 'User choice', files: [] });
  expect(
    t.db.conn
      .prepare("select count(*) from blob_refs where owner_id glob 'pending:*'")
      .pluck()
      .get(),
  ).toBe(0);
  expect(
    t.db.conn.prepare('select count(*) from approvals where payload is not null').pluck().get(),
  ).toBe(0);
});

it('rejects invalid paths and non-text data before creating any durable records', async () => {
  const original = request('bad');
  for (const file of [
    { path: '../file', text: 'x' },
    { path: 'a', text: 'a\0' },
    { path: 'b', text: 'é'.repeat(131073) },
  ]) {
    const input = { ...(original.input as object), files: [file] };
    await expect(writes.write({ ...original, input })).rejects.toMatchObject({
      code: expect.any(String),
    });
  }
  expect(t.db.conn.prepare('select count(*) from skills').pluck().get()).toBe(0);
  expect(t.db.conn.prepare('select count(*) from skill_writes').pluck().get()).toBe(0);
  expect(t.db.conn.prepare('select count(*) from blob_refs').pluck().get()).toBe(0);
});

it('keeps edited proposals local and gives each version a new card, invalidating stale answers', async () => {
  const result = await writes.write(request('review', { tainted: true }));
  const id = String(result.skill_id);
  const current = () => pendingApproval(id);
  const first = String(current());
  expect(await lib.service.get({ id }, local)).toMatchObject({ version: 1 });
  await expect(Promise.resolve().then(() => lib.service.get({ id }, device))).rejects.toMatchObject(
    { code: 'skill.not_found' },
  );
  const input = {
    id,
    baseVersion: 1,
    form: { ...form('review', run.agentId), instructions: 'Revised by owner.' },
  };
  await expect(lib.service.update(input, device)).rejects.toMatchObject({
    code: 'skill.not_found',
  });
  await lib.service.update(input, local);
  expect(current()).not.toBe(first);
  expect(t.db.conn.prepare('select state,payload from approvals where id=?').get(first)).toEqual({
    state: 'cancelled',
    payload: null,
  });
  t.db.write((tx) => writes.resolveApproval(tx, first));
  expect(lib.index(run.agentId)).toEqual([]);
  decide(id);
  expect(lib.load(run.agentId, 'review')).toMatchObject({
    instructions: 'Revised by owner.',
    version: 2,
    scriptsTrusted: false,
  });
});

it('L09 §5.8.1: clean skill writes retain a rule ask on replay without tainting the skill', async () => {
  const first = request('review', { askReasons: ['rule_ask'] });
  const result = await writes.write(first);
  expect(result.status).toBe('pending_approval');
  expect(await writes.replay(first, clean)).toEqual(result);
  expect(lib.search(run.agentId, 'review')).toEqual([]);
  decide(String(result.skill_id));
  expect(read(lib.ctx, String(result.skill_id))).toMatchObject({
    title: 'Weekly plan',
    tainted: false,
  });
  const revise = request('review', {
    op: 'revise_skill',
    askReasons: ['mode_ask'],
    input: { name: 'review', title: 'New title', note: 'Rename' },
  });
  expect((await writes.write(revise)).status).toBe('pending_approval');
  expect(
    t.db.conn.prepare('select kind,blocking,reason_codes from approvals order by rowid').all(),
  ).toEqual([
    { kind: 'skill.write', blocking: 0, reason_codes: '["rule_ask"]' },
    { kind: 'skill.write', blocking: 0, reason_codes: '["mode_ask"]' },
  ]);
  decide(String(result.skill_id), 'deny');
  expect(lib.load(run.agentId, 'review').title).toBe('Weekly plan');
});
