import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchResultSchema } from '@koda/contracts/entities/search';
import { createKernelMeta } from '../db';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { SearchDocument, SearchService, SearchSource } from './ports';
import { createSearch } from './service';
import { snippetOf } from './snippet';

/**
 * The `message` kind (L25 §2.1, §5.1 rule 4; L06 §5.19; S2): message documents have no feed
 * collection of their own, so their source answers `conversations` rows as dependents; hits fold
 * into their conversation with a snippet and a deep link, and `messageMatches` serves
 * `messages.search`.
 */

const cnv = (n: number) => `cnv_01J${String(n).padStart(23, '0')}`;
const msg = (n: number) => `msg_01J${String(n).padStart(23, '0')}`;

let t: MigratedTestDb;
let search: SearchService;
const conversations = new Map<string, SearchDocument>();
const messages = new Map<string, SearchDocument>();
/** Messages changed since the source last answered each conversation (what L06's source keeps). */
const dirty = new Map<string, Set<string>>();

const doc = (d: Partial<SearchDocument>): SearchDocument => ({
  title: '',
  body: '',
  keywords: '',
  parentId: null,
  hidden: false,
  updatedAt: t.clock.now(),
  ...d,
});

const touch = (conversationId: string, op: 'upsert' | 'delete' = 'upsert') =>
  t.db.write((tx) => t.feed.append(tx, [{ topic: 'conversations', entityId: conversationId, op }]));

function putConversation(id: string, title: string, extra: Partial<SearchDocument> = {}) {
  conversations.set(id, doc({ title, ...extra }));
  touch(id);
}

function putMessage(id: string, conversationId: string, body: string) {
  messages.set(
    id,
    doc({ title: conversations.get(conversationId)?.title ?? '', body, parentId: conversationId }),
  );
  const set = dirty.get(conversationId) ?? new Set<string>();
  set.add(id);
  dirty.set(conversationId, set);
  touch(conversationId);
}

function dropMessage(id: string) {
  const parent = messages.get(id)?.parentId;
  messages.delete(id);
  if (!parent) return;
  dirty.set(parent, new Set([...(dirty.get(parent) ?? []), id]));
  touch(parent);
}

const conversationSource: SearchSource = {
  kind: 'conversation',
  topic: 'conversations',
  document: (id) => conversations.get(id) ?? null,
  entityIds: () => [...conversations.keys()],
};
const messageSource: SearchSource = {
  kind: 'message',
  topic: null,
  document: (id) => messages.get(id) ?? null,
  entityIds: () => [...messages.keys()],
  dependents(topic, conversationId) {
    if (topic !== 'conversations') return [];
    const ids = [...(dirty.get(conversationId) ?? [])];
    dirty.delete(conversationId);
    return ids;
  },
};

function open() {
  const s = createSearch({
    ...t,
    meta: createKernelMeta(t),
    onFeedAppended: (handler) => t.bus.on('feed.appended', handler),
  });
  s.register(conversationSource);
  s.register(messageSource);
  s.start();
  return s;
}

beforeEach(() => {
  t = migratedTestDb();
  conversations.clear();
  messages.clear();
  dirty.clear();
  search = open();
});
afterEach(() => {
  search.stop();
  t.close();
});

const q = async (text: string, scope?: 'messages' | 'channels') => {
  const result = await search.query({ q: text, ...(scope ? { scope } : {}) }, 'local-desktop');
  expect(SearchResultSchema.safeParse(result).success).toBe(true);
  return result;
};

