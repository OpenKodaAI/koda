import { expect, it, onTestFinished } from 'vitest';
import { SearchResultSchema } from '@koda/contracts/entities/search';
import { createKernelMeta } from '../db';
import { migratedTestDb } from '../db/testing';
import { projectSearch } from '../code';
import type { SearchDocument } from './ports';
import { createSearch } from './service';

function fixture() {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const repo = t.ids.next('rep');
  const other = t.ids.next('rep');
  const key = repo + '#42';
  const second = other + '#42';
  const repoDoc: SearchDocument = {
    title: 'tools/Café',
    body: '',
    keywords: 'branch-saffron',
    parentId: null,
    hidden: false,
    updatedAt: t.clock.now(),
  };
  const pullDoc: SearchDocument = {
    title: 'Café workflow',
    body: 'Discuss deployment of blueberries',
    keywords: '#42 Alice tools',
    parentId: repo,
    hidden: false,
    updatedAt: t.clock.now(),
  };
  const repos = new Map([
    [String(repo), repoDoc],
    [String(other), { ...repoDoc, title: 'tools/Fork', keywords: 'branch-indigo' }],
  ]);
  const pulls = new Map([
    [key, pullDoc],
    [
      second,
      { ...pullDoc, title: 'Another review', parentId: other, updatedAt: t.clock.now() - 1 },
    ],
  ]);
  const search = createSearch({
    ...t,
    meta: createKernelMeta(t),
    onFeedAppended: (handler) => t.bus.on('feed.appended', handler),
  });
  for (const [kind, docs] of [
    ['repo', repos],
    ['pull', pulls],
  ] as const) {
    search.register({
      kind,
      topic: kind + 's',
      entityIds: () => docs.keys(),
      document: (id) => docs.get(id) ?? null,
    });
  }
  search.start();
  onTestFinished(() => search.stop());
  function publish(topic: string, entityId: string | null) {
    t.db.write((tx) => t.feed.append(tx, [{ topic, entityId, op: 'invalidate' }]));
  }
  const query = async (q: string, limit = 5) =>
    SearchResultSchema.parse(await search.query({ q, limit }, 'local-desktop')).groups;
  return { t, query, search, publish, key, repo, other, second, repos, pulls, pullDoc };
}
it('L20 AC 36: one projects group ranks pulls with repos, checks exact numbers before channel syntax and paginates after merging', async () => {
  const { query, search, repo, key, second } = fixture();
  const result = await query('Café', 1);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ id: 'projects', total: 2 });
  expect(result[0]?.items).toHaveLength(1);
  expect((await query('saffron'))[0]?.items).toMatchObject([
    { kind: 'repo', entityId: repo, href: '/code/' + repo },
  ]);
  expect((await query('indigo'))[0]?.items).toMatchObject([
    { kind: 'repo', entityId: second.split('#')[0] },
  ]);
  expect((await query('#42'))[0]?.items.slice(0, 2)).toMatchObject([
    { kind: 'pull', entityId: key, score: 1000, href: '/code/' + repo + '/pulls/42' },
    { kind: 'pull', entityId: second, score: 1000 },
  ]);
  expect((await query('blueberries'))[0]?.items[0]?.snippet).toContain('blueberries');
  expect(await query('#Café')).toEqual([]);
  expect((await search.query({ q: '#42', scope: 'channels' }, 'local-desktop')).groups).toEqual([]);
  expect((await search.query({ q: '#42' }, 'device:remote')).groups).toEqual([]);
});
it('L20 AC 36: invalid or hidden pull records never produce a route, including after a rebuild', async () => {
  const { pullDoc, repo, other, query, search, pulls } = fixture();
  pulls.clear();
  for (const n of ['0', '01', '-1', '1#2', '9007199254740992', '4/x'])
    pulls.set(repo + '#' + n, pullDoc);
  pulls.set(repo + '#3', { ...pullDoc, parentId: other });
  pulls.set(repo + '#5', { ...pullDoc, hidden: true });
  search.rebuild();
  expect(await query('blueberries')).toEqual([]);
});
it('L20 AC 36: a pull update moves the hit, revocation removes it and project deletion cascades only to its own pulls', async () => {
  const { repo, other, key, second, repos, pulls, pullDoc, publish, query } = fixture();
  pulls.set(key, { ...pullDoc, title: 'Update toolkit' });
  publish('pulls', key);
  expect((await query('toolkit'))[0]?.items).toMatchObject([{ entityId: key }]);
  repos.delete(repo);
  publish('repos', repo);
  expect(await query('toolkit')).toEqual([]);
  expect((await query('#42'))[0]?.items).toMatchObject([
    { entityId: second, href: '/code/' + other + '/pulls/42' },
  ]);
  pulls.delete(second);
  publish('pulls', second);
  expect(await query('#42')).toEqual([]);
});
it('L20 AC 36: changing the selected forge account hides stale text even with reused numbers and dates', async () => {
  const { pullDoc, key, query, pulls, publish } = fixture();
  expect((await query('blueberries'))[0]?.total).toBe(2);
  pulls.set(key, { ...pullDoc, body: 'Revised on a second account' });
  expect((await query('blueberries'))[0]?.total).toBe(1);
  expect(await query('revised')).toEqual([]);
  publish('pulls', null);
  expect((await query('revised'))[0]?.items).toMatchObject([{ entityId: key }]);
  pulls.clear();
  publish('pulls', null);
  expect(await query('#42')).toEqual([]);
});
it('L20 AC 36 / L25 §2.1: repository projections contain display names and current branches only', () => {
  const { t } = fixture(),
    id = t.ids.next('rep');
  const source = projectSearch(t.db);
  expect(source.document(id)).toBeNull();
  t.db.write(({ conn }) => {
    conn
      .prepare(
        "insert into repos(id,path,name,owner,object_format,default_branch,created_at,updated_at) values(?, '/private/local', 'example','team','sha1','main',0,0)",
      )
      .run(id);
    conn
      .prepare(
        "insert into worktrees(id,repo_id,name,path,branch,base_branch,origin_kind,is_primary,state,created_at,updated_at) values(?,?, 'primary','/private/local','feature/one','main','primary',1,'ready',0,0)",
      )
      .run(t.ids.next('wtr'), id);
  });
  expect([...source.entityIds()]).toEqual([id]);
  expect(source.document(id)).toEqual({
    title: 'team/example',
    keywords: 'feature/one',
    body: '',
    hidden: false,
    parentId: null,
    updatedAt: 0,
  });
});

it('L25 AC 1: #412 finds its pull request first', async () => {
  const { query, publish, pulls, pullDoc, repo } = fixture();
  pulls.set(`${repo}#41`, { ...pullDoc, title: '#412 follow-up', keywords: '#41' });
  pulls.set(`${repo}#412`, { ...pullDoc, title: 'Fix the login', keywords: '#412' });
  publish('pulls', `${repo}#41`);
  publish('pulls', `${repo}#412`);
  expect((await query('#412')).flatMap((group) => group.items)[0]).toMatchObject({
    entityId: `${repo}#412`,
  });
});
