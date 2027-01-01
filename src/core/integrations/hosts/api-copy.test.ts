import { afterEach, beforeEach, expect, it } from 'vitest';
import { secretsHarness } from '../../../../test/fixtures/mcp-oauth';
import { migratedTestDb } from '../../db/testing';
import { buildFixture, local, signal } from './testing';

/**
 * The separate API credential of an account on a host that runs on its own (L16 §5.11, §5.13,
 * R5132). Only the listener and the poller of a trigger need it.
 */

let f: Awaited<ReturnType<typeof buildFixture>>;
beforeEach(async () => {
  const t = migratedTestDb();
  f = await buildFixture(t, secretsHarness(t));
});
afterEach(() => f.close());

const LINEAR = 'linear';
const describeIt = (alone?: string) => f.hosts.lending.describe(LINEAR, f.accountId, alone);
/** What the contents of the installs name now. */
async function named(...refs: (string | undefined)[]) {
  f.hosts.settle(f.hostId, new Set(refs.filter((ref) => ref !== undefined)));
  await f.hosts.reconnect(f.hostId, signal);
}
async function allow(id = LINEAR) {
  const input = { id, accountId: f.accountId, allow: true };
  const { value } = await f.hosts.setAllowOnHosts(input, local);
  if (!('challenge' in value)) throw new Error('no question');
  await f.hosts.setAllowOnHosts({ ...input, challenge: value.challenge }, local);
}
const records = () => f.hosts.ofHost(f.hostId);

it('L16 §5.13: an account of a browser sign-in gives a host its API credential, never its token', async () => {
  await f.oauth(LINEAR);
  // With nothing that can be copied there is nothing to allow.
  await expect(allow()).rejects.toMatchObject({ code: 'integrations.host_grant_unsupported' });
  const ref = await f.apiKey('events-only');
  expect(describeIt(f.hostId)).not.toHaveProperty('api');
  await allow();
  expect(describeIt(f.hostId)).toMatchObject({
    credentials: [],
    api: { ref, scopes: ['read'], origins: [] },
  });
  // A run of this desktop never takes it along.
  expect(describeIt()).not.toHaveProperty('api');
  const lent = await f.hosts.lending.values(LINEAR, f.accountId, signal);
  expect(JSON.stringify(lent)).not.toContain('events-only');

  await named();
  expect(records()).toEqual([]);
  await named(ref);
  expect(records()).toMatchObject([{ kind: 'copy', credential: 'api', status: 'active' }]);
  expect(f.delivered.map(({ input }) => input)).toMatchObject([
    { kind: 'copy', ref, value: 'events-only' },
  ]);
});

it('L16 §5.13: it has a record of its own beside the sign-in, and the two end apart', async () => {
  const ref = await f.apiKey('events-only');
  await f.allow();
  const [signIn] = f.hosts.lending.describe('github', f.accountId, f.hostId)?.credentials ?? [];
  await named(signIn?.ref, ref);
  expect(records().map(({ credential, status }) => [credential, status])).toEqual([
    [undefined, 'active'],
    ['api', 'active'],
  ]);
  expect(
    new Set(f.delivered.map(({ input }) => (input as { grantId?: string }).grantId)).size,
  ).toBe(2);

  // Another key: the old one is still at the host and works, so a person has to end it.
  const next = await f.apiKey('events-only-2');
  await named(signIn?.ref, next);
  expect(records().map(({ credential, status }) => [credential, status])).toEqual([
    [undefined, 'active'],
    ['api', 'revoke_owed'],
    ['api', 'active'],
  ]);
  expect(f.removed).toHaveBeenCalledTimes(1);

  // No trigger reads the account any more, and an agent still does.
  f.uses.mockImplementation((_host, _account, credential) => credential === 'sign-in');
  await named(signIn?.ref);
  expect(records().map(({ credential, status }) => [credential, status])).toEqual([
    [undefined, 'active'],
    ['api', 'revoke_owed'],
    ['api', 'revoke_owed'],
  ]);

  await f.hosts.setAllowOnHosts({ ...f.input, allow: false }, local);
  expect(records().every(({ status }) => status === 'revoke_owed')).toBe(true);
});

it('L16 §5.11: the yes is for what the account has at that moment', async () => {
  await f.apiKey('events-only');
  const { challenge } = await f.challenge();
  await f.apiKey('events-only-2');
  const confirm = async () =>
    f.hosts.setAllowOnHosts({ ...f.input, allow: true, challenge }, local);
  await expect(confirm()).rejects.toMatchObject({ code: 'rpc.forbidden' });
});
