import { afterEach, expect, it, vi } from 'vitest';
import { KodaError } from '../kernel';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { batchSize } from './chunk-cache';
import { indexBatch, pending } from './indexing';
import { findSpace } from './spaces';
import { embeddingFixture, respond, testChunk } from './testing';
import { table } from './vector-tables';

const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of end.splice(0).reverse()) await fn();
});

async function fixture() {
  const t = migratedTestDb();
  const h = embeddingFixture(t, seedToolRun(t).agentId, end, true);
  await h.e.start();
  await h.set();
  await h.e.idle();
  const space = findSpace(h.conn, 'active')!;
  const batch = () => pending(h.conn, space);
  const write = (rows: ReturnType<typeof batch>) =>
    indexBatch(h.deps, space, rows, new AbortController().signal);
  return { ...h, t, space, batch, write };
}

it('L13 §8 revalidates a full 64-row mixed batch once per corpus and shares prepared vector writes', async () => {
  const h = await fixture();
  for (let i = 0; i < 32; i++) {
    h.chunk(3, 'section ' + (i % 8));
    h.memory('note ' + i);
  }
  const batch = h.batch();
  expect(batch).toHaveLength(64);
  const calls = vi.spyOn(h.conn, 'prepare');
  try {
    expect(await h.write(batch)).toBe(true);
    const statements = calls.mock.calls.map(([sql]) => sql);
    expect(statements.filter((sql) => sql.includes('FROM knowledge_chunks c'))).toHaveLength(1);
    expect(statements.filter((sql) => sql.includes("SELECT 'memory' corpus"))).toHaveLength(1);
    expect(statements.filter((sql) => sql.includes('INSERT INTO vec_'))).toHaveLength(2);
  } finally {
    calls.mockRestore();
  }
  expect(h.e.vectorBytes(h.agentId)).toEqual({ memory: 32 * 512, knowledge: 32 * 512 });
  expect(h.embed).toHaveBeenCalledTimes(1);
  expect(h.embed.mock.calls[0]?.[0].texts).toHaveLength(40);
  expect(h.conn.prepare('SELECT count(*) FROM embedding_cache').pluck().get()).toBe(8);
  expect(h.batch()).toHaveLength(0);
});

it('rolls back the whole batch and cache when the second owner has insufficient quota', async () => {
  const h = await fixture();
  const second = seedToolRun(h.t).agentId;
  for (let n = 0; n < 32; n++) testChunk(h.t, second, 3, 'other ' + n);
  for (let n = 0; n < 32; n++) h.chunk(3, 'primary ' + n);
  const batch = h.batch();
  h.conn.exec('CREATE TEMP TABLE meter(n INTEGER NOT NULL) STRICT');
  const usage = () => Number(h.conn.prepare('SELECT coalesce(sum(n),0) FROM meter').pluck().get());
  vi.mocked(h.deps.quota.applyDelta).mockImplementation((tx, _owner, delta) => {
    tx.conn.prepare('INSERT INTO meter VALUES (?)').run(delta.knowledge ?? 0);
  });
  let charged = 0;
  let firstOwnerWrites = 0;
  vi.mocked(h.deps.quota.assertQuota).mockImplementation((owner) => {
    if (owner !== second) return;
    charged = usage();
    firstOwnerWrites = Number(
      h.conn
        .prepare('SELECT count(*) FROM ' + table('knowledge', h.space.id) + ' WHERE agent_id=?')
        .pluck()
        .get(h.agentId),
    );
    throw new Error('quota exceeded');
  });
  await expect(h.write(batch)).rejects.toThrow('quota exceeded');
  expect(firstOwnerWrites).toBe(32);
  expect(charged).toBe(32 * 512);
  expect(h.deps.quota.assertQuota).toHaveBeenNthCalledWith(1, h.agentId, 32 * 512);
  expect(h.deps.quota.assertQuota).toHaveBeenNthCalledWith(2, second, 32 * 512);
  expect(h.applyDelta).toHaveBeenCalledTimes(1);
  expect(usage()).toBe(0);
  expect(h.e.vectorBytes(h.agentId).knowledge).toBe(0);
  expect(h.e.vectorBytes(second).knowledge).toBe(0);
  expect(h.conn.prepare('SELECT count(*) FROM embedding_cache').pluck().get()).toBe(0);
  expect(h.batch()).toHaveLength(64);
});

it('never publishes stale, hidden or already indexed chunks after a provider response', async () => {
  const h = await fixture();
  const fresh = h.chunk();
  const text = h.chunk();
  const heading = h.chunk();
  const hash = h.chunk();
  const hidden = h.chunk();
  const gone = h.chunk();
  const indexed = h.chunk();
  const batch = h.batch();
  h.embed.mockImplementationOnce(async (request) => {
    h.t.db.write(({ conn }) => {
      conn.prepare("UPDATE knowledge_chunks SET text='edited' WHERE id=?").run(text.seq);
      conn.prepare("UPDATE knowledge_chunks SET heading_path='edited' WHERE id=?").run(heading.seq);
      conn.prepare("UPDATE knowledge_chunks SET chunk_hash='edited' WHERE id=?").run(hash.seq);
      conn.prepare("UPDATE knowledge_docs SET status='skipped' WHERE item_id=?").run(hidden.item);
      conn.prepare('DELETE FROM knowledge_items WHERE id=?').run(gone.item);
      conn
        .prepare(
          'INSERT INTO ' +
            table('knowledge', h.space.id) +
            '(rowid,agent_id,embedding) VALUES(CAST(? AS INTEGER),?,?)',
        )
        .run(indexed.seq, h.agentId, new Float32Array(128).fill(0.5));
    });
    return respond(request);
  });
  expect(await h.write(batch)).toBe(true);
  expect(
    h.conn
      .prepare('SELECT rowid FROM ' + table('knowledge', h.space.id) + ' ORDER BY rowid')
      .pluck()
      .all(),
  ).toEqual([fresh.seq, indexed.seq]);
  expect(h.embed.mock.calls[0]?.[0].texts).toHaveLength(1);
  expect(h.applyDelta).toHaveBeenCalledTimes(1);
});

