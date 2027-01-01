import { availableParallelism, arch, cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Db } from '../db';
import type { KnowledgeDeps } from './ports';
import {
  createLocalInference,
  findSpace,
  normalize,
  table,
  type RankRequest,
  type LocalInference,
} from '../memory';
import { realClock } from '../kernel';
import { o200kCount } from '../context';
import { chunks } from './chunks';

export function measuredInference(dbFile: string, directory: string) {
  const cacheDir = resolve(directory);
  const workerUrl = pathToFileURL(resolve('out/main/embedder-worker.js'));
  const worker = createLocalInference({ cacheDir, dbFile, clock: realClock, workerUrl });
  const measures = {
    passages: 0,
    maxBatch: 0,
    queries: 0,
    lexical: 0,
    vector: 0,
    rankings: 0,
    rankMs: [] as number[],
  };
  const requests: RankRequest[] = [];
  const local: LocalInference = {
    ...worker,
    async embed(texts, mode, signal) {
      const results = await worker.embed(texts, mode, signal);
      if (mode === 'query') measures.queries += results.length;
      else {
        measures.passages += results.length;
        measures.maxBatch = Math.max(measures.maxBatch, results.length);
      }
      return results;
    },
    async rank(input, signal) {
      if (!worker.rank || !input.vector || input.vector.embedding.length !== 384)
        throw new Error('Expected hybrid worker ranking');
      const start = performance.now();
      const hits = await worker.rank(input, signal);
      measures.rankMs.push(performance.now() - start);
      measures.rankings++;
      requests.push(input);
      if (hits.some((h) => h.lexicalRank !== null)) measures.lexical++;
      if (hits.some((h) => h.vectorRank !== null)) measures.vector++;
      return hits;
    },
  };
  return {
    cacheDir,
    local,
    measures,
    estimateTokens: o200kCount,
    profile: (db: Db, signal: AbortSignal) => profile(db, worker, requests.slice(1, 21), signal),
  };
}

// Run controls after the timed searches. The plain index scan is a lower bound:
// it has no document eligibility checks and cannot be used as a search result.
async function profile(
  db: Db,
  worker: LocalInference,
  requests: RankRequest[],
  signal: AbortSignal,
) {
  const fts: number[] = [],
    vector: number[] = [],
    partition: number[] = [];
  for (const request of requests) {
    if (!request.vector || !worker.rank) throw new Error('Missing model in reader control');
    const knn = db.conn.prepare(
      `SELECT rowid FROM ${table('knowledge', request.vector.id)} WHERE embedding MATCH ? AND k=50 AND agent_id=? ORDER BY distance`,
    );
    const start = performance.now();
    const words = await worker.rank({ ...request, vector: undefined }, signal);
    const lexicalDone = performance.now();
    const embeddings = await worker.rank({ ...request, query: '' }, signal);
    const bothDone = performance.now();
    const hits = knn.all(request.vector.embedding, request.agentId);
    const finished = performance.now();
    if (!embeddings[0]?.vectorRank || !words[0]?.lexicalRank || !hits.length)
      throw new Error('Missing control result');
    fts.push(lexicalDone - start);
    vector.push(bothDone - lexicalDone);
    partition.push(finished - bothDone);
  }
  return { fts, vector, partition };
}

// Reuse exact document fragments across independent documents, as on a chunk-cache hit.
// Generate every distinct vector with the pinned model before starting query timing.
export async function passages(local: LocalInference, signal: AbortSignal) {
  const records = Array.from(
    { length: 1000 },
    (_, i) =>
      chunks(
        'postal zone' + (i % 100) + ' section ' + Math.floor(i / 100),
        'Heading ' + Math.floor(i / 100),
        'markdown',
      )[0]!,
  );
  const vectors: Float32Array[] = [];
  for (let i = 0; i < records.length; i += 64) {
    const batch = records.slice(i, i + 64).map((c) => c.headingPath + '\n' + c.text);
    const encoded = await local.embed(batch, 'passage', signal);
    for (const vector of encoded) vectors.push(normalize(vector, 384));
  }
  if (vectors.length !== records.length) throw new Error('Incomplete seed corpus');
  return records.map((record, i) => ({ ...record, vector: vectors[i]! }));
}

