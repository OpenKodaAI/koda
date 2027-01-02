import { it, expect, vi } from 'vitest';
import { f, caller } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, readFlow, run, add } from './fixture';
import { KodaError } from '../../kernel';
import { createIntegrationCatalogue } from '../catalogue';
import source from '../../../../resources/catalogue/integrations.json';
function setup(uri: string) {
  const { deps, accounts, identity } = fixture();
  const catalogue = structuredClone(source);
  const device = catalogue.entries
    .find((e) => e.id === 'github')
    ?.auth.find((a) => a.type === 'device');
  if (!device) throw new Error('device missing');
  Object.assign(device, { clientId: 'fixture-id' });
  deps.catalogue = createIntegrationCatalogue({ source: catalogue });
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        user_code: 'ABCD',
        device_code: 'fixture-only',
        verification_uri: uri,
        expires_in: 300,
        interval: 7,
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: 'slow_down' }, { status: 400 }))
    .mockResolvedValueOnce(
      Response.json({ access_token: 'fixture-device', token_type: 'bearer', scope: 'repo' }),
    );
  deps.net = { send, checkOAuth: async () => {} };
  vi.spyOn(f.deps.net, 'checkOAuth').mockResolvedValue(undefined);
  return { accounts, identity, send };
}
const input = { id: 'github', method: 'device', mode: { kind: 'new' } } as const;
it.each(['file:///tmp/x', 'javascript:example'])(
  'L16 AC 36: blocks the device verification URL %s',
  async (uri) => {
    const { accounts } = setup(uri);
    expect(await run(accounts, input)).toMatchObject({
      state: 'failed',
      error: { code: 'net.blocked_scheme' },
    });
    expect(f.browser).not.toHaveBeenCalled();
  },
);
it('L16 AC 10: device polling backs off by five seconds, probes via the staged grant and adopts the vault pair', async () => {
  const { accounts, send, identity } = setup('https://github.com/login/device');
  const {
    value: { flowId },
  } = await accounts.startConnect(input, caller);
  expect(await readFlow(accounts, flowId, 'awaiting-user')).toMatchObject({
    deviceCode: { userCode: 'ABCD' },
  });
  f.t.clock.advance(6999);
  expect(send).toHaveBeenCalledTimes(1);
  f.t.clock.advance(1);
  await new Promise((r) => setImmediate(r));
  expect(send).toHaveBeenCalledTimes(2);
  f.t.clock.advance(11999);
  await new Promise((r) => setImmediate(r));
  expect(send).toHaveBeenCalledTimes(2);
  f.t.clock.advance(1);
  const result = await readFlow(accounts, flowId);
  expect(result).toMatchObject({ state: 'completed' });
  expect(identity).toHaveBeenCalledWith(expect.objectContaining({ token: 'fixture-device' }));
  expect(
    f.t.db.conn
      .prepare(
        "SELECT count(*) FROM integration_accounts a JOIN mcp_oauth_grants g ON a.grant_id=g.id AND a.id=g.integration_account_id JOIN secrets s ON s.owner_id=g.id WHERE s.owner_kind='mcp'",
      )
      .pluck()
      .get(),
  ).toBeGreaterThan(0);
});
it('L16 AC 10: an explicitly supplied public client binds device endpoints and identity to the configured GitLab site', async () => {
  const { accounts, deps } = fixture();
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        user_code: 'ABC',
        device_code: 'fixture-only',
        verification_uri: 'https://forge.test/device',
        expires_in: 60,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ access_token: 'fixture-private', token_type: 'Bearer' }),
    );
  deps.net = { send, checkOAuth: async () => {} };
  vi.spyOn(f.deps.net, 'checkOAuth').mockResolvedValue(undefined);
  const {
    value: { flowId },
  } = await accounts.startConnect(
    {
      id: 'gitlab',
      method: 'device',
      mode: { kind: 'new' },
      input: { baseUrl: 'https://forge.test/', clientId: 'personal-app' },
    },
    caller,
  );
  expect(await readFlow(accounts, flowId, 'awaiting-user')).toMatchObject({
    state: 'awaiting-user',
  });
  expect(send.mock.calls[0]?.[0].url).toBe('https://forge.test/oauth/authorize_device');
  f.t.clock.advance(5000);
  const result = await readFlow(accounts, flowId);
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  expect(
    await accounts.getForgeCredential({
      accountId: result.accountId,
      host: 'gitlab.com',
      protocol: 'https',
    }),
  ).toBeNull();
  expect(
    await accounts.getForgeCredential({
      accountId: result.accountId,
      host: 'forge.test',
      protocol: 'https',
    }),
  ).toBe('fixture-private');
});
async function gitlab() {
  const { accounts, deps, identity } = fixture();
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        user_code: 'ABC',
        device_code: 'fixture-code',
        verification_uri: 'https://gitlab.com/verify',
        expires_in: 60,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        access_token: 'fixture-device',
        token_type: 'Bearer',
        refresh_token: 'fixture-refresh',
        expires_in: 7200,
      }),
    );
  deps.net = { send, checkOAuth: async () => {} };
  vi.spyOn(f.deps.net, 'checkOAuth').mockResolvedValue(undefined);
  const refresh = vi
    .spyOn(f.deps.net, 'send')
    .mockImplementation(async () =>
      Response.json({ access_token: 'fixture-rotated', token_type: 'Bearer', expires_in: 7200 }),
    );
  const {
    value: { flowId },
  } = await accounts.startConnect(
    { id: 'gitlab', method: 'device', mode: { kind: 'new' }, input: { clientId: 'public-app' } },
    caller,
  );
  await readFlow(accounts, flowId, 'awaiting-user');
  f.t.clock.advance(5000);
  const result = await readFlow(accounts, flowId);
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') throw new Error('fixture adoption failed');
  return { accounts, deps, refresh, identity, result };
}
it('L16 AC 10 and L16 AC 37: GitLab rotates once at 80 percent and rejects identity drift before reuse', async () => {
  const { accounts, identity, refresh, result } = await gitlab();
  f.t.clock.advance(5760000 - 1);
  await accounts.checkIdle();
  expect(refresh).not.toHaveBeenCalled();
  f.t.clock.advance(1);
  await accounts.checkIdle();
  expect(refresh).toHaveBeenCalledOnce();
  expect((await accounts.nativeContext(result.accountId)).token).toBe('fixture-rotated');
  identity.mockResolvedValueOnce({ externalId: 'other', name: 'Other', handle: 'other' });
  f.t.clock.advance(5760000);
  await accounts.checkIdle();
  expect(accounts.account('gitlab', result.accountId).status).toBe('expired');
  await expect(accounts.nativeContext(result.accountId)).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
});
it('L16 AC 36: an HTTPS verification link cannot reflect the private device code', async () => {
  const { accounts } = setup('https://github.com/login?code=fixture-only');
  const result = await run(accounts, input);
  expect(result).toMatchObject({ state: 'failed' });
  expect(JSON.stringify(result)).not.toContain('fixture-only');
});

