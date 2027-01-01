import { afterEach, beforeEach, expect, it } from 'vitest';
import { secretsHarness } from '../../../../test/fixtures/mcp-oauth';
import { migratedTestDb } from '../../db/testing';
import { buildFixture, local, signal } from './testing';
import { createIntegrationHosts } from './index';

let f: Awaited<ReturnType<typeof buildFixture>>;
beforeEach(async () => {
  const t = migratedTestDb();
  f = await buildFixture(t, secretsHarness(t));
});
afterEach(() => f.close());

it('L16 AC 39: an aborted caller and foreign account owner cannot approve a copy', async () => {
  const approve = () =>
    Promise.resolve().then(() =>
      f.hosts.setAllowOnHosts(
        { ...f.input, allow: true },
        { ...local, signal: AbortSignal.abort() },
      ),
    );
  await expect(approve()).rejects.toMatchObject({ code: 'rpc.cancelled' });
  f.conn.prepare('UPDATE secrets SET owner_id=?').run(f.t.ids.next('acc'));
  await expect(f.challenge()).rejects.toMatchObject({
    code: 'integrations.host_grant_unsupported',
  });
  expect(f.conn.prepare('SELECT allow_on_hosts FROM integration_accounts').pluck().get()).toBe(0);
});
it('L16 AC 25: an authenticated link must name the exact target and a CLI login never travels', async () => {
  await f.allow();
  const run = { ...f.input, ...f.request };
  const inspect = f.deps.link!.inspect;
  const other = f.t.ids.next('hst');
  f.deps.link!.inspect = () => ({ ...inspect(f.hostId, [])!, hostId: other });
  await expect(f.hosts.route(run, signal)).rejects.toMatchObject({
    code: 'host.autonomy_not_installed',
  });
  f.conn.exec("UPDATE integration_accounts SET auth_method='cli'");
  expect(await f.hosts.route(run, signal)).toEqual({ via: 'home' });
  expect(f.delivered).toEqual([]);
});
it('L16 AC 30: a changed MCP resource, expired access or revoked permission cannot send a token', async () => {
  const input = await f.oauth('linear');
  const route = () => f.hosts.route({ ...input, ...f.request }, signal);
  f.deps.headers = async () => {
    f.state.granted = false;
    return new Headers({ authorization: 'Bearer revoked' });
  };
  await expect(route()).rejects.toMatchObject({ code: 'rpc.forbidden' });
  f.state.granted = true;
  f.conn.exec("UPDATE mcp_oauth_grants SET resource='https://other.test/mcp'");
  await expect(route()).rejects.toMatchObject({ code: 'integrations.host_grant_unsupported' });
  f.t.clock.advance(7200001);
  await expect(route()).rejects.toMatchObject({ code: 'host.credential_expired' });
  expect(f.delivered).toEqual([]);
});
it('L16 AC 31: a crossed vault reference cannot revoke a sibling grant', async () => {
  const input = await f.oauth();
  await f.hosts.authorizeHost(input, local);
  await f.hosts.authorizeHost({ ...input, hostId: f.t.ids.next('hst') }, local);
  const [left, right] = f.hosts.grants(f.accountId);
  if (!left || !right) throw new Error('expected siblings');
  f.conn
    .prepare(
      'UPDATE integration_host_grants SET revoke_secret_ref=(SELECT revoke_secret_ref FROM integration_host_grants WHERE id=?) WHERE id=?',
    )
    .run(right.id, left.id);
  expect(await f.hosts.revokeHost(left.id, signal)).toBe(false);
  expect(f.issuer.size).toBe(3);
  expect(f.hosts.grants(f.accountId)).toMatchObject([
    { status: 'revoke_owed' },
    { status: 'active' },
  ]);
});
it('L16 AC 31: replacing a lost host grant keeps a distinct owed obligation for the former manual family', async () => {
  const input = await f.oauth();
  f.state.manual = true;
  await f.hosts.authorizeHost(input, local);
  const first = f.hosts.grants(f.accountId)[0]!.id;
  f.state.lost = true;
  await f.hosts.reconnect(f.hostId, signal);
  f.state.lost = false;
  await f.hosts.authorizeHost(input, local);
  expect(f.hosts.owed()).toMatchObject([{ id: first }]);
  expect(f.hosts.grants(f.accountId)).toMatchObject([{ status: 'active' }]);
  expect(f.hosts.grants(f.accountId)[0]?.id).not.toBe(first);
  expect(f.delivered).toHaveLength(2);
});
it('L16 AC 31: an absent host link refuses a real enrollment before browser or vault work', async () => {
  const input = await f.oauth();
  const { link, ...deps } = f.deps;
  expect(link).toBeDefined();
  const hosts = createIntegrationHosts(deps);
  await expect(hosts.authorizeHost(input, local)).rejects.toMatchObject({
    code: 'host.autonomy_not_installed',
  });
  expect(f.issuer.size).toBe(1);
  expect(f.delivered).toEqual([]);
});

