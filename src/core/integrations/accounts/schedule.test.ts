import { expect, it } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, add, who } from './fixture';
import { KodaError } from '../../kernel';

const interval = 6 * 3600000;
async function tick(ms: number) {
  f.t.clock.advance(ms);
  await new Promise((resolve) => setImmediate(resolve));
}
function setup() {
  const harness = fixture();
  const listeners = new Set<() => void>();
  let open = true;
  const vault = {
    state: (): 'unlocked' | 'locked' => (open ? 'unlocked' : 'locked'),
    onUnlocked(fn: () => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return {
    ...harness,
    listeners,
    lock() {
      open = false;
    },
    unlock() {
      open = true;
      for (const fn of listeners) fn();
    },
    start(safeMode = false) {
      harness.accounts.startHealth({ safeMode, vault });
    },
  };
}

it('L16 AC 37: safe mode never starts, unlock resumes one overdue job and close unsubscribes', async () => {
  const { accounts, identity, start, lock, unlock, listeners } = setup();
  await add(accounts);
  start(true);
  await tick(interval);
  expect(listeners.size).toBe(0);
  lock();
  start();
  start();
  await tick(interval);
  expect(identity).toHaveBeenCalledOnce();
  unlock();
  unlock();
  await tick(0);
  expect(identity).toHaveBeenCalledTimes(2);
  lock();
  await tick(interval);
  expect(identity).toHaveBeenCalledTimes(2);
  unlock();
  await tick(0);
  expect(identity).toHaveBeenCalledTimes(3);
  await accounts.close();
  start();
  expect(listeners.size).toBe(0);
  await tick(interval);
  expect(identity).toHaveBeenCalledTimes(3);
});

it('L16 AC 37: activity, reconnect and removal invalidate pending probes for the account', async () => {
  const { accounts, identity, start } = setup();
  start();
  const accountId = await add(accounts);
  await tick(interval - 1);
  await accounts.withActivity(
    { accountId, integrationId: 'github', tool: 'get' },
    async () => true,
  );
  await tick(1);
  expect(identity).toHaveBeenCalledOnce();
  expect(await add(accounts)).toBe(accountId);
  await tick(interval - 1);
  expect(identity).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(identity).toHaveBeenCalledTimes(3);
  await accounts.disconnectAccount({ id: 'github', accountId }, caller);
  await tick(interval);
  expect(identity).toHaveBeenCalledTimes(3);
  await accounts.close();
});

it('L16 AC 37: stagger by account ID and isolate a failed probe without a retry loop', async () => {
  const { accounts, identity, start } = setup();
  const first = await add(accounts);
  identity.mockResolvedValueOnce({ ...who, externalId: '78' });
  const second = await add(accounts);
  const ids = [first, second].sort();
  identity
    .mockClear()
    .mockRejectedValueOnce(new KodaError('core.internal'))
    .mockImplementation(async ({ accountId }) => ({
      ...who,
      externalId: accountId === first ? '77' : '78',
    }));
  start();
  await tick(interval);
  expect(identity.mock.calls.map(([ctx]) => ctx.accountId)).toEqual(ids.slice(0, 1));
  await tick(999);
  expect(identity).toHaveBeenCalledOnce();
  await tick(1);
  expect(identity.mock.calls.map(([ctx]) => ctx.accountId)).toEqual(ids);
  await tick(interval - 1001);
  expect(identity).toHaveBeenCalledTimes(2);
  await accounts.close();
});

it('L16 AC 37: closing aborts a stalled probe before it can expire an account', async () => {
  const { accounts, identity, start } = setup();
  const accountId = await add(accounts);
  let rejectProbe: (error: unknown) => void = () => {};
  identity.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectProbe = reject;
      }),
  );
  start();
  await tick(interval);
  const signal = identity.mock.calls[1]?.[0].signal;
  expect(signal?.aborted).toBe(false);
  await accounts.close();
  expect(signal?.aborted).toBe(true);
  rejectProbe(new KodaError('integrations.account_expired'));
  await tick(interval);
  expect(accounts.account('github', accountId).status).toBe('connected');
  expect(identity).toHaveBeenCalledTimes(2);
});

