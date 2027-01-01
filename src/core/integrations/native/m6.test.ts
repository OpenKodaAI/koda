import { expect, it } from 'vitest';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { fixture, github } from './fixture';
import { createIntegrationCatalogue } from '../catalogue';
it.each([
  'gmail',
  'google-calendar',
  'google-drive',
  'youtube',
  'dropbox',
  'zoom',
  'microsoft',
  'trello',
  'shopify',
  'vercel',
  'intercom',
  'bitbucket',
])('L16 AC 27 validates %s definitions before opening transport', async (id) => {
  const { native, requests } = fixture([]);
  const definitions = native.definitions(id);
  expect(definitions.map(({ name }) => name)).toEqual(
    createIntegrationCatalogue()
      .get(id)
      .native?.tools.map((t) => t.name),
  );
  for (const { name, input } of definitions) {
    expect(z.toJSONSchema(input, { io: 'input' }).type).toBe('object');
    await expect(
      native.execute({ ...github, integrationId: id }, name, { bogus: true }),
    ).rejects.toMatchObject({ code: 'tool.invalid_input' });
  }
  expect(requests).toEqual([]);
});
const ctx = { ...github, integrationId: 'gitlab' };
it.each(['sha1', 'sha256'])('L16 AC 18/27 binds GitLab approval to %s', async (format) => {
  const sha = '1'.repeat(format === 'sha1' ? 40 : 64);
  const meta = { id: 4, repository_object_format: format };
  const { native, requests } = fixture([
    Response.json(meta),
    Response.json(meta),
    Response.json({ id: 1, username: 'actor' }),
    Response.json({ iid: 2, author: { id: 2 }, sha }),
    Response.json({ approved: true }),
  ]);
  const args = { project: 4, iid: 2, action: 'approve' };

  await expect(
    native.execute(ctx, 'review_merge_request', { ...args, sha: '2'.repeat(104 - sha.length) }),
  ).rejects.toMatchObject({ code: 'forge.object_format_mismatch' });
  await native.execute(ctx, 'review_merge_request', { ...args, sha });
  expect(requests.map((r) => r.method)).toEqual(['GET', 'GET', 'GET', 'GET', 'POST']);
  expect(await requests[4]?.json()).toEqual({ sha });
});
it('L16 AC 27 rejects cross-account delivery and stale GitLab format metadata', async () => {
  const { native, requests } = fixture([
    Response.json({ id: 5, repository_object_format: 'sha256' }),
  ]);
  await expect(
    native.execute(ctx, 'review_merge_request', {
      project: 4,
      iid: 3,
      sha: 'f'.repeat(64),
      action: 'approve',
    }),
  ).rejects.toBeDefined();
  expect(requests.map((r) => r.method)).toEqual(['GET']);
});
it('L16 AC 18 exposes a validated GitLab push only with a dispatcher', async () => {
  const args = { project: 4, branch: 'topic', sha: 'a'.repeat(64), repoId: 'repo_demo' };
  const { native } = fixture([Response.json({ id: 4, repository_object_format: 'sha256' })], {
    pushBranch: async (input) => {
      expect(input).toMatchObject({
        ...args,
        origin: 'https://gitlab.com',
        accountId: ctx.accountId,
      });
    },
  });
  expect((await native.execute(ctx, 'push_branch', args)).data).toEqual({ sha: args.sha });
});

const env = { teamId: 'team', projectId: 'app', key: 'FEATURE', target: 'preview' };
const environment = { ...github, integrationId: 'vercel' };

it('L16 AC 27: only the new Vercel answer crosses the approved boundary once', async () => {
  const { native, requests, clock } = fixture([
    Response.json({}, { status: 429, headers: { 'retry-after': '0' } }),
    Response.json({ created: { key: env.key } }),
  ]);
  const context = {
    ...environment,
    environmentValue: async () => {
      clock.advance(45_000);
      return 'fixture';
    },
  };
  await expect(native.execute(context, 'set_env', env)).rejects.toMatchObject({
    code: 'rpc.rate_limited',
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe('https://api.vercel.com/v10/projects/app/env?teamId=team');
  expect(requests[0]?.method).toBe('POST');
});

it('L16 AC 27: refuses a revoked grant, a provider token and a reference before sending', async () => {
  const { native, requests } = fixture([]);
  let live = true;
  const context = {
    ...environment,
    guard: () => {
      if (!live) throw new KodaError('guardrail.denied');
    },
  };
  for (const value of [github.token, 'secret://unavailable']) {
    await expect(
      native.execute({ ...context, environmentValue: async () => value }, 'set_env', env),
    ).rejects.toMatchObject({ code: 'integrations.api_credential_invalid' });
  }
  await expect(
    native.execute(
      {
        ...context,
        environmentValue: async () => {
          live = false;
          return 'fixture';
        },
      },
      'set_env',
      env,
    ),
  ).rejects.toMatchObject({ code: 'guardrail.denied' });
  expect(requests).toHaveLength(0);
});

it('L16 AC 27: discards the Vercel response body on an uncertain write', async () => {
  const { native, requests } = fixture([
    Response.json({ created: { key: 'other' }, value: 'fixture' }),
  ]);
  const call = native.execute(
    { ...environment, environmentValue: async () => 'fixture' },
    'set_env',
    env,
  );
  await expect(call).rejects.toMatchObject({ code: 'run.outcome_unknown' });
  expect(requests).toHaveLength(1);
});

it('L16 AC 18, 27: an enabled GitLab push requires the current invocation and carries the verified project path', async () => {
  const args = { project: 4, branch: 'topic', sha: 'a'.repeat(64), repoId: 'repo_demo' };
  const meta = { id: 4, repository_object_format: 'sha256', path_with_namespace: 'team/app' };
  const { native, requests } = fixture(
    [Response.json(meta), Response.json({ name: args.branch, protected: false, can_push: true })],
    { scopedPush: true },
  );
  expect(native.definitions('gitlab').find((d) => d.name === 'push_branch')?.classes).toContain(
    'publish',
  );
  await expect(native.execute(ctx, 'push_branch', args)).rejects.toMatchObject({
    code: 'tool.not_found',
  });
  expect(requests).toHaveLength(0);
  let sent = false;
  await expect(
    native.execute(
      {
        ...ctx,
        pushBranch: async (input) => {
          expect(input).toMatchObject({
            ...args,
            projectPath: 'team/app',
            origin: 'https://gitlab.com',
            accountId: ctx.accountId,
          });
          await input.verifyBranch();
          sent = true;
        },
      },
      'push_branch',
      args,
    ),
  ).resolves.toEqual({ data: { sha: args.sha } });
  expect(sent).toBe(true);
  expect(requests.at(-1)?.url).toBe(
    'https://gitlab.com/api/v4/projects/4/repository/branches/topic',
  );
});

it('L16 AC 27: restores the transport deadline after waiting for a deployment answer', async () => {
  const { native, clock } = fixture([], {
    transport: {
      send: async (request) => {
        clock.advance(30_000);
        if (request.signal.aborted) throw new Error('fixture');
        return Response.json({ created: { key: env.key } });
      },
    },
  });
  await expect(
    native.execute(
      {
        ...environment,
        environmentValue: async () => {
          clock.advance(45_000);
          return 'fixture';
        },
      },
      'set_env',
      env,
    ),
  ).rejects.toMatchObject({ code: 'run.outcome_unknown' });
});
