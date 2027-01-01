import type { WriteTx } from '../db';
import { publishEvent } from '../db';
import type { EmbeddingDeps } from './runtime-ports';
import type { Corpus } from './embedding-ports';
import { partition, table, type Connection } from './vector-tables';
import {
  batchSize,
  chunkReader,
  chunkKey,
  passage,
  embedBatch,
  chunkWriter,
  type ChunkInput,
} from './chunk-cache';
import { findSpace, notify, pause, retire, type Space } from './spaces';

interface Row extends ChunkInput {
  seq: number;
  owner: string;
  corpus: Corpus;
  updated: number;
}
const memories = `SELECT 'memory' corpus, seq,coalesce(agent_id,'ws') owner,title headingPath,content text,
 content_hash hash,updated_at updated,0 tokens FROM memories WHERE status='active'`;
const published = `SELECT 'knowledge' corpus,c.id seq,c.agent_id owner,c.heading_path headingPath,c.text,
 c.chunk_hash hash,i.updated_at updated,c.tokens FROM knowledge_chunks c JOIN knowledge_items i ON c.item_id=i.id
 JOIN knowledge_docs d ON d.id=c.doc_id WHERE i.status!='deleting' AND d.status='indexed'`;
const knowledge = published + " AND i.status!='paused'";
export function pending(conn: Connection, s: Space) {
  // Missing keys are the durable checkpoint. A concurrent edit makes the row eligible again.
  return conn
    .prepare(
      `${memories} AND NOT EXISTS (SELECT 1 FROM ${table('memory', s.id)} v WHERE v.rowid=memories.seq)
 UNION ALL ${knowledge} AND NOT EXISTS (SELECT 1 FROM ${table('knowledge', s.id)} v WHERE v.rowid=c.id)
 ORDER BY updated DESC,seq DESC LIMIT ${batchSize}`,
    )
    .all() as Row[];
}
export function progress(conn: Connection, id: string) {
  const done = Number(
    conn
      .prepare(
        `SELECT (SELECT count(*) FROM ${table('memory', id)})+(SELECT count(*) FROM ${table('knowledge', id)})`,
      )
      .pluck()
      .get(),
  );
  const total = Number(
    conn
      .prepare(
        "SELECT (SELECT count(*) FROM memories WHERE status='active')+(SELECT count(*) FROM knowledge_chunks)",
      )
      .pluck()
      .get(),
  );
  return Math.min(1, done / Math.max(total, 1));
}
function rows(conn: Connection, corpus: Corpus, seqs: readonly number[], target: Space | 'reuse') {
  const id = corpus === 'memory' ? 'memories.seq' : 'c.id';
  // A paused copy may receive published vectors only through the no-inference path.
  const source = corpus === 'memory' ? memories : target === 'reuse' ? published : knowledge;
  const absent =
    target === 'reuse'
      ? ''
      : ` AND NOT EXISTS (SELECT 1 FROM ${table(corpus, target.id)} v WHERE v.rowid=${id})`;
  return conn
    .prepare(`${source} AND ${id} IN (SELECT value FROM json_each(?))${absent}`)
    .all(JSON.stringify(seqs)) as Row[];
}
function key(s: Space, r: Row) {
  return r.corpus === 'knowledge' ? chunkKey(s, r) : 'mem-' + r.seq;
}
function vectorWriter(d: EmbeddingDeps, tx: WriteTx, s: Space, corpus: Corpus) {
  const name = table(corpus, s.id);
  const put = tx.conn.prepare(
    `INSERT INTO ${name}(rowid,${partition(corpus)},embedding) VALUES(CAST(? AS INTEGER),?,?)`,
  );
  const cache = corpus === 'knowledge' ? chunkWriter(tx, s) : undefined;
  return (r: Row, hash: string, vector: Float32Array) => {
    put.run(r.seq, r.owner, vector);
    cache?.(hash, vector, d.clock.now());
  };
}
interface ReadyVector {
  row: Row;
  vector: Float32Array;
  hash: string;
  put: ReturnType<typeof vectorWriter>;
}
function store(d: EmbeddingDeps, tx: WriteTx, entries: ReadyVector[]) {
  for (let first = 0; first < entries.length;) {
    const { owner, corpus } = entries[first]!.row;
    let end = first + 1;
    // Preserve interleaved memory charges and changes of ownership. The ledger
    // sees a single contiguous group of knowledge vectors as one usage change.
    if (corpus === 'knowledge') {
      while (entries[end]?.row.owner === owner && entries[end]?.row.corpus === corpus) end++;
    }
    const group = entries.slice(first, end);
    const bytes = group.reduce((total, entry) => total + entry.vector.byteLength, 0);
    if (owner !== 'ws' && corpus === 'knowledge') d.quota.assertQuota(owner, bytes);
    for (const { row, hash, vector, put } of group) put(row, hash, vector);
    if (owner !== 'ws') d.quota.applyDelta(tx, owner, { [corpus]: bytes });
    first = end;
  }
}
export function reuse(d: EmbeddingDeps, tx: WriteTx, s: Space, seqs: readonly number[]) {
  const read = chunkReader(tx.conn, s);
  const put = vectorWriter(d, tx, s, 'knowledge');
  const entries: ReadyVector[] = [];
  for (const row of rows(tx.conn, 'knowledge', seqs, 'reuse')) {
    const hash = key(s, row);
    const vector = read(row, hash);
    if (vector) entries.push({ row, hash, vector, put });
  }
  store(d, tx, entries);
}
function unique(d: EmbeddingDeps, s: Space, batch: Row[]) {
  const read = chunkReader(d.db.conn, s);
  const vectors = new Map<string, Float32Array>();
  const needed = new Map<string, Row>();
  for (const row of batch) {
    const k = key(s, row);
    if (needed.has(k) || vectors.has(k)) continue;
    const hit = row.corpus === 'knowledge' && read(row, k);
    if (hit) vectors.set(k, hit);
    else needed.set(k, row);
  }
  return { vectors, missing: [...needed.values()] };
}
function currentRows(d: EmbeddingDeps, tx: WriteTx, s: Space, batch: Row[], corpus: Corpus) {
  const seqs = batch.filter((r) => r.corpus === corpus).map((r) => r.seq);
  if (!seqs.length) return;
  const current = new Map(rows(tx.conn, corpus, seqs, s).map((r) => [r.seq, r]));
  return { current, put: vectorWriter(d, tx, s, corpus) };
}
function sameContent(now: Row | undefined, r: Row) {
  return (
    now &&
    now.hash === r.hash &&
    now.text === r.text &&
    now.headingPath === r.headingPath &&
    now.owner === r.owner
  );
}
function saveCurrent(d: EmbeddingDeps, s: Space, batch: Row[], vectors: Map<string, Float32Array>) {
  const keys = batch.map((r) => key(s, r));
  d.db.write((tx) => {
    // After inference, validate one snapshot of both corpora. Keep each charge,
    // vector and cache entry in the same transaction and in the original order.
    const targets = {
      memory: currentRows(d, tx, s, batch, 'memory'),
      knowledge: currentRows(d, tx, s, batch, 'knowledge'),
    };
    const entries: ReadyVector[] = [];
    for (const [i, r] of batch.entries()) {
      const target = targets[r.corpus];
      if (!target || !sameContent(target.current.get(r.seq), r)) continue;
      const hash = keys[i]!;
      entries.push({ row: r, hash, vector: vectors.get(hash)!, put: target.put });
    }
    store(d, tx, entries);
    notify(d, tx);
  });
}
export function activate(d: EmbeddingDeps, s: Space) {
  d.db.write((tx) => {
    retire(d, tx);
    tx.conn
      .prepare("UPDATE embedding_spaces SET state='active',activated_at=? WHERE id=?")
      .run(d.clock.now(), s.id);
    publishEvent(d, tx, 'embedding.space_activated', 'system', { spaceId: s.id });
    notify(d, tx);
  });
}
async function confirmOwners(d: EmbeddingDeps, batch: Row[]) {
  const owners = new Set(batch.filter((row) => row.corpus === 'knowledge').map((row) => row.owner));
  for (const owner of owners) await d.quota.ensureMeasured(owner);
}
export async function indexBatch(d: EmbeddingDeps, s: Space, batch: Row[], signal: AbortSignal) {
  const current = () =>
    !signal.aborted && s.state !== 'retired' && findSpace(d.db.conn, s.state)?.id === s.id;
  await confirmOwners(d, batch);
  if (!current()) return false;
  const { vectors, missing } = unique(d, s, batch);
  if (missing.length) {
    const texts = missing.map(passage);
    const count = s.providerId ? d.provider.countPassage(s.providerId, s.model) : undefined;
    const tokens = count ? texts.reduce((sum, text) => sum + count(text), 0) : 0;
    const responses = await embedBatch(d, s, texts, tokens, signal, current);
    if (!current()) return false;
    if (!responses) {
      if (s.state === 'building')
        d.db.write((tx) => {
          pause(d, tx, s.id, 'budget');
          notify(d, tx);
        });
      return false;
    }
    missing.forEach((r, i) => vectors.set(key(s, r), responses[i]!));
  }
  saveCurrent(d, s, batch, vectors);
  return true;
}
