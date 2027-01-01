import { createHash } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import Database from 'better-sqlite3';
import * as z from 'zod';
import { KnowledgeIdSchema } from '@koda/contracts/entities/knowledge';
import type { Db } from '../db';
import { KodaError } from '../kernel';
import { rank, type RankRequest } from '../memory';

/**
 * The knowledge of an agent that goes to a host with an automation (L13 §5.10): one file for each
 * item, with its passages. A host has no embedding model, so there is only text (R5129).
 */

const CopyRow = z.object({
  seq: z.int().positive(),
  doc: z.int().positive(),
  ord: z.int().nonnegative(),
  item: KnowledgeIdSchema,
  title: z.string().max(4096),
  url: z.string().max(8192).nullable(),
  text: z.string().max(65536),
  heading: z.string().max(4096),
  brand: z.string().max(200).nullable(),
  location: z.string().max(8192),
  tainted: z.int().min(0).max(1),
  updated: z.int(),
});
export type Snippet = z.output<typeof CopyRow>;
const Copy = z.strictObject({ v: z.literal(1), passages: z.array(CopyRow).max(100_000) });

/** Of one item. It is read and sent as a whole. */
const MOST_BYTES = 64 * 1_048_576;
/** How many passages go into an index at once. The Core answers in between. */
const BATCH = 500;

export const select = `SELECT c.id seq,c.doc_id doc,c.ord,c.item_id item,c.heading_path heading,c.text,d.title,d.url,i.source_brand brand,
 CASE WHEN i.origin IN ('upload','local-folder','git') THEN i.name ELSE i.location END location,
 (i.force_taint=1 OR d.tainted=1 OR i.origin IN ('url','connector','git')) tainted,i.updated_at updated
 FROM knowledge_chunks c JOIN knowledge_docs d ON d.id=c.doc_id AND d.item_id=c.item_id
 JOIN knowledge_items i ON i.id=c.item_id AND i.agent_id=c.agent_id WHERE i.status!='deleting' AND d.status='indexed' AND c.agent_id=?`;

const ITEMS = `select i.id, i.name, i.location, i.force_taint from knowledge_items i
    join agents a on a.id = i.agent_id
  where i.agent_id = @agentId and i.host_copy = 1 and i.status <> 'deleting'
    and (@external = 0 or a.external_knowledge = 1)
  order by i.id`;
const DOCS = `select id, title, url, markdown_hash, tainted from knowledge_docs
  where item_id = ? and status = 'indexed' order by id`;

export interface HostKnowledge {
  /** Whether a run begins with what fits its words (§5.6). */
  atStart: boolean;
  /** `version` is another one as soon as anything in the copy is. */
  items: { itemId: string; name: string; version: string }[];
}

/** What the person lets onto hosts. */
export function forHosts(
  { conn }: Db,
  agentId: string,
  { external }: { external: boolean },
): HostKnowledge {
  const docs = conn.prepare(DOCS);
  const injects = conn.prepare('select knowledge_auto_inject from agents where id = ?').pluck();
  const items = conn.prepare(ITEMS).all({ agentId, external: external ? 1 : 0 });
  return {
    atStart: injects.get(agentId) === 1,
    items: (items as { id: string; name: string }[]).flatMap((item) => {
      const published = docs.all(item.id);
      if (!published.length) return [];
      const version = createHash('sha256')
        .update(JSON.stringify([item, published]))
        .digest('hex');
      return [{ itemId: item.id, name: item.name, version }];
    }),
  };
}

const OFFERS = `select i.id as itemId, i.name, i.host_copy as onHosts,
    coalesce(sum(length(cast(c.text as blob)) + length(cast(c.heading_path as blob))), 0) as bytes
   from knowledge_items i join agents a on a.id = i.agent_id
   left join knowledge_docs d on d.item_id = i.id and d.status = 'indexed'
   left join knowledge_chunks c on c.doc_id = d.id
  where i.agent_id = @agentId and i.status <> 'deleting'
    and (@external = 0 or a.external_knowledge = 1)
  group by i.id order by i.name, i.id limit 1000`;

/** One item in the question whether it may go. `bytes`: the text of its passages. */
export interface KnowledgeOffer {
  itemId: string;
  name: string;
  bytes: number;
  onHosts: boolean;
}
export function offers(
  { conn }: Db,
  agentId: string,
  { external }: { external: boolean },
): KnowledgeOffer[] {
  const rows = conn.prepare(OFFERS).all({ agentId, external: external ? 1 : 0 });
  return (rows as (Omit<KnowledgeOffer, 'onHosts'> & { onHosts: 0 | 1 })[]).map((row) => ({
    ...row,
    onHosts: row.onHosts === 1,
  }));
}

export function copyOf({ conn }: Db, agentId: string, itemId: string): Uint8Array {
  const passages: unknown[] = [];
  let bytes = 0;
  const rows = conn.prepare<[string, string], Snippet>(`${select} and i.id = ? order by c.id`);
  for (const row of rows.iterate(agentId, itemId)) {
    // The time of the last look says nothing about what was found, and the copy would not stay.
    passages.push({ ...row, updated: 0 });
    bytes += Buffer.byteLength(row.text);
    if (bytes > MOST_BYTES) throw new KodaError('host.bundle_too_large');
  }
  return Buffer.from(JSON.stringify({ v: 1, passages }), 'utf8');
}

export interface KnowledgeCopy {
  search(query: RankRequest): (Snippet & { score: number })[];
  close(): void;
}

/** Makes the index of an agent from the files of its items. */
export async function openCopy(
  agentId: string,
  files: readonly (() => Promise<Uint8Array>)[],
): Promise<KnowledgeCopy> {
  const conn = new Database(':memory:');
  const entries = new Map<number, Snippet>();
  try {
    conn.exec(`create table knowledge_items(id text primary key, agent_id text, status text,
        updated_at integer);
      create table knowledge_docs(id integer primary key, status text);
      create table knowledge_chunks(id integer primary key, item_id text, agent_id text,
        doc_id integer);
      create virtual table knowledge_chunks_fts using fts5(heading_path, text)`);
    const item = conn.prepare("insert or ignore into knowledge_items values (?, ?, 'indexed', ?)");
    const doc = conn.prepare("insert or ignore into knowledge_docs values (?, 'indexed')");
    const chunk = conn.prepare('insert into knowledge_chunks values (?, ?, ?, ?)');
    const index = conn.prepare(
      'insert into knowledge_chunks_fts(rowid, heading_path, text) values (?, ?, ?)',
    );
    const add = conn.transaction((rows: readonly Snippet[]) => {
      for (const row of rows) {
        entries.set(row.seq, row);
        item.run(row.item, agentId, row.updated);
        doc.run(row.doc);
        chunk.run(row.seq, row.item, agentId, row.doc);
        index.run(row.seq, row.heading, row.text);
      }
    });
    for (const file of files) {
      const { passages } = Copy.parse(JSON.parse(Buffer.from(await file()).toString('utf8')));
      for (let at = 0; at < passages.length; at += BATCH) {
        add(passages.slice(at, at + BATCH));
        await yieldTurn();
      }
    }
  } catch (error) {
    conn.close();
    throw error;
  }
  return {
    search: (query) =>
      query.agentId === agentId
        ? rank(conn, query).flatMap(({ seq, score }) => {
            const row = entries.get(seq);
            return row ? [{ ...row, score }] : [];
          })
        : [],
    close: () => conn.close(),
  };
}
