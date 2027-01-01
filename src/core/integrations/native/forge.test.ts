import { expect, it } from 'vitest';
import { fixture, github } from './fixture';
import { createIntegrationCatalogue } from '../catalogue';
const repo = { owner: 'octo', repo: 'hello' };
const gitlab = { ...github, integrationId: 'gitlab' };
it('L16 AC 27: exposes exact implemented catalogue scopes, inputs and classes', () => {
  const { native } = fixture([]);
  for (const id of ['github', 'gitlab']) {
    const tools = createIntegrationCatalogue()
      .get(id)
      .native?.tools.filter((t) => t.name !== 'push_branch');
    expect(
      native.definitions(id).map(({ name, scope, classes }) => ({ name, scope, classes })),
    ).toEqual(tools);
  }
});
it('L16 AC 27: rejects path escapes, arbitrary APIs and wrong-tool arguments before CLI invocation', async () => {
  const { native, requests } = fixture([]);
  for (const args of [
    { ...repo, owner: '..' },
    { ...repo, url: 'https://example.invalid' },
    { ...repo, repo: 'hello?foo' },
  ]) {
    await expect(
      native.execute({ ...github, methodIndex: 0 }, 'list_issues', args),
    ).rejects.toMatchObject({ code: 'tool.invalid_input' });
  }
  await expect(native.execute(github, '__proto__', {})).rejects.toMatchObject({
    code: 'tool.not_found',
  });
  expect(requests).toEqual([]);
});
it('L16 AC 27: GitHub read and issue comment use exact methods and trim extra fields', async () => {
  const data = { number: 9, title: 'test', state: 'open' };
  const { native, requests } = fixture([
    Response.json([{ ...data, extra: github.token }]),
    Response.json({ id: 12, body: 'extra' }),
  ]);
  expect(await native.execute(github, 'list_issues', repo)).toEqual({ data: [data] });
  expect(
    await native.execute(github, 'comment_issue', { ...repo, issue_number: 9, body: 'hi' }),
  ).toEqual({ data: { id: '12' }, vendorItemId: '12' });
  expect(requests[0]).toMatchObject({
    method: 'GET',
    url: 'https://api.github.com/repos/octo/hello/issues',
  });
  expect(requests[1]).toMatchObject({
    method: 'POST',
    url: 'https://api.github.com/repos/octo/hello/issues/9/comments',
  });
  expect(await requests[1]?.json()).toEqual({ body: 'hi' });
});
it('L16 AC 27: GitLab listed MRs and submitted changes use the instance and map request fields', async () => {
  const data = { iid: 9, title: 'test', state: 'opened' };
  const { native, requests } = fixture([
    Response.json([{ ...data, extra: github.token }]),
    Response.json(data),
  ]);
  expect(await native.execute(gitlab, 'list_merge_requests', { project: 2 })).toEqual({
    data: [data],
  });
  expect(
    await native.execute(gitlab, 'create_merge_request', {
      project: 2,
      title: 'test',
      source: 'a',
      target: 'b',
    }),
  ).toEqual({ data, vendorItemId: '9' });
  expect(requests[0]).toMatchObject({
    method: 'GET',
    url: 'https://gitlab.com/api/v4/projects/2/merge_requests',
  });
  expect(requests[1]).toMatchObject({
    method: 'POST',
    url: 'https://gitlab.com/api/v4/projects/2/merge_requests',
  });
  expect(await requests[1]?.json()).toEqual({
    title: 'test',
    source_branch: 'a',
    target_branch: 'b',
  });
});
it('L16 AC 27: GitHub creates and merges a pull request against the supplied SHA', async () => {
  const { native, requests } = fixture([
    Response.json({ number: 2, title: 'title', state: 'open' }),
    Response.json({ merged: true, sha: 'v' }),
  ]);
  expect(
    (
      await native.execute(github, 'create_pull_request', {
        ...repo,
        head: 'topic',
        base: 'main',
        title: 'title',
      })
    ).vendorItemId,
  ).toBe('2');
  const sha = 'b'.repeat(40);
  await native.execute(github, 'merge_pull_request', { ...repo, sha, pull_number: 2 });
  expect(requests[0]?.url).toBe('https://api.github.com/repos/octo/hello/pulls');
  expect(await requests[0]?.json()).toEqual({ head: 'topic', base: 'main', title: 'title' });
  expect(requests[1]?.method).toBe('PUT');
  expect(await requests[1]?.json()).toEqual({ sha });
});
it('L16 AC 27: GitLab file paths stay encoded and comment IDs are trimmed', async () => {
  const { native, requests } = fixture([
    Response.json({ content: 'QQ==', encoding: 'base64' }),
    Response.json({ id: 93, private: 'drop' }),
  ]);
  await native.execute(gitlab, 'get_file', { project: 2, path: 'lib/a.ts', ref: 'main' });
  expect(requests[0]?.url).toBe(
    'https://gitlab.com/api/v4/projects/2/repository/files/lib%2Fa.ts?ref=main',
  );
  expect(
    (await native.execute(gitlab, 'comment_issue', { project: 2, iid: 26, body: 'foo' }))
      .vendorItemId,
  ).toBe('93');
  expect(requests[1]?.url).toBe('https://gitlab.com/api/v4/projects/2/issues/26/notes');
  expect(await requests[1]?.json()).toEqual({ body: 'foo' });
});
