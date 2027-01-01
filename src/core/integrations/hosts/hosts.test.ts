import { afterEach, beforeEach, expect, it } from 'vitest';
import { secretsHarness } from '../../../../test/fixtures/mcp-oauth';
import { Waker } from '../../kernel';
import { buildFixture, local, signal, manageUrl } from './testing';
import { createIntegrationHosts } from './index';
import { migratedTestDb } from '../../db/testing';
let f: Awaited<ReturnType<typeof buildFixture>>;
beforeEach(async () => {
  const t = migratedTestDb();
  f = await buildFixture(t, secretsHarness(t));
});
afterEach(() => f.close());

it('L16 AC 39: local review is client-bound, revision-bound, expiring and single-use before any write', async () => {
  const { t, hosts, input, challenge, delivered, hostId } = f;
  const before = t.feed.head();
  const answer = await challenge();
  expect(answer.message.key).toBe('integrations.host_token_risk');
  expect(t.feed.head()).toBe(before);
  await f.installed();
  expect(hosts.ofHost(hostId)).toEqual([]);
  expect(delivered).toEqual([]);
  const apply = (value: string, clientId = 'desktop') =>
    Promise.resolve().then(() =>
      hosts.setAllowOnHosts({ ...input, allow: true, challenge: value }, { ...local, clientId }),
    );
  await expect(apply(answer.challenge, 'other')).rejects.toMatchObject({ code: 'rpc.forbidden' });
  f.conn.exec('UPDATE secrets SET rev=rev+1');
  await expect(apply(answer.challenge)).rejects.toMatchObject({ code: 'rpc.forbidden' });
  const expired = await challenge();
  t.clock.advance(300001);
  await expect(apply(expired.challenge)).rejects.toMatchObject({ code: 'rpc.forbidden' });
  const current = await challenge();
  await apply(current.challenge);
  await expect(apply(current.challenge)).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await f.installed();
  expect(delivered).toMatchObject([
    { method: 'hostlink.vault.put', input: { kind: 'copy', value: 'fixture-pat' } },
  ]);
  await hosts.setAllowOnHosts({ ...input, allow: false }, local);
  expect(hosts.owed()).toMatchObject([{ kind: 'copy', revokeUrl: manageUrl }]);
  f.conn.exec('DELETE FROM integration_accounts');
  expect(hosts.owed()[0]?.accountLabel).toBe('Test · @user');
  await hosts.confirmHostGrantRevoked({ grantId: hosts.owed()[0]!.id }, local);
  expect(hosts.owed()).toEqual([]);
});
it('L16 AC 25: GitHub stays home until desktop approval and run credentials require a live grant', async () => {
  const { hosts, input, request, delivered, state } = f;
  const route = () => hosts.route({ ...input, ...request }, signal);
  await expect(
    Promise.resolve().then(() =>
      hosts.setAllowOnHosts({ ...input, allow: true }, { ...local, principal: 'device:phone' }),
    ),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  expect(await route()).toEqual({ via: 'home' });
  await f.allow();
  expect(await route()).toMatchObject({ via: 'host', ref: expect.any(String) });
  expect(delivered).toMatchObject([
    { method: 'hostlink.runs.credentials', input: { credentials: [{ value: 'fixture-pat' }] } },
  ]);
  state.granted = false;
  await expect(route()).rejects.toMatchObject({ code: 'rpc.forbidden' });
  expect(delivered).toHaveLength(1);
});
it.each(['gitlab', 'linear'])(
  'L16 AC 25, L16 AC 30: %s transfers only the short-lived access token and local MCP stays home',
  async (id) => {
    const input = await f.oauth(id);
    const route = () => f.hosts.route({ ...input, ...f.request }, signal);
    expect(await route()).toMatchObject({ via: 'host' });
    expect(f.delivered).toMatchObject([
      {
        method: 'hostlink.runs.credentials',
        input: { credentials: [{ value: 'desktop-access' }] },
      },
    ]);
    expect(JSON.stringify(f.delivered)).not.toContain('"desktop"');
    f.conn.exec(
      'UPDATE mcp_oauth_grants SET expires_at=expires_at+1; UPDATE integration_accounts SET expires_at=expires_at+1',
    );
    expect(await route()).toEqual({ via: 'home' });
    f.conn.exec("UPDATE integration_accounts SET integration_id='docker',auth_method='none'");
    expect(await f.hosts.route({ ...input, ...f.request, id: 'docker' }, signal)).toEqual({
      via: 'home',
    });
    expect(f.delivered).toHaveLength(1);
  },
);
it('L16 AC 31: lost acknowledgement retries once across restart, independent rotations, offline family revocation', async () => {
  const input = await f.oauth();
  f.state.ack = false;
  await f.hosts.authorizeHost(input, local);
  const hosts = createIntegrationHosts(f.deps);
  const rows = () => hosts.grants(input.accountId);
  expect(rows()).toMatchObject([{ status: 'push_owed' }]);
  f.state.ack = true;
  await Promise.all([hosts.reconnect(input.hostId, signal), hosts.reconnect(input.hostId, signal)]);
  expect(rows()).toMatchObject([{ status: 'active' }]);
  expect(f.delivered).toHaveLength(2);
  const first = f.delivered[0];
  if (first?.method !== 'hostlink.vault.put') throw new Error('expected vault put');
  expect(first).toEqual(f.delivered[1]);
  expect(f.refresh(first.input.value)).toBe(true);
  expect(f.refresh('desktop')).toBe(true);
  expect(JSON.stringify(rows())).not.toContain(first.input.value);
  f.state.online = false;
  expect(await hosts.revokeAccount(input.accountId, signal)).toBe(true);
  expect([...f.issuer.keys()]).toEqual(['desktop-new']);
  expect(f.removed).toHaveBeenCalledOnce();
  f.conn.exec('DELETE FROM integration_accounts');
  expect(rows()).toEqual([]);
});
it('L16 AC 31: key mismatch never replays stale tokens, manual confirmation survives account removal', async () => {
  const input = await f.oauth();
  f.state.manual = true;
  await f.hosts.authorizeHost(input, local);
  f.state.lost = true;
  await f.hosts.reconnect(input.hostId, signal);
  expect(f.hosts.grants(input.accountId)).toMatchObject([{ status: 'needs_reauthorize' }]);
  expect(f.delivered).toHaveLength(1);
  f.state.online = false;
  await f.hosts.revokeAccount(input.accountId, signal);
  f.conn.exec('DELETE FROM integration_accounts');
  expect(f.hosts.owed()).toMatchObject([{ accountLabel: 'Test · @user', revokeUrl: manageUrl }]);
  await f.hosts.confirmHostGrantRevoked({ grantId: f.hosts.owed()[0]!.id }, local);
  expect(f.hosts.owed()).toEqual([]);
});
it('L16 AC 31: identity mismatch, unsupported family and missing autonomy cannot publish a host grant', async () => {
  const input = await f.oauth();
  const start = () => f.hosts.authorizeHost(input, local);
  f.state.installed = false;
  await expect(start()).rejects.toMatchObject({ code: 'host.autonomy_not_installed' });
  f.state.installed = true;
  f.state.identity = 'other';
  await expect(start()).rejects.toMatchObject({ code: 'integrations.account_mismatch' });
  const hosts = createIntegrationHosts({
    ...f.deps,
    authorization: { ...f.deps.authorization!, policy: () => undefined },
  });
  await expect(hosts.authorizeHost(input, local)).rejects.toMatchObject({
    code: 'integrations.host_grant_unsupported',
  });
  expect(f.hosts.grants(input.accountId)).toEqual([]);
  expect(f.delivered).toEqual([]);
});
it('L16 AC 31: cancellation and replay between browser completion and adoption cannot revive a stale flow', async () => {
  const input = await f.oauth();
  let finish: () => Promise<void> = async () => {
    throw new Error('missing flow');
  };
  f.deps.authorization!.start = async (_target, _caller, accept) => {
    finish = () =>
      accept(
        {
          externalId: 'user',
          clientId: 'public',
          issuer: 'https://issuer.test',
          resource: 'https://gitlab.com',
          refreshToken: 'fixture',
          accessExpiresAt: f.t.clock.now() + 120000,
        },
        signal,
      );
    return { flowId: 'host_test' };
  };
  await f.hosts.authorizeHost(input, local);
  f.hosts.cancelClient(local.clientId);
  await expect(finish()).rejects.toMatchObject({ code: 'rpc.cancelled' });
  await f.hosts.authorizeHost(input, local);
  await finish();
  await expect(finish()).rejects.toMatchObject({ code: 'db.conflict' });
  expect(f.delivered).toHaveLength(1);
});
it('L16 AC 31: a failed endpoint retains its sealed reference for retry and one host never revokes its sibling', async () => {
  const input = await f.oauth();
  await f.hosts.authorizeHost(input, local);
  const other = f.t.ids.next('hst');
  await f.hosts.authorizeHost({ ...input, hostId: other }, local);
  const grantId = f.hosts.grants(input.accountId)[0]!.id;
  const provider = f.deps.authorization!;
  const revoke = provider.revoke;
  provider.revoke = async () => false;
  await f.hosts.revokeHostGrant({ ...input, grantId }, local);
  expect(f.hosts.owed()).toMatchObject([{ id: grantId }]);
  await expect(
    Promise.resolve().then(() => f.hosts.confirmHostGrantRevoked({ grantId }, local)),
  ).rejects.toMatchObject({ code: 'integrations.host_grant_not_found' });
  provider.revoke = revoke;
  expect(await f.hosts.revokeHost(grantId, signal)).toBe(true);
  expect(f.hosts.grants(input.accountId)).toMatchObject([{ hostId: other, status: 'active' }]);
  expect(f.removed).toHaveBeenCalledOnce();
});
it('L16 AC 31: outstanding acknowledgement cannot restore a grant after revocation', async () => {
  const input = await f.oauth();
  const gate = new Waker<'ack'>(f.t.clock);
  const started = new Waker<'start'>(f.t.clock);
  f.deps.link!.send = async () => {
    started.notify('start');
    await gate.wait(null, signal);
    return { ok: true };
  };
  const flow = f.hosts.authorizeHost(input, local);
  await started.wait(null, signal);
  await f.hosts.revokeAccount(input.accountId, signal);
  gate.notify('ack');
  await flow;
  expect(f.hosts.grants(input.accountId)).toEqual([]);
});

it('L16 AC 28 keeps PostgreSQL on the home connector until hosts can enforce signed transport settings', async () => {
  const { hosts, input, request, delivered, conn } = f;
  const pg = { ...input, id: 'postgres' };
  conn
    .prepare(
      "UPDATE integration_accounts SET integration_id='postgres',auth_method='connection-string',allow_on_hosts=1 WHERE id=?",
    )
    .run(input.accountId);
  expect(await hosts.route({ ...pg, ...request }, signal)).toEqual({ via: 'home' });
  await expect(
    Promise.resolve().then(() => hosts.setAllowOnHosts({ ...pg, allow: true }, local)),
  ).rejects.toMatchObject({ code: 'integrations.host_grant_unsupported' });
  expect(delivered).toEqual([]);
});