it('L16 AC 10 and L16 AC 37: schedule GitLab rotation exactly at 80 percent across two grants', async () => {
  const { accounts, refresh, identity } = await gitlab();
  accounts.startHealth({ safeMode: false, vault: f.deps.secrets.vault });
  f.t.clock.advance(5760000 - 1);
  expect(refresh).not.toHaveBeenCalled();
  f.t.clock.advance(1);
  await Promise.all([accounts.checkIdle(), accounts.checkIdle()]);
  expect(refresh).toHaveBeenCalledOnce();
  expect(identity).toHaveBeenCalledTimes(2);
  f.t.clock.advance(5760000);
  await vi.waitFor(() => expect(identity).toHaveBeenCalledTimes(3));
  expect(refresh).toHaveBeenCalledTimes(2);
  await accounts.close();
});

it('L16 AC 10 and L16 AC 37: closing during header resolution prevents a late refresh', async () => {
  const { accounts, deps, refresh, identity } = await gitlab();
  let release: (headers: Headers) => void = () => {};
  const headers = vi.spyOn(deps.auth, 'headers').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  accounts.startHealth({ safeMode: false, vault: f.deps.secrets.vault });
  f.t.clock.advance(5760000);
  expect(headers).toHaveBeenCalledOnce();
  await accounts.close();
  release(new Headers());
  await new Promise((resolve) => setImmediate(resolve));
  expect(refresh).not.toHaveBeenCalled();
  expect(identity).toHaveBeenCalledOnce();
});