it('L16 AC 31: host grant changes are stored once per transition, without private fields', async () => {
  const input = await f.oauth();
  await f.hosts.authorizeHost(input, local);
  const seen = f.conn
    .prepare("SELECT payload FROM events WHERE name='integration.host_grant_changed' ORDER BY seq")
    .pluck()
    .all() as string[];
  const grantId = f.hosts.grants(f.accountId)[0]!.id;
  const base = { grantId, accountId: f.accountId, hostId: f.hostId };
  expect(seen.map((payload) => JSON.parse(payload) as unknown)).toEqual([
    { ...base, actor: 'local-desktop', status: 'push_owed' },
    { ...base, actor: 'system', status: 'active' },
  ]);
});
it('L16 AC 31: a fresh OAuth grant from a different issuer cannot be published for this account', async () => {
  const input = await f.oauth();
  f.deps.authorization!.start = async (_target, _caller, accept) => {
    await accept(
      {
        clientId: 'public',
        externalId: 'user',
        issuer: 'https://other.test',
        resource: 'https://gitlab.com',
        refreshToken: 'bad-issuer',
        accessExpiresAt: f.t.clock.now() + 120000,
      },
      signal,
    );
    return { flowId: 'host_test' };
  };
  await expect(f.hosts.authorizeHost(input, local)).rejects.toMatchObject({
    code: 'integrations.account_mismatch',
  });
  expect(f.hosts.grants(f.accountId)).toEqual([]);
  expect(f.delivered).toEqual([]);
});
it('L16 AC 31: a modified target cannot receive an owed copy', async () => {
  await f.allow();
  f.state.online = false;
  await f.installed();
  const other = f.t.ids.next('hst');
  f.conn.prepare('UPDATE integration_host_grants SET host_id=?').run(other);
  f.state.online = true;
  await expect(f.hosts.reconnect(other, signal)).rejects.toMatchObject({ code: 'rpc.forbidden' });
  expect(f.delivered).toEqual([]);
});
it('L16 AC 31: cancellation of the calling client before asynchronous adoption prevents publication', async () => {
  const input = await f.oauth();
  const controller = new AbortController();
  const original = f.deps.authorization!.start;
  f.deps.authorization!.start = (target, caller, accept) => {
    controller.abort();
    return original(target, caller, accept);
  };
  await expect(
    f.hosts.authorizeHost(input, { ...local, signal: controller.signal }),
  ).rejects.toMatchObject({ code: 'rpc.cancelled' });
  expect(f.delivered).toEqual([]);
});
it('L16 AC 31: the receiver applies a grant once even if it rotates before acknowledging the first put', async () => {
  const input = await f.oauth();
  const remote = new Map<string, string>();
  let attempts = 0;
  f.deps.link!.send = async (hostId, delivery) => {
    if (
      hostId !== f.hostId ||
      delivery.method !== 'hostlink.vault.put' ||
      delivery.input.kind !== 'oauth-grant'
    )
      return { ok: false };
    attempts++;
    const { oauth, value, scope } = delivery.input;
    if (!scope.length) return { ok: false };
    if (remote.has(oauth.grantId)) return { ok: true };
    if (!f.refresh(value)) return { ok: false };
    remote.set(oauth.grantId, value + '-new');
    throw new Error('link lost');
  };
  await f.hosts.authorizeHost(input, local);
  await f.hosts.reconnect(f.hostId, signal);
  await f.hosts.reconnect(f.hostId, signal);
  expect(attempts).toBe(2);
  expect(remote.size).toBe(1);
  expect(f.refresh([...remote.values()][0]!)).toBe(true);
  expect(f.hosts.grants(f.accountId)).toMatchObject([{ status: 'active' }]);
});
it('L16 AC 31: a locked vault preserves endpoint obligations through disconnect and retry', async () => {
  const input = await f.oauth();
  await f.hosts.authorizeHost(input, local);
  const grant = f.hosts.grants(f.accountId)[0]!;
  const store = f.deps.secrets.store;
  const resolve = store.resolve;
  store.resolve = () => {
    throw new Error('locked');
  };
  expect(await f.hosts.revokeAll(signal)).toBe(false);
  expect(f.hosts.owed()).toMatchObject([{ id: grant.id }]);
  f.conn.exec('DELETE FROM integration_accounts');
  store.resolve = resolve;
  expect(await f.hosts.revokeAll(signal)).toBe(true);
  expect(f.hosts.owed()).toEqual([]);
  expect(f.conn.prepare("SELECT count(*) FROM secrets WHERE owner_kind='host'").pluck().get()).toBe(
    0,
  );
});
