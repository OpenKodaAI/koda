import { it, expect } from 'vitest';
import { fixture, github } from './fixture';
it.each(['us', 'eu', 'au'])(
  'L16 AC 27: Intercom %s stays in-region for profile, search and replies',
  async (region) => {
    const ctx = { ...github, integrationId: 'intercom', region, methodIndex: 1 };
    const { native, requests, policies } = fixture([
      Response.json({ id: '1', name: 'A', email: 'a@b.example' }),
      Response.json({ conversations: [{ id: '3', state: 'open', extra: github.token }] }),
      Response.json({ id: '1', name: 'A' }),
      Response.json({ id: '3', conversation_parts: { conversation_parts: [{ id: '4' }] } }),
    ]);
    expect((await native.identity(ctx)).externalId).toBe('1');
    expect(await native.execute(ctx, 'search_conversations', { updatedAfter: 123 })).toEqual({
      data: [{ id: '3', state: 'open' }],
    });
    const result = await native.execute(ctx, 'reply', {
      conversation_id: '3',
      body: 'Hello',
    });
    expect(result.data).toEqual({ id: '3' });
    const root = 'https://api.' + (region === 'us' ? '' : region + '.') + 'intercom.io';
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ['GET', root + '/me'],
      ['POST', root + '/conversations/search'],
      ['GET', root + '/me'],
      ['POST', root + '/conversations/3/reply'],
    ]);
    for (const p of policies) expect(p).toEqual({ kind: 'integration', origins: [root] });
    expect(await requests[3]?.json()).toEqual({
      message_type: 'comment',
      type: 'admin',
      admin_id: '1',
      body: 'Hello',
    });
    expect(native.definitions('intercom').find((t) => t.name === 'reply')?.classes).toEqual([
      'write',
      'send',
    ]);
    await expect(native.identity({ ...ctx, region: 'elsewhere' })).rejects.toMatchObject({
      code: 'integrations.host_not_allowed',
    });
  },
);
it('L16 AC 27: Vercel token fallback projects deployments without environment values', async () => {
  const ctx = { ...github, integrationId: 'vercel' };
  const { native, requests } = fixture([
    Response.json({ user: { id: 'a', username: 'me' } }),
    Response.json({ deployments: [{ uid: 'd', name: 'app', state: 'READY', env: github.token }] }),
    Response.json({ id: 'next' }),
  ]);
  expect((await native.identity(ctx)).externalId).toBe('a');
  expect(await native.execute(ctx, 'list_deployments', { teamId: 'team_a' })).toEqual({
    data: [{ uid: 'd', name: 'app', state: 'READY' }],
  });
  expect(
    (await native.execute(ctx, 'redeploy', { teamId: 'team_a', deploymentId: 'd', name: 'app' }))
      .vendorItemId,
  ).toBe('next');
  expect(requests.map((r) => [r.method, r.url])).toEqual([
    ['GET', 'https://api.vercel.com/v2/user'],
    ['GET', 'https://api.vercel.com/v7/deployments?teamId=team_a'],
    ['POST', 'https://api.vercel.com/v13/deployments?teamId=team_a'],
  ]);
  expect(await requests[2]?.json()).toEqual({ deploymentId: 'd', name: 'app' });
});
it('L16 AC 27: Bitbucket reads and creates pull requests on a fixed repository path', async () => {
  const ctx = { ...github, integrationId: 'bitbucket' };
  const repo = { workspace: 'owner', repo: 'repo' };
  const pr = { id: 9, title: 'Example', state: 'OPEN' };
  const { native, requests } = fixture([
    Response.json({ values: [{ ...pr, extra: github.token }] }),
    Response.json(pr),
  ]);
  expect(await native.execute(ctx, 'list_pull_requests', repo)).toEqual({ data: [pr] });
  expect(
    (
      await native.execute(ctx, 'create_pull_request', {
        ...repo,
        title: 'Example',
        source: 'topic',
        destination: 'main',
      })
    ).vendorItemId,
  ).toBe('9');
  for (const r of requests)
    expect(r.url).toBe('https://api.bitbucket.org/2.0/repositories/owner/repo/pullrequests');
  expect(requests[1]?.method).toBe('POST');
  expect(await requests[1]?.json()).toEqual({
    title: 'Example',
    source: { branch: { name: 'topic' } },
    destination: { branch: { name: 'main' } },
  });
});
it('L16 AC 27 limits Vercel environment reads to names and binds a form to the write', async () => {
  const { native, requests } = fixture([
    Response.json({ envs: [{ key: 'MAIL', value: 'never' }] }),
    Response.json({ created: { key: 'MAIL', value: 'never' } }),
  ]);
  const ctx = { ...github, integrationId: 'vercel' };
  const args = { projectId: 'p', teamId: 't' };
  expect((await native.execute(ctx, 'list_env_names', args)).data).toEqual(['MAIL']);
  const input = {
    ...args,
    formId: 'sfm_01J0000000000000000000000A',
    target: 'preview',
    key: 'MAIL',
  };
  await expect(native.execute(ctx, 'set_env', { ...input, value: 'raw' })).rejects.toBeDefined();
  await native.execute(
    {
      ...ctx,
      environmentValue: async (bound) => {
        expect(bound).toMatchObject({
          ...input,
          accountId: ctx.accountId,
          origin: 'https://api.vercel.com',
        });
        return 'never';
      },
    },
    'set_env',
    input,
  );
  expect(requests).toHaveLength(2);
  expect(await requests[1]?.json()).toMatchObject({
    value: 'never',
    target: ['preview'],
    key: 'MAIL',
  });
});
it('L16 AC 27 prevents a stale Bitbucket approval and pins rerun target', async () => {
  const ctx = { ...github, integrationId: 'bitbucket' };
  const repo = { workspace: 'work', repo: 'project' };
  const sha = 'a'.repeat(40);
  const { native, requests } = fixture([
    Response.json({ uuid: 'user', display_name: 'A' }),
    Response.json({ id: 3, author: { uuid: 'b' }, source: { commit: { hash: 'b'.repeat(40) } } }),
    Response.json({ uuid: 'pipeline', target: { commit: { hash: sha } } }),
  ]);
  await expect(
    native.execute(ctx, 'review_pull_request', {
      ...repo,
      issueId: 3,
      action: 'approve',
      sha,
      acceptRace: true,
    }),
  ).rejects.toMatchObject({ code: 'forge.head_changed' });
  await native.execute(ctx, 'rerun_pipeline', { ...repo, sha });
  expect(requests.map((r) => r.method)).toEqual(['GET', 'GET', 'POST']);
  expect(await requests[2]?.json()).toEqual({
    target: { type: 'pipeline_commit_target', commit: { type: 'commit', hash: sha } },
  });
});
it('L16 AC 27 keeps pagination within the active team and region', async () => {
  const { native, requests } = fixture([
    Response.json({ deployments: [{ uid: 'a', name: 'one' }], pagination: { next: 21 } }),
    Response.json({ deployments: [] }),
    Response.json({ conversations: [], pages: { next: { starting_after: 'opaque' } } }),
    Response.json({ conversations: [{ id: 'i', state: 'open' }] }),
  ]);
  expect(
    (
      await native.execute({ ...github, integrationId: 'vercel' }, 'list_deployments', {
        teamId: 'team',
      })
    ).data,
  ).toEqual([{ uid: 'a', name: 'one' }]);
  expect(requests[1]?.url).toBe('https://api.vercel.com/v7/deployments?teamId=team&until=21');
  expect(
    (
      await native.execute(
        { ...github, integrationId: 'intercom', region: 'eu' },
        'search_conversations',
        { updatedAfter: 5 },
      )
    ).data,
  ).toEqual([{ id: 'i', state: 'open' }]);
  expect(await requests[3]?.json()).toMatchObject({ pagination: { starting_after: 'opaque' } });
});
it('L16 AC 27 rejects Bitbucket pagination crossing a workspace', async () => {
  const { native, requests } = fixture([
    Response.json({ values: [], next: 'https://api.bitbucket.org/2.0/repositories/other?page=2' }),
  ]);
  await expect(
    native.execute({ ...github, integrationId: 'bitbucket' }, 'list_repositories', {
      workspace: 'team',
    }),
  ).rejects.toMatchObject({ code: 'integrations.host_not_allowed' });
  expect(requests).toHaveLength(1);
});
