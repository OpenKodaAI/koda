import { expect, it } from 'vitest';
import { fixture, github } from './fixture';
const repo = { owner: 'a', repo: 'r' };
const pull = { ...repo, pull_number: 3 };
const item = { number: 3, title: 'title', state: 'open' };
const gitlab = { ...github, integrationId: 'gitlab' };
const project = { project: 6 };
const mr = { ...project, iid: 3 };
const sha = 'e'.repeat(40);
const cases: [typeof github, string, object, unknown, string, string, object?][] = [
  [
    github,
    'list_repositories',
    {},
    [{ id: 1, full_name: 'a/r', private: true }],
    'GET',
    '/user/repos',
  ],
  [github, 'list_pull_requests', repo, [item], 'GET', '/repos/a/r/pulls'],
  [
    github,
    'get_diff',
    pull,
    [{ filename: 'a', status: 'modified', patch: 'text' }],
    'GET',
    '/repos/a/r/pulls/3/files',
  ],
  [
    github,
    'get_file',
    { ...repo, path: 'a', ref: 'main' },
    { content: 'QQ==', encoding: 'base64' },
    'GET',
    '/repos/a/r/contents/a?ref=main',
  ],
  [
    github,
    'list_workflows',
    repo,
    { workflows: [{ id: 5, name: 'run', state: 'active' }] },
    'GET',
    '/repos/a/r/actions/workflows',
  ],
  [
    github,
    'update_pull_request',
    { ...pull, title: 'title' },
    item,
    'PATCH',
    '/repos/a/r/pulls/3',
    { title: 'title' },
  ],
  [
    github,
    'review_pull_request',
    { ...pull, event: 'APPROVE', body: 'ok', commit_id: sha },
    { id: 1, state: 'APPROVED', commit_id: sha },
    'POST',
    '/repos/a/r/pulls/3/reviews',
    { event: 'APPROVE', body: 'ok', commit_id: sha },
  ],
  [
    github,
    'add_label',
    { ...repo, issue_number: 3, labels: ['tag'] },
    [{ name: 'tag' }],
    'POST',
    '/repos/a/r/issues/3/labels',
    { labels: ['tag'] },
  ],
  [github, 'rerun_workflow', { ...repo, run_id: 3 }, {}, 'POST', '/repos/a/r/actions/runs/3/rerun'],
  [
    gitlab,
    'list_repositories',
    {},
    [{ id: 1, path_with_namespace: 'a/b' }],
    'GET',
    '/projects?membership=true',
  ],
  [gitlab, 'list_issues', project, [], 'GET', '/projects/6/issues'],
  [
    gitlab,
    'get_diff',
    mr,
    [{ new_path: 'f', diff: 'text' }],
    'GET',
    '/projects/6/merge_requests/3/diffs',
  ],
  [gitlab, 'list_pipelines', project, [], 'GET', '/projects/6/pipelines'],
  [
    gitlab,
    'update_merge_request',
    { ...mr, title: 'title' },
    { ...item, iid: 3 },
    'PUT',
    '/projects/6/merge_requests/3',
    { title: 'title' },
  ],
  [
    gitlab,
    'review_merge_request',
    { ...mr, sha, action: 'approve' },
    { approved: true },
    'POST',
    '/projects/6/merge_requests/3/approve',
    { sha },
  ],
  [
    gitlab,
    'rerun_pipeline',
    { ...project, pipeline: 2 },
    { id: 2, status: 'pending' },
    'POST',
    '/projects/6/pipelines/2/retry',
    {},
  ],
];
it.each(cases)(
  'L16 AC 27: forge fixture %# dispatches one exact request',
  async (ctx, name, args, response, method, path, body) => {
    const approval = name === 'review_merge_request';
    const { native, requests } = fixture([
      ...(approval ? [Response.json({ id: 6, repository_object_format: 'sha1' })] : []),
      ...(approval
        ? [
            Response.json({ id: 1, username: 'actor' }),
            Response.json({ iid: 3, author: { id: 2 }, sha }),
          ]
        : []),
      ...(name === 'review_pull_request'
        ? [
            Response.json({ id: 1, login: 'actor' }),
            Response.json({ number: 3, user: { id: 2 }, head: { sha } }),
          ]
        : []),
      Response.json(response),
    ]);
    const result = await native.execute(ctx, name, args);
    const root =
      ctx.integrationId === 'github' ? 'https://api.github.com' : 'https://gitlab.com/api/v4';
    if (approval)
      expect(requests.shift()).toMatchObject({ url: root + '/projects/6', method: 'GET' });
    if (approval || name === 'review_pull_request') {
      expect(requests.shift()).toMatchObject({ method: 'GET', url: root + '/user' });
      expect(requests.shift()).toMatchObject({
        method: 'GET',
        url: root + (approval ? '/projects/6/merge_requests/3' : '/repos/a/r/pulls/3'),
      });
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: root + path, method });
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer synthetic-token');
    if (body) expect(await requests[0]?.json()).toEqual(body);
    expect(result.data).toBeDefined();
  },
);
