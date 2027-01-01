import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { WriteTx } from '../db';
import { KodaError, slice } from '../kernel';
import type { KnowledgeDeps } from './ports';
import { digest } from './fetch';
import type { Item } from './records';
import type { Document, Plan } from './plan';
import type { Task } from './media';

/** The most rows of one step. A write takes steps until its slice of time is over (R5499). */
const removalStep = 32;
const insertionBatch = 32;
const hidden = "(substr(external_id,1,1)=char(1) OR skip_reason IS 'staging')";
const reuseBatch = 8;
function charge(d: KnowledgeDeps, tx: WriteTx, agentId: string, knowledge: number) {
  if (knowledge > 0) d.quota.assertQuota(agentId, knowledge);
  if (knowledge) d.quota.applyDelta(tx, agentId, { knowledge });
}
/** Removes for one slice of time and tells whether rows are left. */
export function removeBatch(d: KnowledgeDeps, tx: WriteTx, i: Item, all: boolean) {
  const over = slice(d.clock);
  do {
    if (!removeStep(d, tx, i, all)) return false;
  } while (!over());
  return true;
}
function removeStep(d: KnowledgeDeps, tx: WriteTx, i: Item, all: boolean) {
  const docs = 'SELECT id FROM knowledge_docs WHERE item_id=?' + (all ? '' : ' AND ' + hidden);
  const rows = tx.conn
    .prepare(
      'SELECT id,length(CAST(text AS blob)) bytes FROM knowledge_chunks WHERE doc_id IN (' +
        docs +
        ') LIMIT ?',
    )
    .all(i.id, removalStep) as { id: number; bytes: number }[];
  if (rows.length) {
    const ids = rows.map((r) => r.id);
    d.embeddings.remove(tx, 'knowledge', ids);
    tx.conn
      .prepare('DELETE FROM knowledge_chunks WHERE id IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(ids));
    charge(d, tx, i.agent_id, -rows.reduce((sum, r) => sum + r.bytes, 0));
  }
  if (rows.length === removalStep) return true;
  tx.conn.prepare('DELETE FROM knowledge_docs WHERE id IN (' + docs + ')').run(i.id);
  return false;
}
export async function clean(d: KnowledgeDeps, i: Item, all = false) {
  while (d.db.write((tx) => removeBatch(d, tx, i, all))) await yieldTurn();
}
function stage(tx: WriteTx, i: Item, doc: Document) {
  const fresh = !doc.prior && !doc.failure;
  const id = Number(
    tx.conn
      .prepare(
        `INSERT INTO knowledge_docs(item_id,external_id,title,url,mime,size_bytes,mtime,content_hash,markdown_hash,status,skip_reason,tainted)
 VALUES(?,?,?,?,?,?,?,?,?,'skipped',?,?)`,
      )
      .run(
        i.id,
        fresh ? doc.externalId : '\x01' + doc.externalId,
        doc.title,
        doc.url,
        doc.mime,
        doc.size,
        doc.mtime,
        doc.hash,
        digest(doc.chunks.map((c) => c.hash).join('')),
        fresh ? 'staging' : doc.failure,
        Number(doc.tainted),
      ).lastInsertRowid,
  );
  const kept = new Map<string, number[]>();
  if (doc.prior) {
    const rows = tx.conn
      .prepare('SELECT id,chunk_hash FROM knowledge_chunks WHERE doc_id=? ORDER BY ord DESC')
      .all(doc.prior) as { id: number; chunk_hash: string }[];
    for (const r of rows) {
      const ids = kept.get(r.chunk_hash) ?? [];
      ids.push(r.id);
      kept.set(r.chunk_hash, ids);
    }
  }
  const moves: [number, number][] = [];
  const inserts: number[] = [];
  doc.chunks.forEach((chunk, ord) => {
    const seq = kept.get(chunk.hash)?.pop();
    if (seq) moves.push([seq, ord]);
    else inserts.push(ord);
  });
  return { doc, id, moves, inserts };
}
type Stage = ReturnType<typeof stage>;
function append(d: KnowledgeDeps, tx: WriteTx, i: Item, s: Stage, offset: number) {
  const stmt = tx.conn.prepare(
    'INSERT INTO knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash) VALUES(?,?,?,?,?,?,?,?)',
  );
  const ids: number[] = [];
  let size = 0;
  const over = slice(d.clock);
  for (const ord of s.inserts.slice(offset, offset + insertionBatch)) {
    const c = s.doc.chunks[ord]!;
    size += Buffer.byteLength(c.text);
    ids.push(
      Number(
        stmt.run(s.id, i.id, i.agent_id, ord, c.headingPath, c.text, c.tokens, c.hash)
          .lastInsertRowid,
      ),
    );
    if (over()) break;
  }
  charge(d, tx, i.agent_id, size);
  return ids;
}
// Hidden documents survive a crash without displacing the last complete index.
// Reuse the previous row ids so unchanged chunks retain both their vectors and citations.
function publish(tx: WriteTx, plan: Plan, staged: Stage[], itemId: string) {
  const retire = tx.conn.prepare(
    "UPDATE knowledge_docs SET status='skipped',external_id=char(1)||'old:'||id WHERE id=?",
  );
  for (const id of plan.expired) retire.run(id);
  const mark = tx.conn.prepare('UPDATE knowledge_docs SET tainted=? WHERE id=?');
  for (const [id, value] of plan.marks) mark.run(Number(value), id);
  const move = tx.conn.prepare('UPDATE knowledge_chunks SET doc_id=?,ord=? WHERE id=?');
  const show = tx.conn.prepare('UPDATE knowledge_docs SET external_id=?,status=? WHERE id=?');
  for (const { id, doc, moves } of staged) {
    if (!doc.prior && !doc.failure) continue;
    if (doc.prior) retire.run(doc.prior);
    for (const [seq, ord] of moves) move.run(id, ord, seq);
    show.run(doc.externalId, doc.failure ? 'skipped' : 'indexed', id);
  }
  if (plan.added)
    tx.conn
      .prepare(
        "UPDATE knowledge_docs SET skip_reason=NULL,status='indexed' WHERE item_id=? AND skip_reason='staging'",
      )
      .run(itemId);
}
export async function write(task: Task, plan: Plan, done: (tx: WriteTx) => void) {
  const { d, i, signal } = task,
    staged: Stage[] = [],
    ids: number[] = [];
  let over = slice(d.clock);
  const rest = async () => {
    if (!over()) return;
    await yieldTurn();
    over = slice(d.clock);
  };
  for (const doc of plan.changed) {
    signal.throwIfAborted();
    const s = d.db.write((tx) => stage(tx, i, doc));
    staged.push(s);
    await rest();
    for (let offset = 0; offset < s.inserts.length;) {
      signal.throwIfAborted();
      const added = d.db.write((tx) => append(d, tx, i, s, offset));
      if (ids.length < reuseBatch) ids.push(...added.slice(0, reuseBatch - ids.length));
      offset += added.length;
      await rest();
    }
  }
  signal.throwIfAborted();
  d.db.write((tx) => {
    publish(tx, plan, staged, i.id);
    done(tx);
    // The embedding queue scans remaining missing rows after commit and on boot.
    if (ids.length) d.embeddings.changed(tx, 'knowledge', ids);
  });
  await clean(d, i);
}
export function copyRows(d: KnowledgeDeps, tx: WriteTx, from: Item, to: Item) {
  const rows = tx.conn
    .prepare('SELECT id FROM knowledge_docs WHERE item_id=? AND NOT (' + hidden + ')')
    .pluck()
    .all(from.id) as number[];
  const insert = tx.conn
    .prepare(`INSERT INTO knowledge_docs(item_id,external_id,title,url,mime,size_bytes,mtime,content_hash,markdown_hash,status,skip_reason,tainted)
 SELECT ?,external_id,title,url,mime,size_bytes,mtime,content_hash,markdown_hash,status,skip_reason,tainted FROM knowledge_docs WHERE id=?`);
  const chunks = tx.conn
    .prepare(`INSERT INTO knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash)
 SELECT ?,?,?,ord,heading_path,text,tokens,chunk_hash FROM knowledge_chunks WHERE doc_id=? RETURNING length(CAST(text AS blob)) bytes`);
  let bytes = 0;
  for (const row of rows) {
    const id = Number(insert.run(to.id, row).lastInsertRowid);
    const result = chunks.all(id, to.id, to.agent_id, row) as { bytes: number }[];
    for (const r of result) {
      bytes += r.bytes;
    }
  }
  if (Number(tx.conn.prepare('SELECT count(*) FROM knowledge_chunks').pluck().get()) > 500000)
    throw new KodaError('knowledge.limit_reached');
  // Duplication binds the new agent before its output directory has a measured baseline.
  // Recount outside this transaction and reuse the cached embeddings after the owner commits.
  d.quota.applyDelta(tx, to.agent_id, { knowledge: bytes });
  if (bytes) {
    d.jobs.enqueue(
      {
        kind: 'knowledge.vectors',
        payload: { itemId: to.id },
        dedupKey: 'knowledge.vectors:' + to.id,
        maxAttempts: 5,
      },
      tx,
    );
    tx.afterCommit(() => d.runner.poke());
  }
}
export async function copyVectors(d: KnowledgeDeps, i: Item) {
  await d.quota.ensureMeasured(i.agent_id);
  const get = d.db.conn
    .prepare(
      "SELECT c.id FROM knowledge_chunks c JOIN knowledge_docs doc ON c.doc_id=doc.id JOIN knowledge_items k ON k.id=c.item_id WHERE c.item_id=? AND k.status!='deleting' AND doc.status='indexed' AND c.id>? ORDER BY c.id LIMIT ?",
    )
    .pluck();
  let cursor = 0;
  for (;;) {
    const rows = get.all(i.id, cursor, reuseBatch) as number[];
    if (!rows.length) return;
    d.db.write((tx) => d.embeddings.changed(tx, 'knowledge', rows));
    if (rows.length < reuseBatch) return;
    cursor = rows[rows.length - 1]!;
    await yieldTurn();
  }
}
