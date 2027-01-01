import { availableParallelism, arch, cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realClock } from '../kernel';
import { createLocalInference } from './local-inference';
import { it, expect, afterEach } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { caller, embeddingFixture, note, memoryFixture } from './testing';
import { createMemory } from './memory';
import { rank, type RankRequest } from './ranking';
import { table, createTables } from './vector-tables';
import { consent, findSpace, localProfile } from './spaces';
import { hash } from './rows';

const clean: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of clean.splice(0).reverse()) await f();
});

async function timed(n: number, operation: () => Promise<unknown> | unknown) {
  const samples: number[] = [];
  for (let i = 0; i <= n; i++) {
    const start = performance.now();
    await operation();
    samples.push(performance.now() - start);
  }
  return distribution(samples);
}

function distribution([first, ...samples]: number[]) {
  const n = samples.length;
  samples.sort((a, b) => a - b);
  return { n, first, p95: samples[Math.ceil(0.95 * n) - 1] };
}

async function populated(local = false) {
  const t = migratedTestDb(),
    run = seedToolRun(t);
  const { d, embeddingDeps } = memoryFixture(t, run, clean);
  const m = createMemory(d);
  clean.push(m.close);
  const id = t.ids.next('ems');
  const { conn } = t.db;
  const { agentId } = run;
  const embedding = new Float32Array(localProfile.dimensions);
  embedding[0] = 1;
  const page = { agentId, scope: 'both' as const, status: 'active' as const, limit: 50 };
  const fill =
    conn.prepare(`INSERT INTO memories(id,agent_id,scope,kind,title,content,source,status,content_hash,created_at,updated_at)
 VALUES(?,?,?, 'fact',?,?,'user','active',?,0,0)`);
  t.db.write(() => {
    if (!local) createTables(conn, id, localProfile.dimensions);
    for (let i = 20; i < 2500; i++) {
      const title = 'entry ' + i;
      const content = 'recipient ' + (i % 100);
      const owner = i < 2000 ? agentId : null;
      fill.run(
        t.ids.next('mem'),
        owner,
        owner ? 'agent' : 'workspace',
        title,
        content,
        hash({ title, content, kind: 'fact' }),
      );
    }
  });
  const remember = await timed(19, () =>
    m.remember(
      { ...note, title: t.ids.ulid() },
      { runId: run.runId, callId: t.ids.ulid(), messageId: t.ids.next('msg') },
    ),
  );
  return { t, run, d, m, conn, id, embedding, page, agentId, remember, embeddingDeps };
}

// The model-free workload distinguishes SQLite/search cost from model latency.
it('L11 §8: warm list, remember, lexical and fused recall with 2500 vectors at 384 dimensions', async ({
  annotate,
}) => {
  const { t, d, m, conn, id, embedding, page, run, agentId, remember } = await populated();
  t.db.write(() => {
    const add = conn.prepare(
      `INSERT INTO ${table('memory', id)}(rowid,agent_key,embedding) VALUES(CAST(? AS INTEGER),?,?)`,
    );
    for (let i = 1; i <= 2500; i++) {
      const v = new Float32Array(localProfile.dimensions);
      v[0] = 1;
      v[1 + (i % 383)] = (i % 199) / 100;
      add.run(i, i > 1980 && i <= 2480 ? 'ws' : agentId, v);
    }
  });
  expect((await m.service.list(page, caller)).items).toHaveLength(50);
  const context = () => m.context({ runId: run.runId, query: 'recipient' });
  expect((await context()).recall).toHaveLength(5);
  const list = await timed(50, () => m.service.list(page, caller));
  const fts = await timed(50, context);
  const vector = { id, embedding, floor: 0.35, isolated: 0.5 };
  const request = {
    agentId,
    includeWorkspace: true,
    corpus: 'memory' as const,
    mode: 'auto' as const,
    query: '',
    limit: 5,
    vector,
  };
  const knn = await timed(50, () => rank(conn, request));
  d.embeddings.retrieve = async (input) => rank(conn, { ...request, query: input.query });
  expect((await context()).recall).toHaveLength(5);
  const fused = await timed(50, context);
  await annotate(JSON.stringify({ unit: 'ms', remember, list, fts, knn, fused }));
});

