import { it, expect, vi } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, add, who, readFlow, token } from './fixture';
import { KodaError } from '../../kernel';
const id = 'github';
it('L16 AC 21 and L16 AC 24: actors accompany transitions and an expired account requires sign-in', async () => {
  const { accounts, deps, identity } = fixture();
  const connected = vi.fn();
  deps.domainBus.on('integration.account_connected', connected);
  const accountId = await add(accounts);
  expect(connected).toHaveBeenCalledWith({ integrationId: id, accountId, actor: 'local-desktop' });
  identity.mockRejectedValueOnce(
    new KodaError('integrations.account_expired', { params: { reason: 'token_rejected' } }),
  );
  await accounts.checkAccount({ id, accountId }, caller);
  await expect(accounts.nativeContext(accountId)).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
  expect(
    f.t.db.conn.prepare("SELECT name,principal FROM events WHERE name LIKE 'integration.%'").all(),
  ).toEqual([{ name: 'integration.account_expired', principal: 'local-desktop' }]);
});
it('L16 AC 37: idle health uses six-hour intervals, single-flight probes and one expiry notice', async () => {
  const { accounts, identity, notify } = fixture();
  const accountId = await add(accounts);
  f.t.db.write(({ conn }) =>
    conn
      .prepare('UPDATE integration_accounts SET expires_at=? WHERE id=?')
      .run(f.t.clock.now() + 6 * 86400000, accountId),
  );
  await accounts.checkIdle();
  expect(identity).toHaveBeenCalledTimes(1);
  f.t.clock.advance(6 * 3600000);
  await Promise.all([accounts.checkIdle(), accounts.checkIdle()]);
  expect(identity).toHaveBeenCalledTimes(2);
  expect(accounts.account(id, accountId).statusReason?.key).toBe('integrations.token_expiring');
  await accounts.checkAccount({ id, accountId }, caller);
  expect(notify).toHaveBeenCalledTimes(1);
});
it('L16 AC 37: SSO and unreachable recover on successful probes and transport failure stays out of inbox', async () => {
  const { accounts, identity, notify } = fixture();
  const accountId = await add(accounts);
  const check = async () => (await accounts.checkAccount({ id, accountId }, caller)).value;
  identity.mockRejectedValueOnce(
    new KodaError('integrations.account_expired', { params: { reason: 'sso_required' } }),
  );
  expect(await check()).toMatchObject({
    status: 'error',
    statusReason: { key: 'integrations.sso_required' },
  });
  expect((await check()).status).toBe('connected');
  notify.mockClear();
  identity.mockRejectedValue(new KodaError('net.unreachable'));
  await check();
  await check();
  expect(await check()).toMatchObject({
    status: 'error',
    statusReason: { key: 'integrations.unreachable' },
  });
  expect(notify).not.toHaveBeenCalled();
  identity.mockResolvedValue(who);
  expect((await check()).status).toBe('connected');
});
it('L16 AC 37: a 401 on a routed call triggers a fresh identity probe even while idle interval has not elapsed', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  const rejection = new KodaError('integrations.account_expired', {
    params: { reason: 'token_rejected' },
  });
  identity.mockRejectedValueOnce(rejection);
  await expect(
    accounts.withActivity({ integrationId: id, accountId, tool: 'pulls.get' }, async () => {
      throw rejection;
    }),
  ).rejects.toMatchObject({ code: 'integrations.account_expired' });
  expect(identity).toHaveBeenCalledTimes(2);
  expect(accounts.account(id, accountId).status).toBe('expired');
});
it('L16 AC 37: an old rejected probe cannot expire a credential that was replaced in flight', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  let rejectProbe: (reason: unknown) => void = () => {};
  identity.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectProbe = reject;
      }),
  );
  const pending = accounts.checkAccount({ id, accountId }, caller);
  await new Promise((r) => setImmediate(r));
  expect(await add(accounts)).toBe(accountId);
  rejectProbe(new KodaError('integrations.account_expired'));
  await pending;
  expect(accounts.account(id, accountId).status).toBe('connected');
});
it('L16 AC 37: a locked vault never becomes a sign-in request, and a CLI logout does', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  identity.mockRejectedValueOnce(new KodaError('vault.locked'));
  await expect(accounts.checkAccount({ id, accountId }, caller)).rejects.toMatchObject({
    code: 'vault.locked',
  });
  expect(accounts.account(id, accountId).status).toBe('connected');
  identity.mockRejectedValueOnce(
    new KodaError('integrations.account_expired', { params: { reason: 'cli_logged_out' } }),
  );
  await accounts.checkAccount({ id, accountId }, caller);
  expect(accounts.account(id, accountId)).toMatchObject({
    status: 'expired',
    statusReason: { key: 'integrations.cli_logged_out' },
  });
});
it('L16 AC 37: provider expiry at connect produces a single notice and does not wait for the next idle check', async () => {
  const { accounts, identity, notify } = fixture();
  const expiresAt = f.t.clock.now() + 6 * 86400000;
  const identityWithExpiry = { ...who, expiresAt };
  identity.mockResolvedValue(identityWithExpiry);
  const accountId = await add(accounts);
  expect(accounts.account(id, accountId).statusReason?.key).toBe('integrations.token_expiring');
  await accounts.checkAccount({ id, accountId }, caller);
  expect(notify).toHaveBeenCalledOnce();
});
it('L16 AC 37: a failed idle transport attempt still advances the six-hour interval', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  identity.mockRejectedValue(new KodaError('net.unreachable'));
  f.t.clock.advance(6 * 3600000);
  await accounts.checkIdle();
  await accounts.checkIdle();
  await accounts.checkIdle();
  expect(identity).toHaveBeenCalledTimes(2);
  expect(accounts.account(id, accountId).status).toBe('connected');
});
it('L16 AC 21: persisted errors include the actor and the specific reason, with no vendor details', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  identity.mockRejectedValueOnce(
    new KodaError('integrations.account_expired', {
      params: { reason: 'sso_required' },
      detail: 'fixture-private',
    }),
  );
  await accounts.checkAccount({ id, accountId }, caller);
  const payload = f.t.db.conn
    .prepare("SELECT payload FROM events WHERE name='integration.account_error'")
    .pluck()
    .get();
  expect(JSON.parse(String(payload))).toEqual({
    integrationId: id,
    accountId,
    actor: 'local-desktop',
    reason: 'integrations.sso_required',
  });
});
it('L16 AC 11 and L16 AC 37: a failed CLI credential request expires the selected account', async () => {
  const { accounts, deps } = fixture();
  const {
    value: { flowId },
  } = await accounts.startConnect({ id, mode: { kind: 'new' }, method: 'cli' }, caller);

  const result = await readFlow(accounts, flowId);
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  deps.cliToken = async () => {
    throw new KodaError('integrations.account_expired', { params: { reason: 'cli_logged_out' } });
  };
  await expect(
    accounts.getForgeCredential({
      accountId: result.accountId,
      host: 'github.com',
      protocol: 'https',
    }),
  ).rejects.toMatchObject({ code: 'integrations.account_expired' });
  expect(accounts.account(id, result.accountId).statusReason?.key).toBe(
    'integrations.cli_logged_out',
  );
});

