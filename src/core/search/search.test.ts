import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchResultSchema } from '@koda/contracts/entities/search';
import { createKernelMeta } from '../db';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { SearchDocKind, SearchDocument, SearchService, SearchSource } from './ports';
import { createSearch } from './service';

const DAY = 24 * 60 * 60 * 1000;

/** An owner's source over an in-memory map; `put`/`drop` append its feed row like a command. */
function fakeSource(t: MigratedTestDb, kind: SearchDocKind, topic: string) {
  const docs = new Map<string, SearchDocument>();
  const touch = (id: string, op: 'upsert' | 'delete') =>
    t.db.write((tx) => t.feed.append(tx, [{ topic, entityId: id, op }]));
  const source: SearchSource = {
    kind,
    topic,
    document: (id) => docs.get(id) ?? null,
    entityIds: () => [...docs.keys()],
  };
  return {
    source,
    put(id: string, doc: Partial<SearchDocument> & { title: string }) {
      docs.set(id, {
        body: '',
        keywords: '',
        parentId: null,
        hidden: false,
        updatedAt: t.clock.now(),
        ...doc,
      });
      touch(id, 'upsert');
    },
    drop(id: string) {
      docs.delete(id);
      touch(id, 'delete');
    },
  };
}

let t: MigratedTestDb;
let agents: ReturnType<typeof fakeSource>;
let conversations: ReturnType<typeof fakeSource>;
let search: SearchService;

function open() {
  const s = createSearch({
    ...t,
    meta: createKernelMeta(t),
    onFeedAppended: (handler) => t.bus.on('feed.appended', handler),
  });
  s.register(agents.source);
  s.register(conversations.source);
  s.start();
  return s;
}

const agt = (n: number) => `agt_01J${String(n).padStart(23, '0')}`;
const cnv = (n: number) => `cnv_01J${String(n).padStart(23, '0')}`;

beforeEach(() => {
  t = migratedTestDb();
  agents = fakeSource(t, 'agent', 'agents');
  conversations = fakeSource(t, 'conversation', 'conversations');
  search = open();
});
afterEach(() => {
  search.stop();
  t.close();
});

const q = async (text: string, extra: { scope?: 'agents' | 'channels'; limit?: number } = {}) => {
  const result = await search.query({ q: text, ...extra }, 'local-desktop');
  expect(SearchResultSchema.safeParse(result).success).toBe(true);
  return result;
};
const titles = async (text: string, extra?: Parameters<typeof q>[1]) =>
  (await q(text, extra)).groups.flatMap((group) => group.items.map((item) => item.title));