it('confirms the effective output folder once before charging retained knowledge after boot', async () => {
  const h = await fixture();
  h.chunk(3, 'first');
  h.chunk(3, 'second');
  h.memory('unmetered');
  const measured = vi.mocked(h.deps.quota.ensureMeasured).mockImplementation(async () => {
    expect(h.conn.inTransaction).toBe(false);
  });
  vi.mocked(h.deps.quota.assertQuota).mockImplementation(() => {
    expect(measured).toHaveBeenCalledExactlyOnceWith(h.agentId);
  });
  expect(await h.write(h.batch())).toBe(true);
  expect(h.e.vectorBytes(h.agentId).knowledge).toBe(2 * 512);
});

it('L13 AC 6: background indexing reuses exact vectors after eviction only in the same space', async () => {
  const h = await fixture();
  h.chunk();
  await h.write(h.batch());
  h.conn.exec('DELETE FROM embedding_cache');
  h.chunk();
  await h.write(h.batch());
  expect(h.e.vectorBytes(h.agentId).knowledge).toBe(1024);
  expect(h.embed).toHaveBeenCalledTimes(1);
  await h.set('another');
  await h.e.idle();
  expect(h.embed).toHaveBeenCalledTimes(2);
});

it('L13 AC 20: cancelling a large passage estimate before the next batch never admits a payment', async () => {
  const h = await fixture();
  const measured = vi.fn(() => 3);
  h.deps.estimateTokens = measured;
  const chunks = Array.from({ length: batchSize * 3 }, (_, n) => ({
    hash: String(n),
    text: 'chunk ' + n,
    headingPath: 'section',
    tokens: 1,
  }));
  const controller = new AbortController();
  const prepared = h.e.prepareChunks(
    chunks,
    { revision: 'one', approved: () => false },
    controller.signal,
  );
  controller.abort(new Error('cancelled'));
  await expect(prepared).rejects.toThrow('cancelled');
  expect(measured).toHaveBeenCalledTimes(batchSize);
  expect(h.permit).not.toHaveBeenCalled();
  expect(h.embed).not.toHaveBeenCalled();
});

it('L13 AC 20: a budget exhausted between admission and dispatch keeps the remaining passages resumable', async () => {
  const h = await fixture();
  const approved = { revision: 'one', approved: () => true };
  const chunk = { tokens: 3, hash: 'news', headingPath: 'Daily weather', text: 'No rain.' };
  h.embed.mockRejectedValueOnce(new KodaError('knowledge.budget_paused'));
  const held = await h.e.prepareChunks([chunk], approved);
  expect(held.paused).toMatchObject({ reason: 'budget', purpose: 'embedding' });
  expect(h.conn.prepare('select count(*) from embedding_cache').pluck().get()).toBe(0);
  expect((await h.e.prepareChunks([chunk], approved)).paused).toBeUndefined();
  expect(h.embed).toHaveBeenCalledTimes(2);
  h.embed.mockRejectedValueOnce(new KodaError('guardrail.killed'));
  await expect(
    h.e.prepareChunks([{ ...chunk, hash: 'other', text: 'Cloudy.' }], approved),
  ).rejects.toMatchObject({ code: 'guardrail.killed' });
});

it('limits reuse on paused items to exact, published vectors without backfilling misses', async () => {
  const h = await fixture();
  h.chunk();
  await h.write(h.batch());
  h.conn.exec('DELETE FROM embedding_cache');
  const recipient = seedToolRun(h.t).agentId;
  const exact = testChunk(h.t, recipient);
  const changed = testChunk(h.t, recipient, 3, 'different text');
  const hidden = testChunk(h.t, recipient);
  const deleting = testChunk(h.t, recipient);
  h.t.db.write((tx) => {
    tx.conn.prepare("UPDATE knowledge_items SET status='paused' WHERE agent_id=?").run(recipient);
    tx.conn.prepare("UPDATE knowledge_items SET status='deleting' WHERE id=?").run(deleting.item);
    tx.conn.prepare("UPDATE knowledge_docs SET status='skipped' WHERE item_id=?").run(hidden.item);
    h.e.changed(tx, 'knowledge', [exact.seq, changed.seq, hidden.seq, deleting.seq]);
  });
  await h.e.idle();
  expect(h.batch()).toHaveLength(0);
  expect(h.embed).toHaveBeenCalledTimes(1);
  expect(
    h.conn
      .prepare('SELECT rowid FROM ' + table('knowledge', h.space.id) + ' WHERE agent_id=?')
      .pluck()
      .all(recipient),
  ).toEqual([exact.seq]);
  expect(h.e.vectorBytes(recipient).knowledge).toBe(512);
  expect(h.applyDelta).toHaveBeenCalledWith(expect.anything(), recipient, { knowledge: 512 });
});