export const machine = () => ({
  platform: platform(),
  release: release(),
  arch: arch(),
  cpu: cpus()[0]?.model,
  cores: availableParallelism(),
  ram: totalmem(),
  node: process.version,
});
export function summary(ms: number[]) {
  const sorted = ms.slice().sort((a, b) => a - b);
  return {
    n: ms.length,
    medianMs: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    maxMs: sorted.at(-1),
  };
}

// Count fresh inserts after each timed writer call. The PDF uses a new, empty workspace.
export function observeWrites(t: Db) {
  const { conn } = t;
  const id = findSpace(conn, 'active')!.id;
  const totals = conn.prepare(
    `SELECT (SELECT count(*) FROM knowledge_chunks) chunks,(SELECT count(*) FROM embedding_cache) cache,(SELECT count(*) FROM ${table('knowledge', id)}) vectors`,
  );
  let last = { chunks: 0, cache: 0, vectors: 0 };
  type TimedBatch = { count: number; ms: number; prepareMs: number; commitMs: number };
  const batches: TimedBatch[] = [];
  const appends: TimedBatch[] = [];
  const stats = {
    batches,
    appends,
    maxChunkBatch: 0,
    maxAppendMs: 0,
    maxCacheMs: 0,
    maxVectorMs: 0,
    maxOtherMs: 0,
  };
  function record(ms: number, prepareMs: number, commitMs: number) {
    const now = totals.get() as typeof last;
    stats.maxChunkBatch = Math.max(stats.maxChunkBatch, now.chunks - last.chunks);
    if (now.vectors > last.vectors)
      batches.push({ count: now.vectors - last.vectors, ms, prepareMs, commitMs });
    if (now.chunks > last.chunks) {
      appends.push({ count: now.chunks - last.chunks, ms, prepareMs, commitMs });
      stats.maxAppendMs = Math.max(stats.maxAppendMs, ms);
    } else if (now.cache > last.cache) stats.maxCacheMs = Math.max(stats.maxCacheMs, ms);
    else if (now.vectors > last.vectors) stats.maxVectorMs = Math.max(stats.maxVectorMs, ms);
    else stats.maxOtherMs = Math.max(stats.maxOtherMs, ms);
    last = now;
  }
  return { stats, record };
}

export function seedVectors(
  t: Pick<KnowledgeDeps, 'db' | 'ids'>,
  agent: string,
  rows: number,
  seed?: Awaited<ReturnType<typeof passages>>,
) {
  const { conn } = t.db,
    item = t.ids.next('kno');
  const space = findSpace(conn, 'active')!;
  const vector = new Float32Array(space.dimensions).fill(1);

  conn
    .prepare(
      "INSERT INTO knowledge_items(id,agent_id,name,kind,origin,location,status,added_at,updated_at) VALUES(?,?,'test','file','upload','x','indexed',0,0)",
    )
    .run(item, agent);
  const doc = conn.prepare(
    "INSERT INTO knowledge_docs(item_id,external_id,title,mime,size_bytes,content_hash,markdown_hash,status) VALUES(?,?,?,'text/plain',100,'a','a','indexed')",
  );
  const chunk = conn.prepare(
    'INSERT INTO knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash) VALUES(?,?,?,?,?,?,?,?)',
  );
  const vec = conn.prepare(
    'INSERT INTO ' +
      table('knowledge', space.id) +
      '(rowid,agent_id,embedding) VALUES(CAST(? AS INTEGER),?,?)',
  );
  for (let start = 0; start < rows; start += 100)
    t.db.write(() => {
      const docId = doc.run(item, String(start), 'Topic ' + start).lastInsertRowid;
      for (let n = 0; n < 100; n++) {
        const record = seed?.[(start + n) % seed.length] ?? {
          headingPath: 'Heading ' + start,
          text: 'postal zone' + n + ' section ' + start,
          tokens: 6,
          hash: String(start + n),
          vector,
        };
        const id = chunk.run(
          docId,
          item,
          agent,
          n,
          record.headingPath,
          record.text,
          record.tokens,
          record.hash,
        ).lastInsertRowid;
        vec.run(id, agent, record.vector);
      }
    });
  return space;
}
