import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, caller, setup, sha } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);

const request = (iid: number) => ({
  iid,
  title: 'topic',
  state: 'opened',
  author: { username: 'alice' },
  sha,
  source_branch: 'topic',
  target_branch: 'main',
  source_project_id: 1,
  target_project_id: 1,
  created_at: at,
  updated_at: at,
});
/** Two pages of merge requests. `next` changes the URL of the second one. */
function gitlab(next: (url: URL) => string, headers: Record<string, string> = {}) {
  const f = fixture((r, path) => {
    if (!path.endsWith('/merge_requests'))
      return Response.json({ path_with_namespace: 'org/project' });
    const url = new URL(r.url);
    if (url.searchParams.get('page') === '2') return Response.json([request(1)]);
    url.searchParams.set('page', '2');
    return Response.json([request(2)], {
      headers: { link: '<' + next(url) + '>; rel="next"', ...headers },
    });
  }, 'gitlab');
  return { f, list: () => f.service.listPulls(f.list, caller) };
}
const numbers = [{ number: 2 }, { number: 1 }];

it('L20 AC 11 / R4075: a next page that repeats declared parameters is followed', async () => {
  const { list } = gitlab((url) => {
    url.searchParams.set('id', 'org/project');
    url.searchParams.set('with_labels_details', 'false');
    return url.href;
  });
  expect(await list()).toMatchObject({ items: numbers });
});
it('L20 AC 11 / R4075: GitLab pages follow the documented page number before any link', async () => {
  const { f, list } = gitlab(() => 'https://elsewhere.example/merge_requests', {
    'x-next-page': '2',
  });
  expect(await list()).toMatchObject({ items: numbers });
  expect(f.send.mock.calls.every(([r]) => new URL(r.url).host === 'gitlab.com')).toBe(true);
});
it('L20 AC 11 / R4075: a next page on another host, path, account or query is refused', async () => {
  const hostile: ((url: URL) => string)[] = [
    (url) => url.href.replace('gitlab.com', 'gitlab.example'),
    (url) => url.href.replace('https:', 'http:'),
    (url) => url.href.replace('org%2Fproject', 'org%2Fother'),
    (url) => url.href.replace('https://', 'https://user:pass@'),
    (url) => {
      url.searchParams.set('state', 'closed');
      return url.href;
    },
    (url) => {
      url.searchParams.delete('state');
      return url.href;
    },
    (url) => {
      url.searchParams.append('state', 'closed');
      return url.href;
    },
  ];
  for (const change of hostile) {
    const { f, list } = gitlab(change);
    await expect(list()).rejects.toMatchObject({ code: 'integrations.host_not_allowed' });
    expect(f.send.mock.calls.filter(([r]) => r.url.includes('merge_requests'))).toHaveLength(1);
  }
});
it('L20 §5.12 / R4078: Bitbucket lists stay within the page size that pull requests accept', async () => {
  const item = (id: number) => ({
    id,
    state: 'OPEN',
    title: 'topic',
    description: '',
    author: { nickname: 'alice' },
    source: { branch: { name: 'topic' }, commit: { hash: sha }, repository: { uuid: 'repo' } },
    destination: { branch: { name: 'main' }, repository: { uuid: 'repo' } },
    created_on: at,
    updated_on: at,
  });
  const items = Array.from({ length: 120 }, (_, i) => item(120 - i));
  const f = fixture((r) => {
    const url = new URL(r.url);
    const size = Number(url.searchParams.get('pagelen'));
    // What Bitbucket answers `/pullrequests` for more than 50 entries for each page.
    if (size > 50)
      return Response.json(
        { type: 'error', error: { message: 'Invalid pagelen' } },
        { status: 400 },
      );
    const page = Number(url.searchParams.get('page') ?? 1);
    url.searchParams.set('page', String(page + 1));
    const next = page * size < items.length ? { next: url.href } : {};
    return Response.json({ values: items.slice((page - 1) * size, page * size), ...next });
  }, 'bitbucket');
  const list = await f.service.listPulls(f.list, caller);
  expect(list.items[0]?.number).toBe(120);
  expect(list.items.length).toBeGreaterThan(0);
});
