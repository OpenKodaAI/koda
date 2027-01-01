import { vectorDefinition, vectorTable, type openDb } from '../../src/core/db';
import type { createContent } from './content';
import { idOf, type SeedSpec } from './spec';

const HOUR = 3_600_000;
export const DIMENSIONS = 384;
const PER_DOC = 100;

/** Documents of a hundred passages, each with a vector of the size that the local model makes. */
export function insertKnowledge(
  db: ReturnType<typeof openDb>,
  content: ReturnType<typeof createContent>,
  random: () => number,
  spec: SeedSpec,
  now: number,
): void {
  const { conn } = db;
  const space = idOf('ems', 1);
  conn.exec(vectorDefinition('knowledge', space, DIMENSIONS, 'current'));
  conn.exec(vectorDefinition('memory', space, DIMENSIONS, 'current'));
  conn
    .prepare(
      `insert into embedding_spaces (id, kind, model, model_revision, dimensions, recall_floor,
         vector_only_floor, state, created_at, activated_at)
       values (?, 'local', 'perf', '1', ?, 0.5, 0.7, 'active', ?, ?)`,
    )
    .run(space, DIMENSIONS, now, now);
  const item = conn.prepare(
    `insert into knowledge_items (id, agent_id, name, kind, origin, location, doc_count, status,
       added_at, updated_at) values (?, ?, ?, 'file', 'upload', 'x', 1, 'indexed', ?, ?)`,
  );
  const doc = conn.prepare(
    `insert into knowledge_docs (item_id, external_id, title, mime, size_bytes, content_hash,
       markdown_hash, status) values (?, ?, ?, 'text/plain', 40000, ?, 'm', 'indexed')`,
  );
  const chunk = conn.prepare(
    `insert into knowledge_chunks (doc_id, item_id, agent_id, ord, heading_path, text, tokens,
       chunk_hash) values (?, ?, ?, ?, ?, ?, 60, ?)`,
  );
  const vector = conn.prepare(
    `insert into ${vectorTable('knowledge', space)} (rowid, agent_id, embedding)
     values (cast(? as integer), ?, ?)`,
  );
  for (let d = 0; d * PER_DOC < spec.chunks; d++)
    db.write(() => {
      const [agentId, itemId] = [idOf('agt', 1 + (d % spec.agents)), idOf('kno', d + 1)];
      const [name, at] = [`Handbook ${String(d)}`, now - d * HOUR];
      item.run(itemId, agentId, name, at, at);
      const docId = doc.run(itemId, String(d), name, `h${String(d)}`).lastInsertRowid;
      for (let n = 0; n < PER_DOC; n++) {
        const [heading, text] = [content.words(3), content.words(45)];
        const hash = `${String(d)}-${String(n)}`;
        const id = chunk.run(docId, itemId, agentId, n, heading, text, hash).lastInsertRowid;
        vector.run(id, agentId, unit(random));
      }
    });
}

/** A vector of length one. */
export function unit(random: () => number): Float32Array {
  const values = Float32Array.from({ length: DIMENSIONS }, () => random() - 0.5);
  const length = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  return values.map((value) => value / length);
}