describe('search.query ranking (L25 §5.1)', async () => {
  it('L25 AC 2: accents fold and "pay saf" highlights both words', async () => {
    conversations.put(cnv(1), { title: 'Configurações da conta' });
    conversations.put(cnv(2), { title: 'Pay button ignores first tap on Safari' });
    expect(await titles('configuracoes')).toEqual(['Configurações da conta']);
    const hit = (await q('pay saf')).groups[0]?.items[0];
    expect(hit).toMatchObject({
      kind: 'conversation',
      title: 'Pay button ignores first tap on Safari',
      href: `/chat/${cnv(2)}`,
    });
    const highlighted = (hit?.ranges ?? []).map(([s, e]) => hit?.title.slice(s, e));
    expect(highlighted).toEqual(['Pay', 'Saf']);
  });

  it('L25 AC 6: FTS syntax in the query never throws and matches literally', async () => {
    conversations.put(cnv(1), { title: 'Parser fails on NEAR( and "quoted" * text' });
    conversations.put(cnv(2), { title: 'Near the end' });
    for (const text of ['"', '*', 'NEAR(', '"quoted"', 'AND OR NOT', 'title:x', '^x', '-', '(']) {
      await expect(q(text)).resolves.toBeDefined();
    }
    expect(await titles('NEAR(')).toContain('Parser fails on NEAR( and "quoted" * text');
    expect(await titles('"quoted"')).toEqual(['Parser fails on NEAR( and "quoted" * text']);
    expect(await titles('" *')).toEqual(['Parser fails on NEAR( and "quoted" * text']);
  });

  it('L27 B15: reads the conversations of an agent again when its name changes, and not when it works', async () => {
    const [ada, talk] = [agt(1), cnv(1)];
    let name = 'Ada';
    let read = 0;
    const count = async (text: string) =>
      (await q(text)).groups.reduce((sum, group) => sum + group.total, 0);
    conversations.source.document = () => {
      read += 1;
      const words = { title: 'Winds', body: '', keywords: name };
      return { ...words, parentId: null, hidden: false, updatedAt: 1 };
    };
    conversations.source.dependents = (topic, id) =>
      topic === 'agents' && id === ada ? [talk] : [];
    agents.put(ada, { title: name });
    expect(await count('Ada')).toBe(2);
    read = 0;
    // A run writes the row of its agent several times.
    for (let n = 0; n < 5; n++) agents.put(ada, { title: name, updatedAt: n });
    expect(await count('Ada')).toBe(2);
    expect(read).toBe(0);
    name = 'Grace';
    agents.put(ada, { title: name });
    expect(await count('Grace')).toBe(2);
    expect(await count('Ada')).toBe(0);
    expect(read).toBeGreaterThan(0);
    // An agent that is gone leaves its name nowhere.
    name = '';
    agents.drop(ada);
    expect(await count('Grace')).toBe(0);
  });

  it('groups agents before conversations, weights agents, caps each group and counts the total', async () => {
    for (let i = 1; i <= 7; i++) conversations.put(cnv(i), { title: `Launch plan ${i}` });
    agents.put(agt(1), { title: 'Launcher', keywords: 'Writer' });
    const result = await q('launch');
    expect(result.groups.map((g) => [g.id, g.total, g.items.length])).toEqual([
      ['agents', 1, 1],
      ['conversations', 7, 5],
    ]);
    expect(result.groups[0]?.items[0]).toMatchObject({ kind: 'agent', href: `/agents/${agt(1)}` });
    expect((await q('launch', { scope: 'agents' })).groups.map((g) => g.id)).toEqual(['agents']);
    expect((await q('launch', { limit: 2 })).groups[1]?.items).toHaveLength(2);
    expect((await q('@launch')).groups.map((g) => g.id)).toEqual(['agents']);
    expect((await q('>launch')).groups).toEqual([]);
  });

  it('finds infixes through the trigram table and bodies and keywords below titles', async () => {
    conversations.put(cnv(1), { title: 'Weekly sync', keywords: 'Ada roadmap' });
    conversations.put(cnv(2), { title: 'Roadmap review' });
    expect(await titles('admap')).toEqual(['Roadmap review']);
    expect(await titles('roadmap')).toEqual(['Roadmap review', 'Weekly sync']);
    const body = (await q('roadmap')).groups[0]?.items[1];
    expect(body?.ranges).toEqual([]);
  });

  it('folds accents in trigram infix matches, both ways', async () => {
    conversations.put(cnv(1), { title: 'Relatório trimestral' });
    conversations.put(cnv(2), { title: 'Relatorio anual' });
    expect((await titles('latorio')).sort()).toEqual(['Relatorio anual', 'Relatório trimestral']);
    expect((await titles('latório')).sort()).toEqual(['Relatorio anual', 'Relatório trimestral']);
    // A decomposed accent (NFD input) folds the same way.
    expect((await titles('lato\u0301rio')).sort()).toEqual([
      'Relatorio anual',
      'Relatório trimestral',
    ]);
  });

  it('R4508: a word in more titles than a search reads still finds the newest ones', async () => {
    t.db.write(() => {
      const insert = t.db.conn.prepare(
        `insert into search_docs (kind, entity_id, title, body, keywords, updated_at)
         values ('conversation', ?, ?, 'release notes', '', ?)`,
      );
      for (let i = 1; i <= 700; i++)
        insert.run(cnv(i), `Harbour ${String(i)}`, t.clock.now() - (700 - i) * DAY);
    });
    expect(await titles('harbour', { limit: 1 })).toEqual(['Harbour 700']);
    expect(await titles('release', { limit: 1 })).toEqual(['Harbour 700']);
    // The kind is a word of the index, not of the document.
    expect(await titles('conversation')).toEqual([]);
  });

  it('ranks recent above old with the recency decay', async () => {
    conversations.put(cnv(1), { title: 'Budget', updatedAt: t.clock.now() - 400 * DAY });
    conversations.put(cnv(2), { title: 'Budget', updatedAt: t.clock.now() - DAY });
    const items = (await q('budget')).groups[0]?.items ?? [];
    expect(items.map((i) => i.entityId)).toEqual([cnv(2), cnv(1)]);
    expect((items[1]?.score ?? 0) / (items[0]?.score ?? 1)).toBeCloseTo(0.6, 5);
  });

  it('L25 AC 4: hidden documents never appear', async () => {
    conversations.put(cnv(1), { title: 'Nightly report run', hidden: true });
    conversations.put(cnv(2), { title: 'Nightly report' });
    expect(await titles('nightly')).toEqual(['Nightly report']);
    expect(await titles('nightly', { scope: 'channels' })).toEqual([]);
  });
});

