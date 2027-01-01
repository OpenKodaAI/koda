import { expect, it, vi } from 'vitest';
import { fixture, github } from './fixture';
const user = { id: 12, login: 'a-user', name: 'A', untrusted: 'ignored' };
it('L16 AC 10 and AC 29: device identity and API permissions come only from GitHub', async () => {
  const { native, requests, policies } = fixture([
    Response.json(user, { headers: { 'x-oauth-scopes': 'read:org, repo' } }),
    Response.json(user),
  ]);
  expect(await native.identity(github)).toEqual({
    externalId: '12',
    name: 'A',
    handle: 'a-user',
    scopes: ['read:org', 'repo'],
  });
  expect((await native.probeApi({ ...github, methodIndex: 2 })).scopes).toEqual([]);
  expect(requests[0]).toMatchObject({
    url: 'https://api.github.com/user',
    method: 'GET',
    redirect: 'manual',
  });
  expect(requests[0]?.headers.get('authorization')).toBe('Bearer synthetic-token');
  expect(policies[0]).toEqual({ kind: 'integration', origins: ['https://api.github.com'] });
});
it('L16 AC 11: obtains CLI credentials per call for the exact instance', async () => {
  const cliToken = vi
    .fn()
    .mockResolvedValueOnce('first-fixture')
    .mockResolvedValueOnce('second-fixture');
  const { native, requests, policies } = fixture([Response.json(user), Response.json(user)], {
    cliToken,
  });
  const ctx = {
    ...github,
    token: undefined,
    methodIndex: 0,
    configuredOrigin: 'https://code.example:8443',
  };
  await native.test(ctx);
  await native.test(ctx);
  expect(cliToken).toHaveBeenCalledWith('gh', 'code.example:8443', expect.any(AbortSignal));
  expect(requests.map((r) => r.headers.get('authorization'))).toEqual([
    'Bearer first-fixture',
    'Bearer second-fixture',
  ]);
  expect(requests[0]?.url).toBe('https://code.example:8443/api/v3/user');
  expect(policies[0]).toMatchObject({
    configuredOrigin: ctx.configuredOrigin,
    origins: [ctx.configuredOrigin],
  });
  expect(await native.revoke(ctx)).toBe('cli');
});
it('L16 AC 27: binds GitLab PAT and OAuth separately to the selected host', async () => {
  const gitlab = { ...github, integrationId: 'gitlab' };
  const data = { id: 3, username: 'bee' };
  const { native, requests } = fixture([
    Response.json(data),
    Response.json({ user_id: 3, active: true, revoked: false }),
    Response.json(data),
  ]);
  expect((await native.identity({ ...gitlab, methodIndex: 2 })).externalId).toBe('3');
  await native.identity({ ...gitlab, configuredOrigin: 'https://forge.example' });
  expect(requests[0]?.url).toBe('https://gitlab.com/api/v4/user');
  expect(requests[0]?.headers.get('private-token')).toBe(github.token);
  expect(requests[2]?.url).toBe('https://forge.example/api/v4/user');
  expect(requests[2]?.headers.get('authorization')).toBe('Bearer synthetic-token');
});
it('L16 AC 27: refuses cross-origin redirects, malformed and reflected values, and raw transport errors', async () => {
  const { native, requests } = fixture([
    Response.redirect('https://elsewhere.invalid'),
    Response.json({ id: 1 }),
    Response.json({ ...user, name: github.token }),
    new Response(github.token, { status: 401 }),
  ]);
  for (const code of [
    'integrations.host_not_allowed',
    'integrations.api_credential_invalid',
    'integrations.api_credential_invalid',
    'integrations.account_expired',
  ]) {
    await expect(native.identity(github)).rejects.toMatchObject({ code });
  }
  expect(requests).toHaveLength(4);
  const failed = fixture([], {
    transport: {
      async send() {
        throw new Error(github.token);
      },
    },
  });
  await expect(failed.native.identity(github)).rejects.toMatchObject({
    code: 'net.unreachable',
    detail: undefined,
  });
});
it('L16 AC 27: rejects invalid hosts and MCP credentials before dispatch', async () => {
  const { native, requests } = fixture([]);
  for (const configuredOrigin of [
    'https://forge.example/path',
    'https://a@forge.example',
    'http://forge.example',
    'https://forge.example?a',
  ]) {
    await expect(native.test({ ...github, configuredOrigin })).rejects.toMatchObject({
      code: 'integrations.host_not_allowed',
    });
  }
  await expect(
    native.identity({ ...github, integrationId: 'vercel', methodIndex: 0 }),
  ).rejects.toMatchObject({ code: 'integrations.method_unavailable' });
  native.close();
  await expect(native.test(github)).rejects.toMatchObject({ code: 'rpc.cancelled' });
  expect(requests).toHaveLength(0);
});

it('L16 AC 27: binds Bitbucket API tokens to account email and OAuth to bearer', async () => {
  const ctx = { ...github, integrationId: 'bitbucket' };
  const data = { uuid: '{uuid}', display_name: 'Example' };
  const { native, requests } = fixture([Response.json(data), Response.json(data)]);
  await native.identity(ctx);
  await native.identity({ ...ctx, methodIndex: 2, fields: { email: 'test@example.invalid' } });
  expect(requests[0]?.url).toBe('https://api.bitbucket.org/2.0/user');
  expect(requests[0]?.headers.get('authorization')).toBe('Bearer synthetic-token');
  expect(requests[1]?.headers.get('authorization')).toBe(
    'Basic ' + Buffer.from('test@example.invalid:synthetic-token').toString('base64'),
  );
  await expect(native.identity({ ...ctx, methodIndex: 2 })).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
});
it('L16 AC 27: retries at most three 429 responses and honors Retry-After', async () => {
  const { native, clock, requests } = fixture(
    Array.from(
      { length: 4 },
      () => new Response(null, { status: 429, headers: { 'Retry-After': '1' } }),
    ),
  );
  const promise = native.identity(github);
  for (let i = 1; i <= 3; i++) {
    await vi.waitFor(() => expect(requests).toHaveLength(i));
    clock.advance(999);
    expect(requests).toHaveLength(i);
    clock.advance(1);
  }
  await expect(promise).rejects.toMatchObject({ code: 'rpc.rate_limited' });
  expect(requests).toHaveLength(4);
});
it('L16 AC 10: uses the primary address when the public profile has neither email nor name', async () => {
  const { requests, native } = fixture([
    Response.json({ ...user, name: null, email: null }),
    Response.json([{ email: 'address@example.invalid', primary: true }]),
  ]);
  expect((await native.identity(github)).name).toBe('address@example.invalid');
  expect(requests[1]?.url).toBe('https://api.github.com/user/emails');
});