describe('message documents in search.query (L25 §5.1 rule 4)', async () => {
  it('L25 AC 3: a term only in a message body returns its conversation with a snippet and a deep link', async () => {
    putConversation(cnv(1), 'Weekly sync');
    putMessage(msg(1), cnv(1), 'Before that we should check the aardvark migration plan first.');
    putMessage(msg(2), cnv(1), 'Nothing to see here.');
    const groups = (await q('aardvark')).groups;
    expect(groups.map((g) => g.id)).toEqual(['conversations']);
    const hit = groups[0]?.items[0];
    expect(hit).toMatchObject({
      kind: 'conversation',
      entityId: cnv(1),
      title: 'Weekly sync',
      href: `/chat/${cnv(1)}?message=${msg(1)}`,
    });
    expect(hit?.subtitle).toEqual({ raw: expect.stringContaining('aardvark') as unknown });
    // The scope `messages` holds only message hits; a title hit stays a plain conversation hit.
    putConversation(cnv(2), 'Aardvark care');
    expect((await q('aardvark', 'messages')).groups[0]?.items.map((i) => i.href)).toEqual([
      `/chat/${cnv(1)}?message=${msg(1)}`,
    ]);
    const both = (await q('aardvark')).groups[0]?.items ?? [];
    expect(both.map((i) => i.href)).toEqual([
      `/chat/${cnv(2)}`,
      `/chat/${cnv(1)}?message=${msg(1)}`,
    ]);
  });

  it('folds several matching messages into one hit per conversation', async () => {
    putConversation(cnv(1), 'Notes');
    putMessage(msg(1), cnv(1), 'quokka one');
    putMessage(msg(2), cnv(1), 'quokka quokka two');
    const items = (await q('quokka')).groups[0]?.items ?? [];
    expect(items).toHaveLength(1);
    expect(items[0]?.entityId).toBe(cnv(1));
  });

  it('L25 AC 4: messages of a hidden conversation never appear in unscoped results', async () => {
    putConversation(cnv(1), 'Nightly worker', { hidden: true });
    putMessage(msg(1), cnv(1), 'the zebrafish report');
    putConversation(cnv(2), 'Chat');
    putMessage(msg(2), cnv(2), 'a zebrafish too');
    expect((await q('zebrafish')).groups[0]?.items.map((i) => i.entityId)).toEqual([cnv(2)]);
    // Hiding the conversation later needs no re-index of its messages.
    putConversation(cnv(2), 'Chat', { hidden: true });
    expect((await q('zebrafish')).groups).toEqual([]);
  });

  it('L25 AC 19: a deleted conversation or a deleted message leaves no hit', async () => {
    putConversation(cnv(1), 'Plans');
    putMessage(msg(1), cnv(1), 'unique narwhal');
    putMessage(msg(2), cnv(1), 'second wombat');
    expect((await q('wombat')).groups).toHaveLength(1);
    dropMessage(msg(2));
    expect((await q('wombat')).groups).toEqual([]);
    expect((await q('narwhal')).groups).toHaveLength(1);
    conversations.delete(cnv(1));
    touch(cnv(1), 'delete');
    expect((await q('narwhal')).groups).toEqual([]);
    expect(
      t.db.conn.prepare("select count(*) from search_docs where kind = 'message'").pluck().get(),
    ).toBe(0);
  });

  it('L25 AC 18: rebuilding equals incremental indexing with messages', async () => {
    putConversation(cnv(1), 'Launch');
    putMessage(msg(1), cnv(1), 'the rocket is ready');
    putConversation(cnv(2), 'Other');
    putMessage(msg(2), cnv(2), 'rocket science');
    const all = () => Promise.all(['rocket', 'launch', 'ready'].map((text) => q(text)));
    const before = await all();
    search.rebuild();
    expect(await all()).toEqual(before);
  });
});

describe('messageMatches (messages.search over the index)', async () => {
  it('matches every token as a word prefix within one conversation, with snippet ranges', async () => {
    putConversation(cnv(1), 'A');
    putConversation(cnv(2), 'B');
    putMessage(msg(1), cnv(1), 'Deploying the Configurações page tomorrow');
    putMessage(msg(2), cnv(2), 'deploying elsewhere');
    putMessage(msg(3), cnv(1), 'redeploying is not a prefix match');
    const hits = await search.messageMatches(cnv(1), 'deploy configuracoes', 10);
    expect(hits.map((h) => h.messageId)).toEqual([msg(1)]);
    const [hit] = hits;
    expect(hit?.ranges.map(([s, e]) => hit.snippet.slice(s, e))).toEqual([
      'Deploy',
      'Configurações',
    ]);
    expect(await search.messageMatches(cnv(1), '"*', 10)).toEqual([]);
  });
});

describe('snippetOf', () => {
  it('cuts about 120 characters around the first match and maps ranges back to the original text', () => {
    const body = `${'a '.repeat(200)}Ação needle ${'b '.repeat(200)}`;
    const { snippet, ranges } = snippetOf(body, 'acao need');
    expect(snippet.length).toBeLessThanOrEqual(120);
    expect(ranges.map(([s, e]) => snippet.slice(s, e))).toEqual(['Ação', 'need']);
    expect(snippetOf('short text', 'missing')).toEqual({ snippet: 'short text', ranges: [] });
  });
});

it('L25 AC 3: keeps message snippet offsets separate from title offsets without splitting UTF-16', async () => {
  putConversation(cnv(1), 'Review');
  putMessage(msg(1), cnv(1), '🚀'.repeat(75) + ' Cafe\u0301 ' + '🚀'.repeat(75));
  const hit = (await q('cafe')).groups[0]?.items[0];
  expect(hit?.ranges).toEqual([]);
  expect(hit?.snippet).toBeDefined();
  expect(hit?.snippet).not.toMatch(/[\uD800-\uDFFF]/u);
  expect(hit?.snippetRanges?.map(([from, to]) => hit.snippet?.slice(from, to))).toEqual([
    'Cafe\u0301',
  ]);
  expect(hit?.subtitle).toEqual({ raw: hit?.snippet });
});