describe('indexing from the change feed (L25 §2.1)', async () => {
  it('follows upserts and deletes, and survives a restart from its cursor', async () => {
    conversations.put(cnv(1), { title: 'Alpha' });
    expect(await titles('alpha')).toEqual(['Alpha']);
    conversations.put(cnv(1), { title: 'Beta' });
    expect(await titles('alpha')).toEqual([]);
    search.stop();
    conversations.put(cnv(2), { title: 'Gamma' });
    conversations.drop(cnv(1));
    search = open();
    expect(await titles('gamma')).toEqual(['Gamma']);
    expect(await titles('beta')).toEqual([]);
  });

  it('L25 AC 18: rebuilding from scratch gives the same results as incremental indexing', async () => {
    agents.put(agt(1), { title: 'Nova', body: 'Plans launches', keywords: 'Lead' });
    agents.put(agt(2), { title: 'Rune', body: 'Reviews code', keywords: 'Reviewer', hidden: true });
    conversations.put(cnv(1), { title: 'Launch checklist', keywords: 'Nova' });
    conversations.put(cnv(2), { title: 'Code review rota', keywords: 'Rune q3' });
    conversations.put(cnv(3), { title: 'Old launch', updatedAt: t.clock.now() - 90 * DAY });
    conversations.drop(cnv(3));
    const queries = ['launch', 'nova', 'code', 'rev', 'q3', 'la', 'review rota'];
    const all = () => Promise.all(queries.map((text) => q(text)));
    const before = await all();
    const docs = () =>
      t.db.conn.prepare('select kind, entity_id, title from search_docs order by 1, 2').all();
    const docsBefore = docs();
    search.rebuild();
    expect(await all()).toEqual(before);
    expect(docs()).toEqual(docsBefore);
    expect(
      t.db.conn.prepare("insert into search_fts (search_fts) values ('integrity-check')").run(),
    ).toBeTruthy();
  });

  it('rebuilds when the feed no longer holds its cursor', async () => {
    conversations.put(cnv(1), { title: 'Alpha' });
    search.stop();
    conversations.put(cnv(2), { title: 'Beta' });
    t.clock.advance(2 * DAY);
    t.feed.prune({ maxAgeMs: DAY, keepNewest: 0 });
    search = open();
    expect(await titles('beta')).toEqual(['Beta']);
  });

  it('R5505: a long change of the index goes on in later turns, a search waits for it, and a cut rebuild starts again', async () => {
    const count = () => t.db.conn.prepare('select count(*) from search_docs').pluck().get();
    const writes: number[] = [];
    let steps = 0;
    /** Each document takes two milliseconds on this computer. */
    const slow = () => {
      t.db.observe({
        elapsed: () => 0,
        statement: (sql) => {
          if (!/(insert into|delete from) search_docs/.test(sql)) return;
          steps += 1;
          t.clock.advance(2);
        },
        transaction: () => {
          writes.push(steps);
          steps = 0;
        },
      });
    };
    search.stop();
    for (let n = 1; n <= 30; n += 1) conversations.put(cnv(n), { title: 'Harbour ' + n });
    slow();
    search = open();
    expect(Number(count())).toBeLessThan(5);
    expect((await titles('harbour')).length).toBeGreaterThan(4);
    expect(count()).toBe(30);
    expect(Math.max(...writes)).toBe(2);

    writes.length = 0;
    search.rebuild();
    search.stop();
    expect(Number(count())).toBeLessThan(30);
    // The feed has nothing new, and still the next start knows that the index is not whole.
    search = open();
    await search.rebuilt();
    expect(count()).toBe(30);
    expect(Math.max(...writes)).toBe(2);
    t.db.observe(undefined);
  });
});
