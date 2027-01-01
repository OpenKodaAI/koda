import { it, afterEach, expect, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { createModelPolicy, type DirectoryConnection, type DirectoryModel } from '../model-policy';
import { createUsageLedger } from '../usage';
import { memoryFixture, caller } from './testing';
import { consolidation } from './consolidate';
import { createLibrary } from './library';
import { insert } from './mutations';
import { day } from './spaces';

const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of end.splice(0).reverse()) await f();
});
function setup() {
  const t = migratedTestDb(),
    run = seedToolRun(t);
  const { d } = memoryFixture(t, run, end);
  const cloud = t.ids.next('prv'),
    local = t.ids.next('prv');
  const connections: DirectoryConnection[] = [cloud, local].map((id) => ({
    id,
    status: 'connected',
    defaultCredentialId: null,
    source: id === local ? 'local' : 'api',
  }));
  const models: DirectoryModel[] = connections.map((c) => ({
    id: c.id + ':chat',
    connectionId: c.id,
    kind: 'chat',
    tier: 'flagship',
    runtime: 'native',
    enabled: true,
    available: true,
  }));
  d.policy = createModelPolicy({
    ...d,
    agents: { get: () => undefined, referencing: () => [] },
    directory: {
      connections: () => connections,
      connection: (id) => connections.find((c) => c.id === id),
      models: (id) => models.filter((m) => m.connectionId === id),
      model: (id) => models.find((m) => m.id === id),
      credential: () => undefined,
    },
  }).policy;
  const ledger = createUsageLedger({
    ...d,
    logger: t.logger,
    priceRules: { priceRuleAt: () => null },
    timezone: () => 'UTC',
  });
  const jobs = consolidation(d);
  end.push(async () => {
    await jobs.close();
    ledger.close();
  });
  const { conn } = t.db;
  conn.prepare('UPDATE agents SET provider_id=?,model_id=?').run(local, local + ':chat');
  conn.prepare('UPDATE model_defaults SET chat_model_id=?').run(cloud + ':chat');
  const call = vi.fn<typeof d.net.oneShot>(async (input) => {
    const source = input.modelId === local + ':chat' ? 'local' : 'api';
    ledger.record({
      purpose: input.purpose,
      startedAt: t.clock.now(),
      at: t.clock.now(),
      runtime: 'native',
      source,
      modelId: input.modelId,
      providerId: source === 'local' ? local : cloud,
      providerBrand: 'ollama',
      providerLabel: 'test',
      credentialId: null,
      modelSlug: 'chat',
      modelLabel: 'test',
      calls: 1,
      usage: null,
      status: 'ok',
      idempotencyKey: t.ids.ulid(),
      attribution: input.attribution,
    });
    return {
      text: JSON.stringify({ title: 'merged ' + t.ids.ulid(), content: 'merged', kind: 'fact' }),
      usage: null,
      latencyMs: 0,
    };
  });
  d.net = { oneShot: call };
  function seed(n: number) {
    return t.db.write((tx) =>
      Array.from(
        { length: n },
        (_, i) =>
          insert(
            d,
            tx,
            {
              owner: run.agentId,
              source: 'agent',
              pending: false,
              tainted: false,
              pin: false,
              kind: 'fact',
              title: i < 4 ? 'topic ' + (i % 2) : 'unique ' + t.ids.ulid(),
              content: 'version ' + t.ids.ulid(),
            },
            'system',
          ).row,
      ),
    );
  }
  return {
    t,
    run,
    d,
    conn,
    call,
    seed,
    local,
    cloud,
    jobs,
    lib: createLibrary(d),
    execute: () => jobs.now(run.agentId),
  };
}
it('L11 AC 11: consolidates two eligible clusters with usage attribution and restorable merged sources', async () => {
  const h = setup();
  const rows = h.seed(53);
  h.conn.exec(
    "UPDATE memories SET source='user' WHERE seq=51;UPDATE memories SET tainted=1 WHERE seq=52;UPDATE memories SET pinned=1 WHERE seq=53",
  );
  expect((await h.execute()).value).toEqual({ merged: 2, removed: 2 });
  expect(
    h.conn
      .prepare("SELECT count(*) FROM usage_events WHERE purpose='memory-consolidation'")
      .pluck()
      .get(),
  ).toBe(2);
  const entry = await h.lib.get({ id: rows[2]!.id }, caller);
  const old = entry.revisions.find((r) => r.content === rows[0]?.content)!;
  const restored = await h.lib.restoreRevision({ id: rows[2]!.id, rev: old.rev }, caller);
  expect(restored.value.content).toBe(rows[0]?.content);
  for (const row of rows.slice(-3))
    expect((await h.lib.get({ id: row.id }, caller)).content).toBe(row.content);
});
it('L05 §5.13: a failed native group retries after the other merge reduces 50 candidates to 49', async () => {
  const h = setup();
  h.seed(50);
  h.call.mockRejectedValueOnce(new Error('model unavailable'));
  expect((await h.execute()).value).toEqual({ merged: 1, removed: 1 });
  expect(h.conn.prepare('SELECT count(*) FROM memories').pluck().get()).toBe(49);
  expect((await h.execute()).value).toEqual({ merged: 1, removed: 1 });
  expect(h.call).toHaveBeenCalledTimes(3);
  expect(h.call.mock.calls[2]?.[0].prompt).toBe(h.call.mock.calls[0]?.[0].prompt);
});