it('L16 AC 13: a wire error marks the activity failed without expiring the account', async () => {
  const { accounts } = fixture();
  const accountId = await add(accounts);
  const input = { integrationId: id, accountId };
  const wire = { isError: true };
  expect(
    await accounts.withActivity(
      { ...input, tool: 'find' },
      async () => wire,
      (result) => !result.isError,
    ),
  ).toBe(wire);
  expect((await accounts.listActivity(input, caller)).items[0]?.result).toBe('failure');
  expect(accounts.account(id, accountId).status).toBe('connected');
});

it('L16 AC 37: unchecked accounts wait six hours from the latest connection or use', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  f.t.db.write(({ conn }) =>
    conn.prepare('UPDATE integration_accounts SET checked_at=NULL WHERE id=?').run(accountId),
  );
  await accounts.checkIdle();
  expect(identity).toHaveBeenCalledOnce();
  const interval = 6 * 3600000;
  f.t.clock.advance(interval - 1);
  await accounts.withActivity(
    { accountId, integrationId: 'github', tool: 'get' },
    async () => true,
  );
  await accounts.checkIdle();
  expect(identity).toHaveBeenCalledOnce();
  f.t.clock.advance(interval);
  await accounts.checkIdle();
  expect(identity).toHaveBeenCalledTimes(2);
});

it('L16 AC 37: a failed result one millisecond before the idle deadline does not defer the probe', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  f.t.clock.advance(6 * 3600000 - 1);
  const successful = vi.fn(() => false);
  await accounts.withActivity(
    { integrationId: id, accountId, tool: 'find' },
    async () => ({ isError: true }),
    successful,
  );
  expect(successful).toHaveBeenCalledOnce();
  await accounts.checkIdle();
  expect(identity).toHaveBeenCalledOnce();
  f.t.clock.advance(1);
  await accounts.checkIdle();
  expect(identity).toHaveBeenCalledTimes(2);
});

it('L16 AC 37: an error reply breaks a network streak but cannot clear unreachable', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  const check = async () => (await accounts.checkAccount({ id, accountId }, caller)).value;
  const call = (isError: boolean) =>
    accounts.withActivity(
      { integrationId: id, accountId, tool: 'find' },
      async () => ({ isError }),
      (reply) => !reply.isError,
    );
  identity.mockRejectedValue(new KodaError('net.unreachable'));
  await check();
  await check();
  await call(true);
  expect((await check()).status).toBe('connected');
  await check();
  expect((await check()).statusReason?.key).toBe('integrations.unreachable');
  await call(true);
  expect(accounts.account(id, accountId).statusReason?.key).toBe('integrations.unreachable');
  await call(false);
  expect(accounts.account(id, accountId).status).toBe('connected');
});

it('L16 AC 37: a successful token reconnect resets the transport count even at the same clock tick', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  const check = async () => (await accounts.checkAccount({ id, accountId }, caller)).value;
  identity.mockRejectedValue(new KodaError('net.timeout'));
  await check();
  await check();
  identity.mockResolvedValueOnce(who);
  expect(await token(accounts, undefined, accountId)).toMatchObject({
    state: 'completed',
    accountId,
  });
  expect((await check()).status).toBe('connected');
  expect((await check()).status).toBe('connected');
  expect((await check()).statusReason?.key).toBe('integrations.unreachable');
});

it('L16 AC 37: a failed reconnect leaves the current connection and failure count intact', async () => {
  const { accounts, identity } = fixture();
  const accountId = await add(accounts);
  const check = async () => (await accounts.checkAccount({ id, accountId }, caller)).value;
  identity.mockRejectedValue(new KodaError('net.timeout'));
  await check();
  await check();
  expect(await token(accounts, undefined, accountId)).toMatchObject({ state: 'failed' });
  expect(accounts.account(id, accountId).status).toBe('connected');
  expect((await check()).statusReason?.key).toBe('integrations.unreachable');
});