it('L16 AC 10 and L16 AC 37: an overdue rotation precedes overdue idle work and retries without a tight loop', async () => {
  const { accounts, deps, identity, refresh } = await gitlab();
  await add(accounts);
  f.t.clock.advance(6 * 3600000);
  const headers = vi.spyOn(deps.auth, 'headers').mockRejectedValueOnce(new Error('unavailable'));
  accounts.startHealth({ safeMode: false, vault: f.deps.secrets.vault });
  f.t.clock.advance(0);
  expect(headers).toHaveBeenCalledOnce();
  await new Promise((resolve) => setImmediate(resolve));
  expect(identity).toHaveBeenCalledTimes(2);
  f.t.clock.advance(0);
  await new Promise((resolve) => setImmediate(resolve));
  expect(identity).toHaveBeenCalledTimes(3);
  f.t.clock.advance(59999);
  expect(headers).toHaveBeenCalledOnce();
  f.t.clock.advance(1);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  await accounts.close();
});

function polled(...answers: (Response | KodaError)[]) {
  const all = setup('https://github.com/login/device');
  all.send.mockReset();
  const opening = {
    user_code: 'ABCD',
    device_code: 'fixture-only',
    verification_uri: 'https://github.com/login/device',
    verification_uri_complete: null,
    expires_in: '900',
    interval: null,
  };
  all.send.mockResolvedValueOnce(Response.json(opening));
  for (const answer of answers)
    if (answer instanceof KodaError) all.send.mockRejectedValueOnce(answer);
    else all.send.mockResolvedValueOnce(answer);
  async function start() {
    const { value } = await all.accounts.startConnect(input, caller);
    const waiting = await readFlow(all.accounts, value.flowId, 'awaiting-user');
    async function step(ms: number) {
      f.t.clock.advance(ms);
      await new Promise((done) => setImmediate(done));
    }
    return { ...value, waiting, step };
  }
  return { ...all, start };
}
const token = { access_token: 'fixture-device', token_type: 'bearer', scope: 'repo,read:org' };
it('L16 AC 53: a network that fails while the person approves the code ends nothing', async () => {
  const { accounts, start, send } = polled(
    new KodaError('net.timeout'),
    new Response('<html>', { status: 502 }),
    Response.json(token),
  );
  const { flowId, step, waiting } = await start();
  // The code lives fifteen minutes and the flow ten. The person sees the ten.
  const expiresAt = waiting?.state === 'awaiting-user' ? waiting.deviceCode?.expiresAt : undefined;
  expect(Date.parse(expiresAt ?? '')).toBe(f.t.clock.now() + 600_000);
  await step(5000);
  await step(10_000);
  await step(15_000);
  const done = await readFlow(accounts, flowId);
  expect(done).toMatchObject({ state: 'completed' });
  expect(send).toHaveBeenCalledTimes(4);
  expect(f.t.db.conn.prepare('SELECT scope FROM mcp_oauth_grants').pluck().get()).toBe(
    'repo read:org',
  );
});
it.each([
  ['access_denied', 'mcp.oauth_denied', undefined],
  ['expired_token', 'mcp.oauth_timed_out', undefined],
  ['incorrect_client_credentials', 'mcp.oauth_exchange_failed', 'invalid_client'],
])('L16 AC 53: %s at the token endpoint reads as %s', async (error, code, reason) => {
  const { accounts, start } = polled(Response.json({ error }));
  const { flowId, step } = await start();
  await step(5000);
  const failed = await readFlow(accounts, flowId);
  expect(failed).toMatchObject({ state: 'failed', error: { code } });
  if (failed?.state !== 'failed') return;
  expect(failed.error.message.params?.reason).toBe(reason);
});
it('L16 AC 53: an app without the device flow says so', async () => {
  const { accounts, send } = setup('https://github.com/login/device');
  send.mockReset();
  send.mockResolvedValueOnce(Response.json({ error: 'device_flow_disabled' }, { status: 400 }));
  expect(await run(accounts, input)).toMatchObject({
    state: 'failed',
    error: {
      code: 'mcp.oauth_refused',
      message: { params: { reason: 'device_flow_disabled' } },
    },
  });
});