it.runIf(process.env['KODA_MEMORY_BENCH'] === 'local')(
  'L11 §8: offline E5 persisted backfill and full run-start recall',
  async ({ annotate, signal }) => {
    const directory = process.env['KODA_INFERENCE_CACHE'];
    if (!directory) throw new Error('A verified offline model cache is required');
    const { o200kCount: estimateTokens } = await import('../context');
    const { t, d, m, conn, page, run, remember, embeddingDeps } = await populated(true);
    const cacheDir = resolve(directory);
    const worker = createLocalInference({
      dbFile: t.file,
      cacheDir,
      clock: realClock,
      workerUrl: pathToFileURL(resolve('out/main/embedder-worker.js')),
    });
    const queryMs: number[] = [],
      passageMs: number[] = [],
      rankMs: number[] = [],
      batches: number[] = [];
    const controls: RankRequest[] = [];
    let vector = 0,
      lexical = 0;
    embeddingDeps.cacheDir = cacheDir;
    embeddingDeps.estimateTokens = estimateTokens;
    embeddingDeps.local = {
      ...worker,
      async embed(texts, mode, signal) {
        const started = performance.now();
        const results = await worker.embed(texts, mode, signal);
        (mode === 'query' ? queryMs : passageMs).push(performance.now() - started);
        if (mode === 'passage') batches.push(results.length);
        return results;
      },
      async rank(input, signal) {
        if (!input.vector || !worker.rank) throw new Error('Expected hybrid ranking');
        const started = performance.now();
        const hits = await worker.rank(input, signal);
        rankMs.push(performance.now() - started);
        if (hits.some((hit) => hit.vectorRank !== null)) vector++;
        if (hits.some((hit) => hit.lexicalRank !== null)) lexical++;
        controls.push({ ...input, query: '' });
        return hits;
      },
    };
    d.estimateTokens = estimateTokens;
    d.settings.set(consent, true, 'local-desktop');
    const rss = () => process.memoryUsage.rss();
    const startRss = rss();
    const start = performance.now();
    await d.embeddings.start();
    await d.embeddings.idle();
    const elapsedMs = performance.now() - start;
    const loadedRss = rss();
    const space = findSpace(conn, 'active');
    expect(space).toMatchObject({ kind: 'local', dimensions: 384 });
    const count = Number(
      conn
        .prepare('SELECT count(*) FROM ' + table('memory', space!.id))
        .pluck()
        .get(),
    );
    expect(count).toBe(2500);
    expect(batches).toEqual([...Array<number>(39).fill(64), 4]);
    const list = await timed(50, () => m.service.list(page, caller));
    let n = 0;
    const lengths: number[] = [];
    const recall = await timed(50, async () => {
      const result = await m.context({ runId: run.runId, query: 'recipient ' + n++ });
      lengths.push(result.recall.length);
    });
    expect(new Set(lengths)).toEqual(new Set([5]));
    expect([queryMs.length, rankMs.length, vector]).toEqual([51, 51, 51]);
    const afterRecallRss = rss();
    let index = 0;
    const knnWorker = await timed(50, () => worker.rank!(controls[index++]!, signal));
    expect(embeddingDeps.download).not.toHaveBeenCalled();
    expect(embeddingDeps.provider.embed).not.toHaveBeenCalled();
    await annotate(
      JSON.stringify({
        platform: platform(),
        arch: arch(),
        release: release(),
        cpu: cpus()[0]?.model,
        cores: availableParallelism(),
        ram: totalmem(),
        node: process.version,
        unit: 'ms',
        count,
        dimensions: space!.dimensions,
        elapsedMs,
        textsPerSecond: (count * 1000) / elapsedMs,
        passageMs: distribution(passageMs),
        queryMs: distribution(queryMs),
        rankMs: distribution(rankMs),
        recall,
        list,
        remember,
        lexical,
        knnWorker,
        startRss,
        loadedRss,
        growthBytes: loadedRss - startRss,
        afterRecallRss,
      }),
    );
  },
);

it.runIf(process.env['KODA_MEMORY_BENCH'] === 'provider')(
  'L11 §8: provider quote without inference or writer retention',
  async ({ annotate }) => {
    const { o200kCount } = await import('../context');
    const t = migratedTestDb();
    const h = embeddingFixture(t, seedToolRun(t).agentId, clean, true);
    const body = 'A quiet harbor at dawn. '.repeat(126).trim();
    const bodyTokens = o200kCount(body);
    const passages = 2000;
    for (let i = 0; i < passages; i++) h.chunk(bodyTokens, body, 'Harbor ' + i, String(i));
    let inWriter = 0;
    h.deps.estimateTokens = (text) => {
      if (h.conn.inTransaction) inWriter++;
      return o200kCount('passage: ' + text);
    };
    await h.e.start();
    const quote = await timed(9, async () => {
      await expect(Promise.resolve().then(() => h.set())).rejects.toMatchObject({
        code: 'embedding.confirm_required',
        messageRef: { params: { tokens: 1_527_000 } },
      });
    });
    await annotate(JSON.stringify({ unit: 'ms', passages, bodyTokens, quote, inWriter }));
    expect(h.embed).not.toHaveBeenCalled();
    expect(inWriter).toBe(0);
  },
);