it('L11 §5.7: makes one pass a day, also when the clock was set back a little', async () => {
  const h = setup();
  const last = () => h.d.meta.get('memory.lastSweep');
  const from = h.t.clock.now();
  h.t.db.write((tx) => h.d.meta.set(tx, 'memory.lastSweep', from));
  h.jobs.start();
  const half = 3 * 3_600_000 + 40 * 60_000;
  h.t.clock.advance(half - 5_000);
  h.t.clock.setWall(h.t.clock.now() - 2_000);
  h.t.clock.advance(6_000);
  await Promise.resolve();
  expect(last()).toBe(from);
  h.t.clock.advance(2_000);
  await vi.waitFor(() => expect(last()).toBe(from + half));
});

it('L11 AC 36: an Ollama agent uses only its own local model until explicit cloud fast selection', async () => {
  const h = setup();
  h.seed(50);
  await h.execute();
  expect(h.call.mock.calls.map(([c]) => c.modelId)).toEqual([h.local + ':chat', h.local + ':chat']);
  h.call.mockClear();
  h.t.clock.advance(100);
  h.conn.prepare('UPDATE model_defaults SET fast_model_id=?').run(h.cloud + ':chat');
  h.seed(50);
  await h.execute();
  expect(h.call.mock.calls.map(([c]) => c.modelId)).toEqual([h.cloud + ':chat', h.cloud + ':chat']);
});
it('honors the daily threshold and discards model output after a concurrent edit', async () => {
  const h = setup();
  const rows = h.seed(49);
  await h.execute();
  expect(h.call).not.toHaveBeenCalled();
  h.seed(1);
  h.call.mockImplementation(async () => {
    await h.lib.update({ id: rows[0]!.id, patch: { title: 'owner edit' } }, caller);
    return {
      text: JSON.stringify({ kind: 'fact', title: 'merged', content: 'new' }),
      usage: null,
      latencyMs: 0,
    };
  });
  await h.execute();
  expect((await h.lib.get({ id: rows[0]!.id }, caller)).title).toBe('owner edit');
  h.t.clock.advance(31 * day);
  h.jobs.sweep();
  expect(h.conn.prepare('SELECT count(*) FROM memory_revisions').pluck().get()).toBe(0);
});
it('L11 AC 11: cosine grouping with a real vector index caps each group at eight', async () => {
  const h = setup();
  await h.d.embeddings.start();
  await h.d.embeddings.service.setEmbeddingModel(
    { kind: 'provider', providerId: h.t.ids.next('prv'), model: 'fake' },
    caller,
  );
  await h.d.embeddings.idle();
  const notes = h.seed(50);
  await h.d.embeddings.idle();
  expect((await h.jobs.now(h.run.agentId)).value).toEqual({ merged: 7, removed: 43 });
  expect(
    h.conn.prepare('SELECT count(*) FROM memories WHERE id=?').pluck().get(notes[49]?.id),
  ).toBe(1);
});
