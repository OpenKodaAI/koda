import type Database from 'better-sqlite3';
import { vectorCorpora, vectorTable } from '../db';
import { KodaError } from '../kernel';
import type { SchemaObject } from './schema-hash';
import { matchesVectors } from './vector-schema';

function unavailable(): never {
  throw new KodaError('storage.dir_unavailable');
}

interface Chunk {
  chunk_id: number;
  validity: Buffer;
  rowids: Buffer;
}

interface Slot {
  id: bigint;
  chunk: bigint;
  slot: bigint;
}
function checkSlot(chunk: Chunk | undefined, r: Slot) {
  const slot = Number(r.slot);
  if (!chunk || typeof r.slot !== 'bigint' || slot < 0 || slot >= chunk.validity.length * 8)
    unavailable();
  const bit = 1 << (slot % 8);
  if (!((chunk.validity[slot >> 3] ?? 0) & bit) || chunk.rowids.readBigInt64LE(slot * 8) !== r.id)
    unavailable();
}

/** vec0 charges live slots, including retired spaces, never the unused capacity of a chunk.
 * Match every occupied slot to its rowid and offset. An orphan or a duplicate invalidates
 * the measurement. Vector payloads stay in SQLite. */
function partitionRows(
  conn: Database.Database,
  table: string,
  agentId: string,
  dimensions: number,
) {
  const chunks = conn.prepare<[number, string], Chunk>(`
    SELECT c.chunk_id, c.validity, c.rowids FROM ${table}_chunks c
    JOIN ${table}_vector_chunks00 v ON c.chunk_id=v.rowid
    WHERE c.size>0 AND length(v.vectors)=c.size*? AND length(c.validity)*8=c.size
    AND length(c.rowids)=c.size*8 AND c.partition00=?`);
  const byChunk = new Map<number, Chunk>();
  let occupied = 0;
  for (const chunk of chunks.iterate(dimensions * 4, agentId)) {
    byChunk.set(chunk.chunk_id, chunk);
    for (let byte of chunk.validity) {
      while (byte) {
        occupied++;
        byte &= byte - 1;
      }
    }
  }
  const all = conn
    .prepare<[string], number>(`SELECT count(*) FROM ${table}_chunks WHERE partition00=?`)
    .pluck()
    .get(agentId);
  if (byChunk.size !== all) unavailable();
  const rows = conn
    .prepare<[string], Slot>(
      `
    SELECT r.rowid id, r.chunk_id chunk, r.chunk_offset slot FROM ${table}_rowids r
    LEFT JOIN ${table}_chunks c ON c.chunk_id=r.chunk_id
    WHERE c.partition00=? OR c.partition00 IS NULL`,
    )
    .safeIntegers();
  let count = 0;
  for (const r of rows.iterate(agentId)) {
    checkSlot(byChunk.get(Number(r.chunk)), r);
    count++;
  }
  if (count !== occupied) unavailable();
  return count;
}

export function retainedVectorBytes(conn: Database.Database, agentId: string) {
  try {
    const catalog = conn
      .prepare<[], SchemaObject>(
        `
     SELECT type,name,tbl_name,sql FROM sqlite_schema
     WHERE tbl_name GLOB 'vec_memory_*' OR tbl_name GLOB 'vec_chunks_*'`,
      )
      .all();
    if (!matchesVectors(conn, catalog)) unavailable();
    const bytes = { memory: 0, knowledge: 0 };
    const spaces = conn.prepare<[], { id: string; dimensions: number }>(
      'SELECT id,dimensions FROM embedding_spaces',
    );
    for (const { id, dimensions } of spaces.iterate()) {
      for (const corpus of vectorCorpora) {
        const count = partitionRows(conn, vectorTable(corpus, id), agentId, dimensions);
        bytes[corpus] += count * dimensions * 4;
      }
    }
    return bytes;
  } catch {
    unavailable();
  }
}