it('L16 AC 37: manual probes join scheduled work and successful probes keep a six-hour cadence', async () => {
  const { accounts, identity, start } = setup();
  const accountId = await add(accounts);
  start();
  f.t.clock.advance(interval);
  await Promise.all([
    accounts.checkIdle(),
    accounts.checkAccount({ id: 'github', accountId }, caller),
  ]);
  expect(identity).toHaveBeenCalledTimes(2);
  await tick(interval - 1);
  expect(identity).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(identity).toHaveBeenCalledTimes(3);
  await accounts.close();
});

it('L16 AC 37: an old scheduled response cannot expire a reconnected account', async () => {
  const { accounts, identity, start } = setup();
  const id = await add(accounts);
  let rejectProbe: (error: unknown) => void = () => {};
  identity.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectProbe = reject;
      }),
  );
  start();
  await tick(interval);
  const signal = identity.mock.calls[1]?.[0].signal;
  expect(await add(accounts)).toBe(id);
  expect(signal?.aborted).toBe(true);
  rejectProbe(new KodaError('integrations.account_expired'));
  await tick(0);
  expect(accounts.account('github', id).status).toBe('connected');
  await tick(interval);
  expect(identity).toHaveBeenCalledTimes(4);
  await accounts.close();
});

it('L16 AC 37: a successful call shifts a stale timer to the exact new deadline', async () => {
  const { accounts, identity, start } = setup();
  const accountId = await add(accounts);
  start();
  await tick(2000);
  await accounts.withActivity(
    { accountId, integrationId: 'github', tool: 'get' },
    async () => true,
  );
  await tick(interval - 2000);
  expect(identity).toHaveBeenCalledOnce();
  await tick(1999);
  expect(identity).toHaveBeenCalledOnce();
  await tick(1);
  expect(identity).toHaveBeenCalledTimes(2);
  await accounts.close();
});

it('L16 AC 37: a stalled probe holds back the next account only until the bounded timeout', async () => {
  const { accounts, identity, start } = setup();
  await add(accounts);
  identity.mockResolvedValueOnce({ ...who, externalId: '78' });
  await add(accounts);
  identity.mockClear().mockImplementationOnce(() => new Promise(() => {}));
  start();
  await tick(interval);
  await tick(14999);
  expect(identity).toHaveBeenCalledOnce();
  await tick(1);
  expect(identity.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  await tick(0);
  expect(identity).toHaveBeenCalledTimes(2);
  expect(identity.mock.calls[1]?.[0].accountId).not.toBe(identity.mock.calls[0]?.[0].accountId);
  await accounts.close();
});

it('L16 AC 37: a successful manual recovery restores a previously ineligible schedule', async () => {
  const { accounts, identity, start } = setup();
  const accountId = await add(accounts);
  const check = () => accounts.checkAccount({ id: 'github', accountId }, caller);
  identity.mockRejectedValueOnce(new KodaError('integrations.account_expired'));
  expect((await check()).value.status).toBe('expired');
  start();
  await tick(interval);
  expect(identity).toHaveBeenCalledTimes(2);
  expect((await check()).value.status).toBe('connected');
  await tick(interval);
  expect(identity).toHaveBeenCalledTimes(4);
  await accounts.close();
});

it('L16 AC 37: a lock after the timer fires prevents the pending identity request until unlock', async () => {
  const { accounts, identity, start, lock, unlock } = setup();
  await add(accounts);
  start();
  f.t.clock.advance(interval);
  lock();
  await tick(0);
  expect(identity).toHaveBeenCalledOnce();
  unlock();
  await tick(1000);
  expect(identity).toHaveBeenCalledTimes(2);
  await accounts.close();
});
