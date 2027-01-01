import { renameSync } from 'node:fs';
import { createLocalInference } from './local-inference';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { enableVectors } from '../db';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { testChunk } from './testing';
import { rank, type RankRequest } from './ranking';
import { openRankReader, rankReader } from './rank-reader';
import { createTables, normalize, table } from './vector-tables';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function direction(cosine: number) {
  const v = new Float32Array(128);
  v[0] = cosine;
  v[1] = Math.sqrt(1 - cosine ** 2);
  return v;
}
function fixture() {
  const t = migratedTestDb();
  cleanups.push(t.close);
  const { conn } = t.db;
  const id = t.ids.next('ems');
  const { agentId } = seedToolRun(t);
  const other = seedToolRun(t).agentId;
  t.db.write(() => createTables(conn, id, 128));
  const input: RankRequest = {
    corpus: 'memory',
    mode: 'auto',
    agentId,
    query: 'trabalho',
    includeWorkspace: true,
    limit: 5,
    vector: { id, embedding: direction(1), floor: 0.35, isolated: 0.5 },
  };
  function add(text: string, score: number, agent: string | null = agentId, pinned = 0) {
    return t.db.write(() => {
      const key = t.ids.next('mem');
      const seq = Number(
        conn
          .prepare(
            `insert into memories (id,scope,agent_id,kind,title,content,source,pinned,status,content_hash,created_at,updated_at)
 values(?,?,?,'fact','title',?,'user',?,'active',?,0,(select count(*) from memories))`,
          )
          .run(key, agent ? 'agent' : 'workspace', agent, text, pinned, key.padEnd(64, '0'))
          .lastInsertRowid,
      );
      conn
        .prepare(
          `insert into ${table('memory', id)}(rowid,agent_key,embedding) values(cast(? as integer),?,?)`,
        )
        .run(seq, agent ?? 'ws', direction(score));
      return seq;
    });
  }
  return { t, conn, input, other, add };
}

it('L11 AC 8: fuses independent ranks and admits cross-language matches at the higher floor', () => {
  const { conn, input, add, other } = fixture();
  for (let i = 0; i < 51; i++) add('trabalho', 1, other);
  const both = add('trabalho', 0.38);
  const high = add('work', 0.55, null);
  const low = add('work', 0.45);
  const lexical = add('trabalho', 0.3);
  const pin = add('trabalho', 1, undefined, 1);
  const hits = rank(conn, input);
  expect(hits.map((h) => [h.seq, h.score])).toEqual([
    [both, 1 / 62 + 1 / 63],
    [high, 1 / 61],
  ]);
  const search = rank(conn, { ...input, mode: 'search' });
  expect(search.map((hit) => hit.seq)).toEqual([pin, both, lexical, high, low]);
  expect(rank(conn, { ...input, vector: undefined, query: 'the para NÃO we do' })).toEqual([]);
  expect(
    rank(conn, { ...input, vector: undefined, query: '"trabalho" OR -xyz' }).map((h) => h.seq),
  ).toEqual([lexical, both]);
});

it('L11 AC 20: preserves scoped FTS and vector joins on seq after VACUUM INTO and restore', () => {
  const { conn, input, add, t, other } = fixture();
  const gap = add('old', 0.1);
  conn.prepare('DELETE FROM memories WHERE seq=?').run(gap);
  add('trabalho', 1, other);
  const keep = add('trabalho', 0.9);
  const before = rank(conn, input);
  expect(before).toMatchObject([{ seq: keep, vectorRank: 1, lexicalRank: 1 }]);
  const file = join(t.dir, 'restored.db');
  conn.prepare('VACUUM INTO ?').run(file);
  const restored = new Database(file);
  cleanups.push(() => restored.close());
  expect(enableVectors(restored)).toBe(true);
  expect(rank(restored, input)).toEqual(before);
});

it('L02 §5.2 applies the writer mapping limit on a read-only ranking connection', async () => {
  const { conn, input, add, t } = fixture();
  const reader = await openRankReader(t.file);
  cleanups.push(() => reader.close());
  expect(reader.readonly).toBe(true);
  const get = (name: string) => reader.pragma(name, { simple: true });
  for (const name of ['trusted_schema', 'foreign_keys', 'busy_timeout', 'temp_store', 'mmap_size'])
    expect(get(name)).toEqual(conn.pragma(name, { simple: true }));
  expect(get('cache_size')).toBe(-16384);
  expect(get('query_only')).toBe(1);
  reader.pragma('mmap_size=0');
  const seq = add('trabalho', 0.8);
  expect(rank(reader, input)[0]?.seq).toBe(seq);
  conn.prepare('DELETE FROM memories WHERE seq=?').run(seq);
  expect(rank(reader, input)).toEqual([]);
});

