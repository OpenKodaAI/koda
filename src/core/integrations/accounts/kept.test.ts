import { expect, it, vi } from 'vitest';
import { KodaError } from '../../kernel';
import { caller, count, f, redirectFixture } from '../../../../test/fixtures/mcp-oauth/harness';
import { createIntegrationCatalogue } from '../catalogue';
import { fixture, readFlow, run, who } from './fixture';
import { load } from './views';

const issuer = 'https://issuer.test';
const row = (id: string) => load(f.t.db, id);
/** GitHub's entry with a browser sign-in, for an account whose identity the vendor tells. */
function native() {
  const all = fixture();
  const entry = all.deps.catalogue.get('github');
  entry.auth = [
    {
      type: 'oauth-pkce',
      clientId: 'fixture-public',
      issuer,
      authorizeUrl: issuer + '/authorize',
      tokenUrl: issuer + '/token',
      revokeUrl: issuer + '/revoke',
      guideUrl: issuer,
    },
  ];
  all.deps.catalogue = createIntegrationCatalogue({ source: { version: 1, entries: [entry] } });
  redirectFixture(issuer);
  const connect = (accountId?: string) =>
    run(all.accounts, {
      id: 'github',
      method: 'oauth-pkce',
      mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'new' },
    });
  return { ...all, connect };
}
/** Linear's entry: a remote MCP server that does not say who the person is. */
function remote() {
  const all = fixture();
  const method = all.deps.catalogue.get('linear').auth.find((m) => m.type === 'oauth-mcp');
  if (!method?.issuer) throw new Error('missing issuer');
  redirectFixture(method.issuer);
  const ready = new Set<string>();
  all.deps.mcp.ready = (id) => ready.has(id);
  const stage = (ok: boolean) =>
    ok
      ? all.stage.mockResolvedValueOnce({
          tools: [],
          commit: (_tx, id) => {
            ready.add(id);
            return [];
          },
          close: async () => {},
        })
      : all.stage.mockRejectedValueOnce(new KodaError('mcp.transport_unsupported'));
  async function start(accountId?: string) {
    const { value } = await all.accounts.startConnect(
      {
        id: 'linear',
        method: 'oauth-mcp',
        mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'new' },
      },
      caller,
    );
    expect(await readFlow(all.accounts, value.flowId, 'needs-name')).toEqual({
      state: 'needs-name',
    });
    return value.flowId;
  }
  return { ...all, stageNext: stage, start };
}
function accountOf(event: Awaited<ReturnType<typeof run>>) {
  if (event?.state !== 'completed') throw new Error(JSON.stringify(event));
  return event.accountId;
}

