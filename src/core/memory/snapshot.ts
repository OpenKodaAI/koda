import Database from 'better-sqlite3';
import * as z from 'zod';
import { MemoryIdSchema, MemoryTextSchema } from '@koda/contracts/entities/memory';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { Db } from '../db';
import { toIso } from '../kernel';
import { agent, textOf, type Row } from './rows';
import { rank, type RankRequest } from './ranking';

/**
 * The notes of an agent that go to a host with an automation (L11 §5.10). A host has no embedding
 * model, because its download needs an answer of the person, so there is only text (R5129).
 */

export const SNAPSHOT_ENTRIES = 2_000;
const SNAPSHOT_BYTES = 1_048_576;
const Entry = MemoryTextSchema.extend({
  id: MemoryIdSchema,
  updatedAt: z.int(),
  pinned: z.boolean(),
});
const Snapshot = z.strictObject({
  agentId: idSchema('agt'),
  entries: z.array(Entry).max(SNAPSHOT_ENTRIES),
});
export type Snapshot = z.output<typeof Snapshot>;

/** The newest ones that fit, in that order. A run with words from outside sees only what is clean (L10 §2). */
export function snapshot(
  { db: { conn } }: { db: Db },
  agentId: string,
  { external }: { external: boolean },
): Snapshot {
  const owner = agent(conn, agentId);
  const sees = !external || owner.external_memory === 'pinned-and-recall';
  if (!owner.memory_enabled || !sees) return Snapshot.parse({ agentId, entries: [] });
  const rows = conn
    .prepare<[string, number, number], Row>(
      `select * from memories where agent_id = ? and scope = 'agent' and status = 'active'
          and (tainted = 0 or (? = 0 and reviewed_at is not null))
        order by updated_at desc, seq desc limit ?`,
    )
    .all(agentId, external ? 1 : 0, SNAPSHOT_ENTRIES);
  let bytes = 0;
  const fits = ({ title, content }: Row) =>
    (bytes += Buffer.byteLength(title) + Buffer.byteLength(content)) <= SNAPSHOT_BYTES;
  return Snapshot.parse({
    agentId,
    entries: rows.filter(fits).map((row) => ({
      ...textOf(row),
      ...{ id: row.id, updatedAt: row.updated_at, pinned: row.pinned === 1 },
    })),
  });
}

/** Makes the index from typed records. A database image from the link is never opened. */
export function fromSnapshot(
  raw: Snapshot,
  input: Pick<RankRequest, 'agentId' | 'mode' | 'kind' | 'query' | 'limit'>,
) {
  const copy = Snapshot.parse(raw);
  if (copy.agentId !== input.agentId) return [];
  const conn = new Database(':memory:');
  try {
    conn.exec(`create table memories(seq integer primary key, agent_id text, updated_at integer,
        kind text, pinned integer, status text);
      create virtual table memories_fts using fts5(title, content)`);
    const insert = conn.prepare("insert into memories values (?, ?, ?, ?, ?, 'active')");
    const index = conn.prepare('insert into memories_fts(rowid, title, content) values (?, ?, ?)');
    const size = copy.entries.length;
    conn.transaction(() =>
      copy.entries.forEach((entry, i) => {
        const seq = size - i;
        insert.run(seq, copy.agentId, entry.updatedAt, entry.kind, Number(entry.pinned));
        index.run(seq, entry.title, entry.content);
      }),
    )();
    return rank(conn, { ...input, corpus: 'memory' }).flatMap(({ seq }) => {
      const entry = copy.entries[size - seq];
      if (!entry) return [];
      const { id, updatedAt } = entry;
      return [
        { ...textOf(entry), memory_id: id, scope: 'agent' as const, updatedAt: toIso(updatedAt) },
      ];
    });
  } finally {
    conn.close();
  }
}