it('rejects invalid dimensions, zero norms and non-finite inputs before storage', () => {
  for (const vector of [[], new Float32Array(128), direction(NaN), direction(Infinity)])
    expect(() => normalize(vector, 128)).toThrow();
});

function knowledge() {
  const { t, conn, input, other } = fixture();
  const vector = input.vector!;
  const insert = conn.prepare(
    `INSERT INTO ${table('knowledge', vector.id)}(rowid,agent_id,embedding) VALUES(CAST(? AS INTEGER),?,?)`,
  );
  const items: string[] = [];
  const own: number[] = [];
  function add(score: number, agent = input.agentId, partition = agent) {
    const { item, seq } = testChunk(t, agent, 3, 'postal', 'heading');
    conn.prepare('UPDATE knowledge_items SET updated_at=? WHERE id=?').run(seq % 11, item);
    insert.run(seq, partition, direction(score));
    if (agent === input.agentId) {
      items.push(item);
      own.push(seq);
    }
    return { seq, item };
  }
  const request: RankRequest = {
    corpus: 'knowledge',
    mode: 'search',
    agentId: input.agentId,
    query: '',
    limit: 100,
    vector,
  };
  const reference = () => rank(conn, { ...request, itemIds: items });
  return { conn, request, add, reference, items, own, other };
}

it('checks ownership for only the nearest 50 knowledge candidates when all are visible', () => {
  const { conn, request, add, reference, other } = knowledge();
  for (let i = 0; i < 130; i++) add(i < 50 ? 0.85 : 0.7);
  for (let i = 0; i < 60; i++) add(1, other);
  const expected = reference();
  expect(expected).toHaveLength(50);
  let checks = 0;
  conn.function('checked_owner', (owner) => {
    checks++;
    return owner;
  });
  conn.exec(
    'CREATE TEMP VIEW knowledge_items AS SELECT id,checked_owner(agent_id) agent_id,status,updated_at FROM main.knowledge_items',
  );
  expect(rank(conn, request)).toEqual(expected);
  expect(checks).toBeGreaterThan(0);
  expect(checks).toBeLessThanOrEqual(50);
});
it('preserves tied lexical and vector ranks, floors and explicit document selections', () => {
  const { conn, request, add, reference, items, own, other } = knowledge();
  for (let i = 0; i < 90; i++) add(i < 70 ? 0.8 : 0.1);
  for (let i = 0; i < 15; i++) add(1, other);
  request.query = 'postal';
  for (const mode of ['search', 'auto'] as const) {
    request.mode = mode;
    expect(rank(conn, request)).toEqual(reference());
  }
  request.mode = 'search';
  const chosen = rank(conn, { ...request, itemIds: [items[0]!, items[70]!] });
  expect(new Set(chosen.map((h) => h.seq))).toEqual(new Set([own[0], own[70]]));
  expect(chosen.find((h) => h.seq === own[70])?.vectorRank).toBeNull();
  expect(rank(conn, { ...request, itemIds: [] })).toEqual([]);
});
it('refills the exact eligible top 50 for deleted, staged, skipped and mispartitioned rows', () => {
  const { conn, request, add, reference, other, own } = knowledge();
  for (let i = 0; i < 80; i++) add(0.7);
  const visible = new Set(own);
  for (let i = 0; i < 15; i++) {
    const deleting = add(1);
    const staged = add(1);
    const failed = add(1);
    const missing = add(1);
    conn.prepare("UPDATE knowledge_items SET status='deleting' WHERE id=?").run(deleting.item);
    conn
      .prepare("UPDATE knowledge_docs SET status='skipped',skip_reason='staging' WHERE item_id=?")
      .run(staged.item);
    conn.prepare("UPDATE knowledge_docs SET status='failed' WHERE item_id=?").run(failed.item);
    conn.prepare('DELETE FROM knowledge_docs WHERE item_id=?').run(missing.item);
    add(1, other, request.agentId);
  }
  const expected = reference();
  expect(expected).toHaveLength(50);
  expect(expected.every((hit) => visible.has(hit.seq))).toBe(true);
  expect(rank(conn, request)).toEqual(expected);
});