it.each([
  ['integrations.scope_missing', 'scope_missing'],
  ['net.timeout', 'timeout'],
  ['integrations.api_credential_invalid', 'api_credential_invalid'],
] as const)(
  'L16 AC 50: %s after the approval keeps the access, and a check completes the account',
  async (code, reason) => {
    const { accounts, identity, connect } = native();
    identity.mockRejectedValueOnce(new KodaError(code));
    const done = await connect();
    expect(done).toMatchObject({
      state: 'completed',
      notice: { key: 'integrations.connected_unchecked', params: { reason } },
    });
    const accountId = accountOf(done);
    expect(count()).toBe(1);
    expect(f.as.data.revokes).toBe(0);
    expect(accounts.account('github', accountId)).toMatchObject({
      name: 'GitHub',
      status: 'error',
      statusReason: { key: 'integrations.unreachable' },
    });
    // Nothing uses an account that Koda has not seen.
    await expect(accounts.nativeContext(accountId)).rejects.toMatchObject({
      code: 'integrations.account_expired',
    });
    await accounts.checkAccount({ id: 'github', accountId }, caller);
    expect(accounts.account('github', accountId)).toMatchObject({
      name: who.name,
      handle: who.handle,
      status: 'connected',
    });
    expect(row(accountId).external_id).toBe(who.externalId);
    // From now on another person is another person.
    identity.mockResolvedValueOnce({ ...who, externalId: '78' });
    await accounts.checkAccount({ id: 'github', accountId }, caller);
    expect(row(accountId)).toMatchObject({ status: 'expired', external_id: who.externalId });
  },
);
it.each(['integrations.account_expired', 'mcp.auth_required'] as const)(
  'L16 AC 50: access that the vendor refuses at once (%s) is not kept',
  async (code) => {
    const { identity, connect } = native();
    identity.mockRejectedValueOnce(new KodaError(code));
    expect(await connect()).toMatchObject({ state: 'failed', error: { code } });
    expect(count()).toBe(0);
    expect(f.as.data.revokes).toBeGreaterThan(0);
  },
);
it('L16 AC 50: a failing reconnect leaves a working account alone and repairs a broken one', async () => {
  const { accounts, identity, connect } = native();
  const accountId = accountOf(await connect());
  const grant = row(accountId).grant_id;
  identity.mockRejectedValueOnce(new KodaError('net.timeout'));
  expect(await connect(accountId)).toMatchObject({
    state: 'failed',
    error: { code: 'net.timeout' },
  });
  expect(row(accountId)).toMatchObject({ status: 'connected', grant_id: grant });
  f.t.db.write((tx) =>
    tx.conn.prepare("UPDATE integration_accounts SET status='expired' WHERE id=?").run(accountId),
  );
  identity.mockRejectedValueOnce(new KodaError('net.timeout'));
  expect(await connect(accountId)).toMatchObject({ state: 'completed', accountId });
  expect(row(accountId)).toMatchObject({ status: 'error', name: who.name, external_id: '77' });
  // The identity still has to be the same one before anything can use the account.
  identity.mockResolvedValueOnce({ ...who, externalId: '78' });
  await accounts.checkAccount({ id: 'github', accountId }, caller);
  expect(row(accountId).status).toBe('expired');
});
it('L16 AC 50: an unchecked account of somebody who is already connected stays its own row', async () => {
  const { accounts, identity, connect } = native();
  const first = accountOf(await connect());
  identity.mockRejectedValueOnce(new KodaError('net.timeout'));
  const second = accountOf(await connect());
  expect(second).not.toBe(first);
  await accounts.checkAccount({ id: 'github', accountId: second }, caller);
  expect(row(second)).toMatchObject({ status: 'connected', external_id: second });
});
it('L16 AC 50: an MCP server that cannot list its tools yet gets its tools with the check', async () => {
  const { accounts, stageNext, start, deps } = remote();
  stageNext(false);
  const flowId = await start();
  await accounts.nameAccount({ flowId, name: 'Work', handle: 'acme' }, caller);
  const done = await readFlow(accounts, flowId);
  expect(done).toMatchObject({
    state: 'completed',
    notice: {
      key: 'integrations.connected_unchecked',
      params: { reason: 'transport_unsupported' },
    },
  });
  const accountId = accountOf(done);
  expect(row(accountId)).toMatchObject({ status: 'error', name: 'Work' });
  stageNext(false);
  await expect(accounts.checkAccount({ id: 'linear', accountId }, caller)).rejects.toMatchObject({
    code: 'mcp.transport_unsupported',
  });
  expect(row(accountId).status).toBe('error');
  stageNext(true);
  await accounts.checkAccount({ id: 'linear', accountId }, caller);
  expect(row(accountId)).toMatchObject({ status: 'connected', name: 'Work', handle: 'acme' });
  expect(deps.mcp.ready?.(accountId)).toBe(true);
});
it('L16 AC 51: a name that nobody types does not undo the sign-in', async () => {
  const { accounts, stageNext, start } = remote();
  stageNext(true);
  const flowId = await start();
  f.t.clock.advance(539_999);
  expect(count()).toBe(0);
  f.t.clock.advance(1);
  const accountId = accountOf(await readFlow(accounts, flowId));
  expect(row(accountId)).toMatchObject({ status: 'connected', name: 'Linear', handle: '' });
  stageNext(true);
  const again = await start(accountId);
  await accounts.nameAccount({ flowId: again, name: 'Work', handle: '' }, caller);
  await readFlow(accounts, again);
  stageNext(true);
  const third = await start(accountId);
  f.t.clock.advance(540_000);
  await readFlow(accounts, third);
  expect(row(accountId).name).toBe('Work');
});
it('L16 AC 51: cancelling still gives the access back', async () => {
  const { accounts, stageNext, start } = remote();
  stageNext(true);
  const flowId = await start();
  await accounts.cancelConnect({ flowId }, caller);
  expect(await readFlow(accounts, flowId)).toEqual({ state: 'cancelled' });
  expect(count()).toBe(0);
  expect(f.as.data.revokes).toBe(2);
});
it('L16 AC 49: a browser that never comes back ends as a sign-in that took too long', async () => {
  const { accounts, deps } = native();
  f.browser.mockResolvedValue(undefined);
  const { value } = await accounts.startConnect(
    { id: 'github', method: 'oauth-pkce', mode: { kind: 'new' } },
    caller,
  );
  await readFlow(accounts, value.flowId, 'awaiting-user');
  f.t.clock.advance(600_000);
  expect(await readFlow(accounts, value.flowId)).toMatchObject({
    state: 'failed',
    error: { code: 'mcp.oauth_timed_out' },
  });
  expect(deps.db.conn.prepare('SELECT count(*) FROM integration_accounts').pluck().get()).toBe(0);
});
it('L16 AC 49: the person reads which step failed', async () => {
  const { connect } = native();
  f.as.data.outages = [{ status: 401, body: { error: 'invalid_client' } }];
  expect(await connect()).toMatchObject({
    state: 'failed',
    error: {
      code: 'mcp.oauth_exchange_failed',
      message: { key: 'mcp.oauth_exchange_failed', params: { reason: 'invalid_client' } },
    },
  });
  const { reply } = await import('../../../../test/fixtures/mcp-oauth');
  f.browser.mockImplementation(async (raw) => {
    await reply(new URL(raw), { error: 'access_denied' });
  });
  expect(await connect()).toMatchObject({
    state: 'failed',
    error: { code: 'mcp.oauth_denied' },
  });
});
it('L16 AC 52: an account that lost its vendor for a while is looked at again by itself', async () => {
  const { accounts, identity, connect } = native();
  identity.mockRejectedValueOnce(new KodaError('net.unreachable'));
  const accountId = accountOf(await connect());
  accounts.startHealth({
    safeMode: false,
    vault: { state: () => 'unlocked', onUnlocked: () => () => {} },
  });
  f.t.clock.advance(599_999);
  expect(row(accountId).status).toBe('error');
  f.t.clock.advance(1);
  await vi.waitFor(() => expect(row(accountId).status).toBe('connected'));
  await accounts.close();
});
it('L16 AC 50: an account whose vendor once said who it is waits until the vendor says it again', async () => {
  const { accounts, stageNext, start, deps } = remote();
  const test = vi.fn<typeof deps.mcp.test>(async () => who);
  deps.mcp.test = test;
  stageNext(true);
  const flowId = await start();
  await accounts.nameAccount({ flowId, name: 'Work', handle: '' }, caller);
  const accountId = accountOf(await readFlow(accounts, flowId));
  const check = () => accounts.checkAccount({ id: 'linear', accountId }, caller);
  await check();
  expect(row(accountId).external_id).toBe(who.externalId);
  // Silence changes nothing about an account that works.
  test.mockResolvedValue(undefined);
  await check();
  expect(row(accountId).status).toBe('connected');
  f.t.db.write((tx) =>
    tx.conn
      .prepare("UPDATE integration_accounts SET status='error',status_reason='unreachable'")
      .run(),
  );
  await check();
  expect(row(accountId).status).toBe('error');
  test.mockResolvedValue(who);
  await check();
  expect(row(accountId).status).toBe('connected');
});
