import { afterEach, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { proposalFixture, note, caller } from './testing';
import { hostMemory } from './host';
import { snapshot } from './snapshot';
import { agentWrites } from './writes';
import { clusters } from './clusters';

const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of end.splice(0).reverse()) await f();
});
function setup() {
  const t = migratedTestDb(),
    run = seedToolRun(t);
  const h = proposalFixture(t, run, end);
  const recorded = {
    mode: 'full-access' as const,
    taint: 'clean' as const,
    sources: [],
    instructionSource: 'owner' as const,
    chainDepth: 0,
    unattended: true,
  };
  const home = () => agentWrites(h.d);
  const link = hostMemory(h.d);
  const call = { ...h.context(), recorded };
  return { ...h, call, link, home };
}
it('L11 AC 23: a disconnected search without snapshot is retryable and the run continues', async () => {
  const h = setup();
  const search = () => h.link.search(h.run.agentId, { query: 'pessoal' }, undefined);
  expect(search).toThrow(
    expect.objectContaining({ code: 'host.home_unreachable', retryable: true }),
  );
  expect(h.t.db.conn.prepare('SELECT status FROM runs').pluck().get()).toBe('running');
  expect((await h.remember()).status).toBe('saved');
});
it('L11 AC 24: mirror provenance and stricter taint apply to immediate home writes', async () => {
  const h = setup();
  const tainted = await h
    .home()
    .remember(note, { ...h.call, recorded: { ...h.call.recorded, taint: 'tainted' } });
  expect(await h.get(tainted.memory_id)).toMatchObject({
    status: 'pending',
    tainted: true,
    provenance: { sessionId: h.run.sessionId },
  });
  const clean = await h
    .home()
    .remember({ ...note, title: 'clean' }, { ...h.call, callId: h.t.ids.ulid() });
  expect(await h.get(clean.memory_id)).toMatchObject({ status: 'active', tainted: false });
  expect(await clusters(h.d, h.run.agentId, new AbortController().signal)).toEqual([]);
});
it('L11 AC 28: a write that comes twice from a host is stored once, in the session it came from', async () => {
  const h = setup();
  const saved = await h.home().remember(note, h.call);
  expect(await h.home().remember(note, h.call)).toEqual(saved);
  expect(
    h.t.db.conn
      .prepare('SELECT count(*) FROM memories WHERE session_id=?')
      .pluck()
      .get(h.run.sessionId),
  ).toBe(1);
  expect(h.appendBlock).toHaveBeenCalledTimes(1);
  await expect(h.home().remember({ ...note, title: 'stale' }, h.call)).rejects.toMatchObject({
    code: 'idempotency.conflict',
  });
});
it('L11 AC 29: the read-only host snapshot has the clean and the reviewed notes of the agent', async () => {
  const h = setup();
  const { agentId } = h.run;
  const copyFor = (external: boolean) => snapshot(h.d, agentId, { external });
  const own = await h.remember();
  await h.library.create({ ...note, scope: 'workspace' }, caller);
  h.t.db.write((tx) => h.draft(tx, agentId, [{ ...note, title: 'private' }]));
  h.t.db.conn.exec("UPDATE memories SET status='active' WHERE source='import'");
  const copy = copyFor(false);
  expect(copy.entries.map(({ id }) => id)).toEqual([own.memory_id]);
  expect(h.link.search(agentId, { query: 'pessoal' }, copy).items).toMatchObject([
    { memory_id: own.memory_id, updatedAt: expect.any(String), scope: 'agent' },
  ]);
  expect(h.link.search(agentId, { query: 'pessoal', scope: 'workspace' }, copy).items).toEqual([]);

  // Somebody read the third one and kept it. It still is no text for a run from outside.
  h.t.db.conn.exec("UPDATE memories SET reviewed_at=1 WHERE source='import'");
  expect(copyFor(false).entries).toHaveLength(2);
  expect(copyFor(true).entries).toEqual([]);
  h.t.db.conn.exec("UPDATE agents SET external_memory='pinned-and-recall'");
  expect(copyFor(true).entries.map(({ id }) => id)).toEqual([own.memory_id]);

  await h.library.delete({ ids: [own.memory_id] }, caller);
  expect(copyFor(true).entries).toEqual([]);
});
it('L11 AC 30: replay preserves recorded taint and source details on a clean mirror', async () => {
  const h = setup();
  await h.home().remember(note, {
    ...h.call,
    recorded: { ...h.call.recorded, taint: 'tainted', sources: ['web_fetch'] },
  });
  expect(h.last()).toMatchObject({
    kind: 'memory.write',
    details: {
      rows: expect.arrayContaining([{ labelKey: 'approval.memory.source', value: 'web_fetch' }]),
    },
  });
  expect(
    h.t.db.conn.prepare("SELECT count(*) FROM memories WHERE status='active'").pluck().get(),
  ).toBe(0);
});
it('L11 AC 29: offline recall applies the same query and context budgets as home', async () => {
  const h = setup();
  await h.remember();
  await h.remember({ title: 'next' });
  const { agentId } = h.run;
  const copy = snapshot(h.d, agentId, { external: false });
  const estimateTokens = (s: string) => (s.startsWith('- [') ? 600 : s.length);
  const link = hostMemory({ estimateTokens });
  expect(link.recall(agentId, 'pessoal', copy)).toHaveLength(1);
  expect(link.recall(agentId, 'a'.repeat(512) + ' pessoal', copy)).toEqual([]);
});

it('preserves the mandatory review across offline replay without inventing taint', async () => {
  const h = setup();
  for (let round = 0; round < 2; round++)
    await h.home().remember(note, { ...h.call, askReasons: ['rule_ask'] });
  expect(h.last()).toMatchObject({
    blocking: false,
    kind: 'memory.write',
    reasonCodes: ['rule_ask'],
  });
  expect(h.appendBlock).toHaveBeenCalledTimes(1);
  expect(h.t.db.conn.prepare('select status, tainted from memories').get()).toEqual({
    status: 'pending',
    tainted: 0,
  });
});

it('L11 §5.10: a host gets the newest notes up to 1 MiB of text', async () => {
  const h = setup();
  await h.remember();
  const { conn } = h.t.db;
  const [first] = conn.prepare('select * from memories').all() as Record<string, unknown>[];
  const names = Object.keys(first ?? {});
  const add = conn.prepare(
    `insert into memories (${names.join(', ')}) values (${names.map((n) => `@${n}`).join(', ')})`,
  );
  conn.prepare("update memories set status = 'active', tainted = 0, updated_at = 0").run();
  const last = Number(first?.['seq']);
  for (let i = 1; i <= 300; i += 1)
    add.run({
      ...{ ...first, id: h.t.ids.next('mem'), seq: last + i, status: 'active', tainted: 0 },
      ...{
        title: `Note ${i.toString()}`,
        content: 'x'.repeat(4_000),
        content_hash: i.toString(16).padStart(64, '0'),
      },
      updated_at: i,
    });
  const { entries } = snapshot(h.d, h.run.agentId, { external: false });
  expect(entries[0]).toMatchObject({ title: 'Note 300' });
  const bytes = entries.reduce((sum, one) => sum + one.title.length + one.content.length, 0);
  expect(bytes).toBeLessThanOrEqual(1_048_576);
  expect(entries.length).toBeGreaterThan(255);
});
