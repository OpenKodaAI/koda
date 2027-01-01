import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KnowledgeIdSchema } from '@koda/contracts/entities/knowledge';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { tempDir } from '../kernel/testing';
import { findSpace, table } from '../memory';
import { createKnowledge } from './index';
import { harness, caller } from './test-harness';
import { pdf, reportPdf } from './workload-data';
import {
  measuredInference,
  passages,
  observeWrites,
  machine,
  summary,
  seedVectors,
} from './workload-inference';

const accounting = process.env['KODA_KNOWLEDGE_BENCH'] === 'accounted';
const offline = accounting || process.env['KODA_KNOWLEDGE_BENCH'] === 'local';
const full = offline || process.env['KODA_KNOWLEDGE_BENCH'] === '1';
function report(values: object) {
  if (full) process.stdout.write('Knowledge ' + JSON.stringify({ ...machine(), ...values }) + '\n');
}
it('preserves the 20 MB illustrated report used for L27 B14', () => {
  const bytes = reportPdf();
  expect(bytes).toHaveLength(20_000_000);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    '93999a82c1fca2ab2e7cd09f12d0758044cc71c7fe041faff00cf41c4c910477',
  );
});

const files = full ? 5000 : 10,
  rows = full ? 100000 : 100;
function test(local = offline) {
  const cacheDir = local ? process.env['KODA_INFERENCE_CACHE'] : undefined;
  if (local && !cacheDir) throw new Error('Set KODA_INFERENCE_CACHE to a verified offline cache');
  const t = migratedTestDb(),
    run = seedToolRun(t),
    end: (() => Promise<void>)[] = [];
  const inference = cacheDir ? measuredInference(t.file, cacheDir) : undefined;
  const h = harness(t, run, end, inference, accounting && local ? tempDir() : undefined);
  const writes: number[] = [];
  let observe: ReturnType<typeof observeWrites> | undefined;
  const write = t.db.write.bind(t.db);
  if (full)
    t.db.write = (fn) => {
      const started = performance.now();
      let prepared = started,
        committed = started;
      try {
        if (!accounting || !observe) return write(fn);
        return write((tx) => {
          tx.afterCommit(() => {
            committed = performance.now();
          });
          const value = fn(tx);
          prepared = performance.now();
          return value;
        });
      } finally {
        const elapsed = performance.now() - started;
        writes.push(elapsed);
        observe?.record(elapsed, prepared - started, committed - prepared);
      }
    };
  const k = createKnowledge(h.d);
  end.push(k.close);
  return {
    ...h,
    t,
    k,
    agentId: run.agentId,
    inference,
    writes,
    stats: () => observe?.stats,
    begin() {
      writes.length = 0;
      if (full) observe = observeWrites(t.db);
    },
    async close() {
      for (const done of end.reverse()) await done();
    },
  };
}
it(
  'L13 §8: measure a 100-page text PDF with production workers and ' +
    (offline ? 'local E5' : 'a deterministic provider'),
  { timeout: 120000 },
  async ({ onTestFinished }) => {
    const h = test();
    onTestFinished(h.close);
    await h.model();
    const pages = offline ? reportPdf() : pdf(100);
    const upload = await h.upload('hundred.pdf', 'application/pdf', pages);
    h.begin();
    const start = performance.now();
    const result = await h.k.service.addFiles({ agentId: h.agentId, uploads: [upload] }, caller);
    await h.drain();
    const elapsedMs = performance.now() - start;
    const id = KnowledgeIdSchema.parse(result.value.items[0]?.id);
    expect((await h.k.service.get({ id }, caller)).status).toBe('indexed');
    expect(h.d.embeddings.vectorBytes(h.agentId).knowledge).toBeGreaterThan(0);
    const space = findSpace(h.t.db.conn, 'active')!;
    const chunks = h.t.db.conn
      .prepare('SELECT text FROM knowledge_chunks ORDER BY id')
      .pluck()
      .all() as string[];
    const vectors = h.t.db.conn
      .prepare('SELECT count(*) FROM ' + table('knowledge', space.id))
      .pluck()
      .get();
    const metrics = h.inference?.measures;
    report({
      operation: 'ingest',
      accounting,
      pages: 100,
      elapsedMs,
      pdfBytes: pages.length,
      sha256: createHash('sha256').update(pages).digest('hex'),
      chunks: chunks.length,
      vectors,
      dimensions: space.dimensions,
      passages: metrics?.passages,
      maxEmbeddingBatch: metrics?.maxBatch,
      profile: h.stats(),
      writes: summary(h.writes),
    });
    expect(vectors).toBe(chunks.length);
    if (accounting) {
      const textBytes = chunks.reduce((sum, text) => sum + Buffer.byteLength(text), 0);
      const bytes = pages.length + textBytes + chunks.length * 384 * 4;
      expect(h.app.accounting.summary(h.agentId).usedBytes).toBe(bytes);
      const usage = await h.app.accounting.storage({ id: h.agentId, recount: true }, caller);
      expect(usage.breakdown.knowledge).toBe(bytes);
    }
    if (metrics) {
      expect(space).toMatchObject({ dimensions: 384, kind: 'local' });
      expect(pages.length).toBe(20_000_000);
      expect(h.download).not.toHaveBeenCalled();
      expect(h.embed).not.toHaveBeenCalled();
      expect(metrics.passages).toBe(chunks.length);
      expect(metrics.maxBatch).toBeLessThanOrEqual(64);
      expect(h.stats()?.maxChunkBatch).toBeGreaterThan(0);
      expect(h.stats()?.maxChunkBatch).toBeLessThanOrEqual(32);
      expect(h.stats()?.appends.reduce((sum, row) => sum + row.count, 0)).toBe(chunks.length);
      const text = chunks.join(' ');
      for (let i = 1; i <= 100; i++)
        expect(text.includes('District' + String(i).padStart(3, '0'))).toBe(true);
    }
  },
);
it(
  'L13 §8: measure hybrid search on partitioned SQLite vectors and FTS',
  { timeout: 120000 },
  async ({ onTestFinished, signal }) => {
    const h = test();
    onTestFinished(h.close);
    await h.model();
    const seed = h.inference ? await passages(h.inference.local, signal) : undefined;
    const agent = h.agentId,
      { conn } = h.t.db;
    const space = seedVectors(h.t, agent, rows, seed);
    expect(
      conn
        .prepare('SELECT count(*) FROM ' + table('knowledge', space.id) + ' WHERE agent_id=?')
        .pluck()
        .get(agent),
    ).toBe(rows);
    const samples: number[] = [];
    for (let n = 0; n < (full ? 33 : 2); n++) {
      h.k.finishRun(h.run.runId);
      const start = performance.now();
      const result = await h.k.search({ ...h.query, query: 'zone' + n });
      samples.push(performance.now() - start);
      expect(result.snippets.length).toBeGreaterThan(0);
    }
    const metrics = h.inference?.measures;
    report({
      operation: 'hybrid',
      rows,
      dimensions: space.dimensions,
      distinctPassages: seed?.length,
      firstMs: samples[0],
      warm: summary(samples.slice(1)),
      rankFirstMs: metrics?.rankMs[0],
      rankWarm: metrics && summary(metrics.rankMs.slice(1)),
      lexical: metrics?.lexical,
      vector: metrics?.vector,
    });
    if (metrics && h.inference) {
      expect(space).toMatchObject({ dimensions: 384, kind: 'local' });
      expect(h.download).not.toHaveBeenCalled();
      expect(h.embed).not.toHaveBeenCalled();
      expect(metrics).toMatchObject({
        queries: samples.length,
        rankings: samples.length,
        lexical: samples.length,
        vector: samples.length,
      });
      const controls = await h.inference.profile(h.t.db, signal);
      report({
        operation: 'controls',
        fts: summary(controls.fts),
        vector: summary(controls.vector),
        partitionOnly: summary(controls.partition),
      });
    }
  },
);
it(
  'L13 §8: measure a complete unchanged folder sync without conversion',
  { timeout: 120000 },
  async ({ onTestFinished }) => {
    const h = test(false);
    onTestFinished(h.close);
    const path = join(h.t.dir, 'folder');
    await mkdir(path);
    for (let n = 0; n < files; n++)
      await writeFile(join(path, 'note' + n + '.md'), 'postal zone ' + n);
    h.paths.redeem.mockReturnValue({ kind: 'directory', path });
    const id = KnowledgeIdSchema.parse(
      (await h.k.service.addFolder({ agentId: h.agentId, grant: 'grant' }, caller)).value.id,
    );
    await h.drain();
    const initialWrites = summary(h.writes);
    h.writes.length = 0;
    const start = performance.now();
    await h.k.service.syncNow({ id }, caller);
    await h.drain();
    const syncMs = performance.now() - start;
    expect(
      h.t.db.conn.prepare('SELECT doc_count FROM knowledge_items WHERE id=?').pluck().get(id),
    ).toBe(files);
    report({ operation: 'sync', files, syncMs, initialWrites, writes: summary(h.writes) });
  },
);
