import { it, expect, vi } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, add, who } from './fixture';
const id = 'github';
it('L16 AC 5: default is unique and removal promotes the oldest healthy account', async () => {
  const { accounts, identity } = fixture();
  const first = await add(accounts);
  const addOther = async (externalId: string) => {
    f.t.clock.advance(1000);
    identity.mockResolvedValueOnce({ ...who, externalId });
    return add(accounts);
  };
  const expired = await addOther('2');
  const healthy = await addOther('3');
  await addOther('4');
  f.t.db.write(({ conn }) =>
    conn.prepare("UPDATE integration_accounts SET status='expired' WHERE id=?").run(expired),
  );
  expect(() =>
    f.t.db.write(({ conn }) =>
      conn.prepare('UPDATE integration_accounts SET is_default=1 WHERE id=?').run(expired),
    ),
  ).toThrow();
  await accounts.disconnectAccount({ id, accountId: first }, caller);
  expect(accounts.account(id, healthy).isDefault).toBe(true);
  await accounts.setDefaultAccount({ id, accountId: expired }, caller);
  expect(accounts.account(id, expired).isDefault).toBe(true);
});
it('L16 AC 12 and L16 AC 23: disconnect revokes, clears owned secrets and preserves manual host obligations', async () => {
  const { accounts, revoke, deps } = fixture();
  const accountId = await add(accounts);
  const onAccountRemoving = vi.fn();
  deps.onAccountRemoving = onAccountRemoving;
  const ihg = f.t.ids.next('ihg');
  const hostId = f.t.ids.next('hst');
  const owed = {
    id: ihg,
    hostId,
    accountLabel: 'Ada',
    integrationId: id,
    kind: 'copy' as const,
    status: 'revoke_owed' as const,
    revocation: 'none' as const,
  };
  deps.owedHostGrants = () => [owed, { ...owed, id: f.t.ids.next('ihg'), integrationId: 'gitlab' }];
  f.t.db.write(({ conn }) =>
    conn
      .prepare(
        "INSERT INTO integration_host_grants(id,account_id,integration_id,account_label,host_id,kind,vault_ref,revocation,status,created_at,updated_at) VALUES(?,?,'github','Ada',?,'copy','ref','none','active',0,0)",
      )
      .run(ihg, accountId, hostId),
  );
  expect((await accounts.get({ id }, caller)).owedHostGrants).toEqual([]);
  await accounts.disconnectAccount({ id, accountId }, caller);
  expect((await accounts.get({ id }, caller)).owedHostGrants).toEqual([owed]);
  expect(
    await accounts.get({ id }, { principal: 'device:test', clientId: 'another' }),
  ).not.toHaveProperty('owedHostGrants');
  expect(revoke).toHaveBeenCalledOnce();
  expect(onAccountRemoving).toHaveBeenCalledOnce();
  expect(
    f.t.db.conn.prepare("SELECT count(*) FROM secrets WHERE owner_kind='account'").pluck().get(),
  ).toBe(0);
  expect(
    f.t.db.conn
      .prepare('SELECT account_id,account_label,status FROM integration_host_grants')
      .get(),
  ).toEqual({ account_id: null, account_label: 'Ada', status: 'revoke_owed' });
  expect(accounts.view(id).accounts).toHaveLength(0);
});
it('L16 AC 19: wipe attempts every endpoint once, reports failures and leaves rows to storage', async () => {
  const { accounts, identity, revoke } = fixture();
  await add(accounts);
  identity.mockResolvedValueOnce({ ...who, externalId: '2' });
  await add(accounts);
  revoke.mockRejectedValueOnce(new Error('unreachable'));
  const results = await accounts.revokeAll();
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(results.filter((r) => !r.ok)).toHaveLength(1);
  expect(accounts.view(id).accounts).toHaveLength(2);
  expect(
    f.t.db.conn.prepare("SELECT count(*) FROM secrets WHERE owner_kind='account'").pluck().get(),
  ).toBe(2);
});
it('L16 AC 12: disconnect cancels a running tool and refuses new leases before client shutdown', async () => {
  const { accounts, deps } = fixture();
  const accountId = await add(accounts);
  const { signal } = await accounts.nativeContext(accountId);
  const request = new AbortController();
  const managed = accounts.activeSignal(accountId, request.signal);
  expect(managed.aborted).toBe(false);
  let finish = () => {};
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  deps.mcp.stop = async () => wait;
  const running = accounts.withActivity(
    { integrationId: id, accountId, tool: 'pulls.get' },
    async () => {
      await wait;
      return 'stale';
    },
  );
  const removed = accounts.disconnectAccount({ id, accountId }, caller);
  expect(signal?.aborted).toBe(true);
  expect(managed.aborted).toBe(true);
  expect(request.signal.aborted).toBe(false);
  expect(() => accounts.activeSignal(accountId, request.signal)).toThrow(
    expect.objectContaining({ code: 'integrations.not_connected' }),
  );
  await expect(accounts.nativeContext(accountId)).rejects.toMatchObject({
    code: 'integrations.not_connected',
  });
  finish();
  await expect(running).rejects.toMatchObject({ code: 'integrations.not_connected' });
  await removed;
});
it('L16 AC 12: the API secret is deleted and only failed endpoint revocations stay owed', async () => {
  const { accounts, deps } = fixture();
  const accountId = await add(accounts);
  const api = await deps.secrets.api.setSecret(
    {
      label: 'API fixture',
      kind: 'api-key',
      ownerKind: 'account',
      ownerId: accountId + ':api',
      value: 'fixture-api-only',
    },
    caller.principal,
  );
  const first = f.t.ids.next('ihg');
  const second = f.t.ids.next('ihg');
  const order: string[] = [];
  deps.native.revoke = async () => {
    await Promise.resolve();
    order.push('account');
    return 'revoked';
  };
  deps.revokeHost = async (grantId) => {
    order.push('host');
    return grantId === first;
  };
  f.t.db.write(({ conn }) => {
    conn
      .prepare('UPDATE integration_accounts SET api_secret_ref=? WHERE id=?')
      .run(api.value.ref, accountId);
    for (const grantId of [first, second])
      conn
        .prepare(
          "INSERT INTO integration_host_grants(id,account_id,integration_id,account_label,host_id,kind,vault_ref,revocation,status,created_at,updated_at) VALUES(?,?,'github','Ada',?,'oauth-grant','ref','endpoint','active',0,0)",
        )
        .run(grantId, accountId, f.t.ids.next('hst'));
  });
  await accounts.disconnectAll({ id }, caller);
  expect(order).toEqual(['account', 'host', 'host']);
  expect(
    f.t.db.conn.prepare("SELECT count(*) FROM secrets WHERE owner_kind='account'").pluck().get(),
  ).toBe(0);
  expect(f.t.db.conn.prepare('SELECT id,status FROM integration_host_grants').all()).toEqual([
    { id: second, status: 'revoke_owed' },
  ]);
});
