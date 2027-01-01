import { afterEach, beforeEach, expect, it } from 'vitest';
import { secretsHarness } from '../../../../test/fixtures/mcp-oauth';
import { migratedTestDb } from '../../db/testing';
import { buildFixture, local, signal } from './testing';

/** What of an account leaves this computer with a run (L16 §5.11). */

let f: Awaited<ReturnType<typeof buildFixture>>;
beforeEach(async () => {
  const t = migratedTestDb();
  f = await buildFixture(t, secretsHarness(t));
});
afterEach(() => f.close());
const describeIt = (id: string) => f.hosts.lending.describe(id, f.accountId);
const values = (id: string) => f.hosts.lending.values(id, f.accountId, signal);

it('L16 AC 25: a token without an end leaves only with "Allow on hosts", and not after a no', async () => {
  expect(describeIt('github')).toMatchObject({ label: 'Test', credentials: [] });
  await expect(values('github')).rejects.toMatchObject({
    code: 'integrations.host_grant_unsupported',
  });
  await f.allow();
  const [credential] = describeIt('github')?.credentials ?? [];
  expect(credential).toMatchObject({ field: 'token' });
  expect(await values('github')).toEqual([{ ref: credential?.ref, value: 'fixture-pat' }]);
  // The bundle was made before the person took it back.
  await f.hosts.setAllowOnHosts({ ...f.input, allow: false }, local);
  await expect(values('github')).rejects.toMatchObject({
    code: 'integrations.host_grant_unsupported',
  });
});

it('L16 AC 25: an access token of two hours leaves with its end, and a longer one or a refresh token never', async () => {
  await f.oauth();
  const expiresAt = f.t.clock.now() + 7_200_000;
  const [credential] = describeIt('gitlab')?.credentials ?? [];
  expect(credential).toEqual({
    field: 'token',
    ref: `secret://sec_${f.accountId.slice('acc_'.length)}`,
  });
  expect(await values('gitlab')).toEqual([
    { ref: credential?.ref, value: 'desktop-access', expiresAt },
  ]);
  f.conn.exec(
    'UPDATE mcp_oauth_grants SET expires_at=expires_at+1; UPDATE integration_accounts SET expires_at=expires_at+1',
  );
  expect(describeIt('gitlab')?.credentials).toEqual([]);
  await expect(values('gitlab')).rejects.toMatchObject({
    code: 'integrations.host_grant_unsupported',
  });
});

it('L16 §5.11: a token that is over is named, and its value goes only when there is a new one', async () => {
  await f.oauth();
  f.t.clock.advance(7_200_000);
  expect(describeIt('gitlab')?.credentials).toHaveLength(1);
  await expect(values('gitlab')).rejects.toMatchObject({ code: 'host.credential_expired' });
});

it.each([
  ['expired', "UPDATE integration_accounts SET status='expired'", undefined],
  ['error', "UPDATE integration_accounts SET status='error'", undefined],
  ['of a program', "UPDATE integration_accounts SET auth_method='cli'", []],
  ['with a client secret', "UPDATE integration_accounts SET auth_method='client-credentials'", []],
])('L24b §5.10: an account that is %s gives nothing', async (_name, change, credentials) => {
  await f.allow();
  f.conn.exec(change);
  expect(describeIt('github')?.credentials).toEqual(credentials);
  await expect(values('github')).rejects.toThrow(/^integrations\./);
});

it('L16 §5.11: an account says what it does on a host that works alone', async () => {
  const way = (id = 'github', use: 'tools' | 'events' = 'tools') =>
    f.hosts.lending.onHost({ ...f.input, id, hostId: f.hostId }, use).way;
  expect(way()).toBe('allow');
  expect(way('github', 'events')).toBe('never');
  await f.allow();
  expect(way()).toBe('copy');
  await f.apiKey('read-only');
  expect(way('github', 'events')).toBe('copy');
  f.conn.exec("UPDATE integration_accounts SET auth_method='cli'");
  expect(way()).toBe('never');

  // A token that is renewed here. The host needs a sign-in of its own.
  await f.oauth();
  expect(way('gitlab')).toBe('sign-in');
  f.deps.authorization = undefined as never;
  expect(way('gitlab')).toBe('never');
});