it('bounds the first E5 allocation and preserves legacy partitions, bytes and ties on reopen', async () => {
  const { conn, t, input, other } = fixture();
  const current = t.ids.next('ems'),
    legacy = t.ids.next('ems');
  const name = (id: string) => table('knowledge', id);
  createTables(conn, current, 384);
  createTables(conn, legacy, 384, 'legacy');
  const ddl = conn.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").pluck();
  expect(ddl.get(name(legacy))).not.toContain('chunk_size');
  expect(ddl.get(table('memory', current))).not.toContain('chunk_size');
  const { seq, item } = testChunk(t, input.agentId);
  const foreign = testChunk(t, other);
  const recent = testChunk(t, input.agentId);
  conn.prepare('UPDATE knowledge_items SET updated_at=1 WHERE id=?').run(recent.item);
  const copy =
    conn.prepare(`INSERT INTO knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash)
    SELECT doc_id,item_id,agent_id,?,heading_path,text,tokens,chunk_hash FROM knowledge_chunks WHERE id=?`);
  const ids = t.db.write(() => [
    seq,
    ...Array.from({ length: 4096 }, (_, i) => Number(copy.run(i + 1, seq).lastInsertRowid)),
  ]);
  const occupied = () =>
    (Number(conn.pragma('page_count', { simple: true })) -
      Number(conn.pragma('freelist_count', { simple: true }))) *
    Number(conn.pragma('page_size', { simple: true }));
  const vector = new Float32Array(384);
  vector[0] = 1;
  const seed = (id: string) => {
    const insert = conn.prepare(
      'INSERT INTO ' + name(id) + '(rowid,agent_id,embedding) VALUES(CAST(? AS INTEGER),?,?)',
    );
    const start = occupied();
    insert.run(seq, input.agentId, vector);
    const first = occupied() - start;
    t.db.write(() => {
      insert.run(foreign.seq, other, vector);
      insert.run(recent.seq, input.agentId, vector);
      for (const n of ids.slice(1)) insert.run(n, input.agentId, vector);
    });
    return first;
  };
  const allocation = seed(current);
  const prior = seed(legacy);
  const request = (id: typeof current): RankRequest => ({
    ...input,
    limit: 50,
    query: '',
    mode: 'search',
    corpus: 'knowledge',
    vector: { ...input.vector!, id, embedding: vector },
  });
  const expected = rank(conn, request(legacy));
  expect(expected).toHaveLength(50);
  expect(expected.map((h) => h.seq)).toEqual([recent.seq, ...ids.slice(-49).reverse()]);
  expect(expected.some((hit) => hit.seq === foreign.seq)).toBe(false);
  const reopened = await openRankReader(t.file);
  cleanups.push(() => reopened.close());
  expect(reopened.pragma('integrity_check', { simple: true })).toBe('ok');
  for (const id of [legacy, current]) {
    expect(rank(reopened, request(id))).toEqual(expected);
    const bytes = reopened
      .prepare('SELECT embedding FROM ' + name(id) + ' WHERE rowid=?')
      .pluck()
      .get(ids[511]);
    expect(bytes).toEqual(Buffer.from(vector.buffer));
  }
  conn.prepare("UPDATE knowledge_items SET status='deleting' WHERE id=?").run(recent.item);
  conn.prepare('DELETE FROM knowledge_chunks WHERE id=?').run(ids.at(-1));
  for (const id of [legacy, current]) {
    const hits = rank(reopened, request(id));
    expect(hits.map((h) => h.seq)).toEqual(ids.slice(-51, -1).reverse());
    expect(rank(reopened, { ...request(id), itemIds: [item] })).toEqual(hits);
  }
  expect(prior).toBeGreaterThan(1024 * 1024);
  expect(allocation).toBeLessThanOrEqual(384 * 1024);
});

it('L11 AC 8: a warm worker permits database replacement and observes the new rows', async () => {
  const { t, conn, input, add } = fixture();
  const dbFile = join(t.dir, 'live.db');
  const copy = join(t.dir, 'copy.db');
  conn.prepare('VACUUM INTO ?').run(dbFile);
  const seq = add(input.query, 1);
  conn.prepare('VACUUM INTO ?').run(copy);
  const local = createLocalInference({
    clock: t.clock,
    cacheDir: t.dir,
    dbFile,
    workerUrl: new URL('../../../out/test-readers/embedder-worker.mjs', import.meta.url),
  });
  const { signal } = new AbortController();
  try {
    expect(await local.rank?.(input, signal)).toEqual([]);
    renameSync(copy, dbFile);
    expect(await local.rank?.(input, signal)).toMatchObject([{ seq }]);
  } finally {
    await local.close();
  }
});

it.each(['win32', 'linux', 'darwin'] as const)(
  'L02 §5.2: %s ranking respects file sharing and discards failed connections',
  async (platform) => {
    const { t, add, input } = fixture();
    const reader = rankReader(t.file, platform);
    cleanups.push(reader.close);
    const first = await reader.read((db) => db);
    expect(first.open).toBe(platform !== 'win32');
    const seq = add(input.query, 1);
    const second = await reader.read((db) => {
      expect(rank(db, input)).toMatchObject([{ seq }]);
      return db;
    });
    expect(first === second).toBe(platform !== 'win32');
    await expect(
      reader.read(() => {
        throw new Error('invalid query');
      }),
    ).rejects.toThrow('invalid query');
    expect(second.open).toBe(false);
    const next = await reader.read((db) => db);
    reader.close();
    expect(next.open).toBe(false);
  },
);
