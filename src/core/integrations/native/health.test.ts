import { expect, it, vi } from 'vitest';
import { fixture, github } from './fixture';
it('L16 AC 37: account health differentiates SSO, token rejection and permission errors', async () => {
  const { native, requests } = fixture([
    new Response(null, { status: 401 }),
    new Response(null, {
      status: 403,
      headers: {
        'X-GitHub-SSO':
          'required; url=https://github.com/orgs/example/sso?authorization_request=synthetic-token',
      },
    }),
    new Response(null, { status: 403 }),
    Response.json({ id: 1, login: 'me' }),
  ]);
  for (const reason of ['token_rejected', 'sso_required']) {
    const error = await native.test(github).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'integrations.account_expired',
      messageRef: { params: { reason } },
    });
    expect(JSON.stringify(error)).not.toContain(github.token);
  }
  await expect(native.test(github)).rejects.toMatchObject({ code: 'integrations.scope_missing' });
  await native.test(github);
  expect(requests).toHaveLength(4);
});
it('L16 AC 11 and AC 37: CLI logout does not silently reuse an unrelated supplied token', async () => {
  const { native, requests } = fixture([], {
    cliToken: async () => {
      throw new Error(github.token);
    },
  });
  await expect(native.test({ ...github, methodIndex: 0 })).rejects.toMatchObject({
    code: 'integrations.account_expired',
    messageRef: { params: { reason: 'cli_logged_out' } },
  });
  expect(requests).toHaveLength(0);
});
it('L16 AC 37: timeout aborts the guarded request and suppresses error detail', async () => {
  const { native, clock } = fixture([], {
    transport: {
      send(request) {
        return new Promise<Response>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(new Error(github.token)), {
            once: true,
          });
          clock.advance(30000);
        });
      },
    },
  });
  await expect(native.test(github)).rejects.toMatchObject({
    code: 'net.timeout',
    detail: undefined,
  });
});
it('L16 AC 37: only an explicit GitLab blocked state marks suspension', async () => {
  const { native } = fixture([Response.json({ id: 3, username: 'user', state: 'blocked' })]);
  await expect(native.test({ ...github, integrationId: 'gitlab' })).rejects.toMatchObject({
    code: 'integrations.account_expired',
    messageRef: { params: { reason: 'suspended' } },
  });
});

it('L16 AC 37: closing while a rate limit is pending cancels retries', async () => {
  const { native, clock, requests } = fixture([
    new Response(null, { status: 429, headers: { 'Retry-After': '5' } }),
  ]);
  const pending = native.test(github);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  native.close();
  await expect(pending).rejects.toMatchObject({ code: 'rpc.cancelled' });
  clock.advance(10000);
  expect(requests).toHaveLength(1);
});
it('L16 AC 37: honoring a Retry-After beyond the operation budget means no retry', async () => {
  const { native, requests } = fixture([
    new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
  ]);
  await expect(native.test(github)).rejects.toMatchObject({ code: 'rpc.rate_limited' });
  expect(requests).toHaveLength(1);
});
