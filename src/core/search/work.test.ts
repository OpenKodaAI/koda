import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MessageMatchSchema,
  SearchHomeSchema,
  SearchResultSchema,
} from '@koda/contracts/entities/search';
import type { NeedsYouItem } from '@koda/contracts/entities/inbox';
import { createKernelMeta } from '../db';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { upsertDocument } from './documents';
import { createSearchHome } from './home';
import type { SearchDocKind, SearchDocument, SearchService } from './ports';
import { createSearch } from './service';

const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;
const CNV = id('cnv', 1);

let t: MigratedTestDb;
let search: SearchService;

function doc(kind: SearchDocKind, entityId: string, fields: Partial<SearchDocument>): void {
  t.db.write((tx) =>
    upsertDocument(tx, kind, entityId, {
      title: 'Untitled',
      body: '',
      keywords: '',
      parentId: null,
      hidden: false,
      updatedAt: t.clock.now(),
      ...fields,
    }),
  );
}

beforeEach(() => {
  t = migratedTestDb();
  search = createSearch({
    ...t,
    meta: createKernelMeta(t),
    onFeedAppended: () => () => {},
    visible: (principal, _kind, entityId) =>
      principal === 'local-desktop' && entityId !== id('cnv', 9),
  });
});
afterEach(() => t.close());

const query = async (q: string, scope?: 'tasks' | 'automations' | 'messages') =>
  SearchResultSchema.parse(await search.query({ q, ...(scope ? { scope } : {}) }, 'local-desktop'));
const hits = async (q: string) => (await query(q)).groups.flatMap((group) => group.items);

describe('tasks and automations', async () => {
  it('L25 AC 1: a task key finds its task first', async () => {
    doc('task', id('tsk', 410), { title: 'KODA-41 follow-up', keywords: 'KODA-410 bug' });
    doc('task', id('tsk', 42), { title: 'Other', keywords: 'KODA-42 KODA-41' });
    doc('task', id('tsk', 41), { title: 'Fix the login', keywords: 'KODA-41 bug Ada' });
    doc('agent', id('agt', 1), { title: 'KODA-41', keywords: 'KODA-41' });
    for (const q of ['KODA-41', 'koda-41', ' KODA-41 ']) {
      const [first, ...rest] = await hits(q);
      expect(first).toMatchObject({
        kind: 'task',
        entityId: id('tsk', 41),
        href: `/tasks/${id('tsk', 41)}`,
        score: 1000,
      });
      expect(rest.every((hit) => hit.score < 1000)).toBe(true);
    }
  });

  it('L25 AC 1: a key nobody has yet finds what only mentions it', async () => {
    doc('task', id('tsk', 1), { title: 'Blocked', body: 'Waits for KODA-7', keywords: 'KODA-1' });
    expect(await hits('KODA-7')).toMatchObject([{ entityId: id('tsk', 1) }]);
    expect(await hits('KODA-0')).toEqual([]);
  });

  it('L25 §5.1: tasks and automations are groups of their own, between chats and artifacts', async () => {
    doc('automation', id('aut', 1), { title: 'Release notes' });
    doc('task', id('tsk', 1), { title: 'Release the app', keywords: 'KODA-1' });
    doc('agent', id('agt', 1), { title: 'Release manager' });
    expect((await query('release')).groups.map((group) => group.id)).toEqual([
      'agents',
      'tasks',
      'automations',
    ]);
    expect((await query('release', 'automations')).groups).toMatchObject([
      { id: 'automations', items: [{ href: `/automations/${id('aut', 1)}` }] },
    ]);
  });
});

describe('search.inConversation', async () => {
  beforeEach(() => {
    for (let n = 1; n <= 5; n += 1) {
      doc('message', id('msg', n), { parentId: CNV, body: `Release plan, part ${n.toString()}` });
      if (n !== 3) t.clock.advance(1000);
    }
    doc('message', id('msg', 8), { parentId: id('cnv', 2), body: 'Release plan' });
  });

  it('L25 §3.1: gives the matches newest first, page by page', async () => {
    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await search.inConversation(
        { conversationId: CNV, q: 'release', cursor, limit: 2 },
        'local-desktop',
      );
      for (const item of page.items) ids.push(MessageMatchSchema.parse(item).messageId);
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor);
    expect(ids).toEqual([5, 4, 3, 2, 1].map((n) => id('msg', n)));
    expect(pages).toBe(3);
  });

  it('L25 §3.1: refuses a conversation the caller cannot read and a cursor it did not give', async () => {
    const at = (conversationId: string, cursor?: string) =>
      search.inConversation({ conversationId, q: 'release', cursor }, 'local-desktop');
    await expect(at(id('cnv', 9))).rejects.toThrow(
      expect.objectContaining({ code: 'conversation.not_found' }) as Error,
    );
    await expect(at(CNV, 'nope')).rejects.toThrow(
      expect.objectContaining({ code: 'rpc.invalid_input' }) as Error,
    );
    expect(
      (await search.inConversation({ conversationId: CNV, q: '?!' }, 'local-desktop')).items,
    ).toEqual([]);
  });
});

describe('search.home', () => {
  const row = (n: number, fields: Partial<NeedsYouItem>): NeedsYouItem => ({
    key: `run:${id('run', n)}`,
    reason: 'input',
    runId: id('run', n) as NeedsYouItem['runId'],
    approvalId: null,
    agentId: id('agt', 1) as NeedsYouItem['agentId'],
    conversationId: null,
    taskId: null,
    inboxItemId: null,
    title: { key: 'inbox.form', params: { agent: 'Ada' } },
    href: '/inbox',
    pendingSince: new Date(n * 1000).toISOString(),
    expiresAt: null,
    ...fields,
  });

  it('L25 §3.1: at most four places, what expires first ahead of what waits longest', () => {
    doc('agent', id('agt', 1), { title: 'Ada' });
    for (let n = 1; n <= 5; n += 1)
      doc('conversation', id('cnv', n), { title: `Chat ${n.toString()}` });
    doc('task', id('tsk', 1), { title: 'Ship it' });
    const chat = (n: number, fields: Partial<NeedsYouItem> = {}) =>
      row(n, { conversationId: id('cnv', n) as NeedsYouItem['conversationId'], ...fields });
    const rows = [
      row(1, {}),
      chat(1, { taskId: id('tsk', 1), href: `/tasks/${id('tsk', 1)}` }),
      chat(2),
      chat(2),
      chat(7),
      chat(3, { expiresAt: new Date(99_000).toISOString() }),
      chat(4),
    ];
    const home = SearchHomeSchema.parse(createSearchHome({ db: t.db, waiting: () => rows })());
    expect(home.needsYou.map((hit) => [hit.kind, hit.title])).toEqual([
      ['conversation', 'Chat 3'],
      ['agent', 'Ada'],
      ['task', 'Ship it'],
      ['conversation', 'Chat 2'],
    ]);
    expect(home.needsYou[2]).toMatchObject({
      href: `/tasks/${id('tsk', 1)}`,
      subtitle: { key: 'inbox.form', params: { agent: 'Ada' } },
    });
    expect(createSearchHome({ db: t.db, waiting: () => [] })()).toEqual({ needsYou: [] });
  });
});
