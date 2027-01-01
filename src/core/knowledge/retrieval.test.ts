import { it, expect, afterEach, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { seededRandom } from '../kernel';
import { rank, type Retrieval } from '../memory';
import { createRedactor } from '../secrets';
import { reader } from './reader';
import { copyOf, forHosts, openCopy } from './copy';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));
function setup() {
  const t = migratedTestDb(),
    a = seedToolRun(t),
    b = seedToolRun(t);
  cleanup.push(t.close);
  const conn = t.db.conn;
  function seed(owner = a.agentId, origin = 'upload', copies = 1, copy = 0) {
    const item = t.ids.next('kno');
    conn
      .prepare(
        "INSERT INTO knowledge_items(id,agent_id,name,kind,origin,location,status,added_at,updated_at,host_copy) VALUES(?,?,'test','file',?,'x','indexed',0,0,?)",
      )
      .run(item, owner, origin, copy);
    const doc = conn
      .prepare(
        "INSERT INTO knowledge_docs(item_id,external_id,title,mime,size_bytes,content_hash,markdown_hash,status) VALUES(?,'p',?,'text/plain',22,'a','a','indexed')",
      )
      .run(item, item).lastInsertRowid;
    for (let n = 0; n < copies; n++)
      conn
        .prepare(
          "INSERT INTO knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash) VALUES(?,?,?,?,'root',?,20,'x')",
        )
        .run(doc, item, owner, n, 'vocabulary ' + n);
    return item;
  }
  const taint = { raise: vi.fn(), fileMarked: vi.fn(), hasFileMark: vi.fn() };
  const deps = {
    ...t,
    random: seededRandom(22),
    redactor: createRedactor(),
    estimateTokens: (s: string) => (s.startsWith('<') ? 350 : 3),
    taint,
    embeddings: {
      retrieve: async ({ signal: _signal, runId: _id, itemIds, ...q }: Retrieval) =>
        rank(conn, { ...q, ...(itemIds ? { itemIds: [...itemIds] } : {}) }),
    },
  };
  const r = reader(deps);
  const query = {
    agentId: a.agentId,
    runId: a.runId,
    mode: 'auto' as const,
    query: 'vocabulary',
    external: false,
    limit: 20,
  };
  return { a, b, t, conn, seed, taint, r, query };
}
it('L13 AC 9: filters foreign agents and item ids, merges only two adjacent chunks and keeps refs stable', async () => {
  const h = setup(),
    own = h.seed(undefined, 'upload', 4),
    foreign = h.seed(h.b.agentId);
  const q = { ...h.query, mode: 'search' as const };
  expect(await h.r.retrieve({ ...q, itemIds: [foreign] })).toEqual([]);
  const hits = await h.r.retrieve(q);
  expect(hits).toHaveLength(1);
  expect(hits[0]?.itemId).toBe(own);
  expect(hits[0]?.text.match(/vocabulary/g)).toHaveLength(2);
  expect((await h.r.retrieve(q))[0]?.ref).toBe(hits[0]?.ref);
});
it('L13 AC 10: enforces injection limits, exposes local hits, taints links and forced uploads, and skips disabled injection', async () => {
  const h = setup();
  for (let i = 0; i < 10; i++) h.seed();
  expect(await h.r.retrieve(h.query)).toHaveLength(6);
  expect(h.taint.raise).toHaveBeenLastCalledWith(
    h.a.sessionId,
    'exposed',
    'knowledge',
    expect.anything(),
  );
  const link = h.seed(undefined, 'url');
  await h.r.retrieve({ ...h.query, itemIds: [link] });
  expect(h.taint.raise).toHaveBeenLastCalledWith(
    h.a.sessionId,
    'tainted',
    'knowledge',
    expect.anything(),
  );
  h.conn.exec('UPDATE knowledge_items SET force_taint=1');
  await h.r.retrieve(h.query);
  expect(h.taint.raise).toHaveBeenLastCalledWith(
    h.a.sessionId,
    'tainted',
    'knowledge',
    expect.anything(),
  );
  h.conn.exec('UPDATE agents SET knowledge_auto_inject=0');
  h.taint.raise.mockClear();
  expect(await h.r.retrieve(h.query)).toEqual([]);
  expect(h.taint.raise).not.toHaveBeenCalled();
});
it('L13 AC 11: final sources keep eight ranked distinct documents or only explicitly cited refs', async () => {
  const h = setup();
  for (let i = 0; i < 11; i++) h.seed();
  const hits = await h.r.retrieve({ ...h.query, mode: 'search' });
  expect(h.r.citations(h.a.runId, 'unspecified')?.sources).toHaveLength(8);
  expect(h.r.citations(h.a.runId, 'see [k2]')?.sources).toMatchObject([
    {
      ref: 'k2',
      title: hits[1]?.title,
      url: `koda://knowledge/${hits[1]?.itemId}?doc=${hits[1]?.docId}&chunk=${hits[1]?.chunk}`,
    },
  ]);
  expect(h.r.citations(h.a.runId, '[k123]')).toBeNull();
});
it('L13 AC 22: a copy for hosts has only the items that were let onto hosts, and keeps their taint', async () => {
  const h = setup();
  const { agentId, sessionId } = h.a;
  const listed = (external = false) => forHosts(h.t.db, agentId, { external });
  const item = h.seed(undefined, 'url', 3, 1);
  h.seed();
  h.seed(h.b.agentId, 'upload', 1, 1);
  const [only, ...more] = listed().items;
  expect(only).toMatchObject({ itemId: item, name: 'test' });
  expect(more).toEqual([]);
  expect(listed(true).items).toEqual([]);

  const copy = await openCopy(agentId, [async () => copyOf(h.t.db, agentId, item)]);
  const { mode: _, ...asked } = h.query;
  const { snippets, tainted } = await h.r.search(asked, copy);
  expect(snippets).toMatchObject([{ item_id: item, ref: 'k1' }]);
  expect(tainted).toBe(true);
  expect(h.taint.raise).toHaveBeenCalledWith(sessionId, 'tainted', 'knowledge', expect.anything());
  expect((await h.r.begin(asked, copy)).snippets).toMatchObject([{ itemId: item }]);
  expect((await h.r.search({ ...asked, itemIds: [h.seed()] }, copy)).snippets).toEqual([]);
  expect(h.r.citations(h.a.runId, '[k1]')?.sources).toMatchObject([{ ref: 'k1' }]);
  copy.close();

  // The same bytes until something in it is another thing.
  const { version } = only!;
  const bytes = () => Buffer.from(copyOf(h.t.db, agentId, item)).toString();
  const before = bytes();
  h.conn.prepare('update knowledge_items set updated_at = 5 where id = ?').run(item);
  expect(listed().items[0]).toMatchObject({ version });
  expect(bytes()).toBe(before);
  h.conn.exec('update knowledge_docs set tainted = 1');
  expect(listed().items[0]!.version).not.toBe(version);
});
it('L13 AC 25: external instructions require explicit opt-in even when callers omit the external flag', async () => {
  const h = setup();
  h.seed();
  h.conn.exec("UPDATE runs SET instruction_source='external'");
  expect(h.r.available(h.a.runId)).toBe(false);
  expect(await h.r.retrieve(h.query)).toEqual([]);
  h.conn.exec('UPDATE agents SET external_knowledge=1');
  expect(h.r.available(h.a.runId)).toBe(true);
  expect((await h.r.retrieve(h.query))[0]?.text).toContain('<untrusted_content');
});
