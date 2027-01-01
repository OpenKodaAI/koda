import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { DeviceView } from '@koda/contracts/views/remote';
import { createHarness, fixtureId } from '../data/test-harness';
import { memoryKeep } from './fake-keep';
import type { PhoneRuntime } from './runtime';
import { confirm } from './biometric';
import { startPhoneSession } from './session';
import { createPhoneStore } from './store';

vi.mock('./biometric', () => ({
  canConfirm: () => Promise.resolve(true),
  confirm: vi.fn(({ challengeId }: { challengeId: string }, credentialId: string) =>
    Promise.resolve({ challengeId, assertion: `proof of ${credentialId}` }),
  ),
}));
vi.mock('./push', () => ({ refreshPush: () => Promise.resolve() }));
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const row = {
  id: 'dev_1',
  name: 'Pixel',
  expiresAt: '2027-01-02T00:00:00.000Z',
  confirmOnDevice: true,
  webauthnRegistered: true,
  scopes: ['read', 'approve'],
} as unknown as DeviceView;

/** A Core whose device rests: each command asks for the person until `remote.verify` came. */
async function setup() {
  let locked = false;
  let serial = 0;
  const verify = vi.fn((_input: unknown) => {
    locked = false;
    return Promise.resolve({ value: { ok: true, verifiedUntil: row.expiresAt }, changeSeq: 0 });
  });
  const revoke = vi.fn((_input: unknown) => Promise.resolve({ value: { ok: true }, changeSeq: 0 }));
  const guard = () => {
    if (!locked) return;
    serial += 1;
    const params = { challengeId: `chl_${serial}`, challenge: `ask-${serial}` };
    throw new KodaError('remote.verification_required', { params });
  };
  const h = createHarness({
    target: 'pwa',
    client: ({ client }) => {
      const { boot, hello } = client.system;
      const agents = {
        ...client.agents,
        pause: async (...args: Parameters<typeof client.agents.pause>) => {
          guard();
          return client.agents.pause(...args);
        },
      };
      const devices = {
        update: async () => {
          guard();
          return { value: row, changeSeq: 0 };
        },
        revoke: async (input: unknown) => {
          guard();
          return revoke(input);
        },
      };
      const principal = 'device:dev_1' as const;
      return {
        ...client,
        agents,
        remote: { verify, devices },
        system: {
          ...client.system,
          hello: async (...args: Parameters<typeof hello>) => ({ ...(await hello(...args)), principal }), // prettier-ignore
          boot: async (...args: Parameters<typeof boot>) => {
            const answer = await boot(...args);
            return { ...answer, hello: { ...answer.hello, principal } };
          },
        },
      } as unknown as typeof client;
    },
  });
  const store = createPhoneStore();
  const keep = memoryKeep();
  const forget = vi.fn(() => Promise.resolve());
  const devices = { read: () => Promise.resolve({ credentialId: 'crd_1' }) };
  const runtime = { store, keep, forget, devices } as unknown as PhoneRuntime;
  const session = startPhoneSession(h.layer, runtime);
  await vi.advanceTimersByTimeAsync(100);
  return { h, store, keep, session, verify, revoke, forget, lock: () => (locked = true) };
}

it('L30 AC 30: a command that needs the person locks the phone, and `remote.verify` opens it without a reload', async () => {
  const { h, session, verify, lock } = await setup();
  expect(h.layer.connection.current.state).toBe('ready');
  lock();
  const id = fixtureId('agt', 'nova');
  await expect(h.layer.runCommand('agents.pause', { id })).rejects.toMatchObject({
    code: 'remote.verification_required',
  });
  expect(h.layer.connection.current.state).toBe('locked');
  expect(h.toasts).toEqual([]);

  await session.unlock();
  // A new question: the first one may be older than its two minutes.
  expect(verify.mock.calls.map(([input]) => input)).toEqual([
    { challengeId: 'chl_2', assertion: 'proof of crd_1' },
  ]);
  expect(h.layer.connection.current.state).toBe('ready');
  expect(h.reloads).toBe(0);
  await h.layer.runCommand('agents.pause', { id });
  h.layer.dispose();
  h.core.dispose();
});

it('R4918: a locked phone stays locked while it has no network, and opens only for the person', async () => {
  const { h, session, lock } = await setup();
  lock();
  const id = fixtureId('agt', 'nova');
  await h.layer.runCommand('agents.pause', { id }).catch(() => undefined);
  h.transport.close();
  expect(h.layer.connection.current).toMatchObject({ state: 'reconnecting', question: {} });
  h.transport.open(h.client, 2);
  await vi.advanceTimersByTimeAsync(100);
  expect(h.layer.connection.current).toMatchObject({ state: 'locked', question: {} });
  await session.unlock();
  expect(h.layer.connection.current.question).toBeUndefined();
  expect(h.layer.connection.current.state).toBe('ready');
  h.layer.dispose();
  h.core.dispose();
});

it('L24 §9: reads its own row at each connection and forgets the data when its access is gone', async () => {
  const { h, store, keep } = await setup();
  expect(store.get().own).toMatchObject({ id: 'dev_1', canApprove: true, confirmOnDevice: true });
  // R5567: `row` has no scope `chat`.
  expect(store.get().own?.canChat).toBe(false);
  expect(keep.all.get('own')).toEqual(store.get().own);
  h.layer.cache.subscribe('agents.list', {}, () => {});
  expect(h.layer.cache.entry('agents.list', {}).snapshot.data).toBeDefined();
  h.layer.connection.setState('unpaired');
  expect(h.layer.cache.entry('agents.list', {}).snapshot.data).toBeUndefined();
  h.layer.dispose();
  h.core.dispose();
});

/** Signs out, and lets the time pass that the last word of the Core may take. */
async function leave({ session, h }: Awaited<ReturnType<typeof setup>>) {
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  const leaving = session.signOut();
  await vi.advanceTimersByTimeAsync(3_000);
  await leaving;
  expect(reload).toHaveBeenCalledOnce();
  h.layer.dispose();
  h.core.dispose();
}

it('R5427: a sign-out of a phone that rested asks for the person, and the computer forgets it', async () => {
  const phone = await setup();
  phone.lock();
  await leave(phone);
  expect(phone.verify).toHaveBeenCalledOnce();
  expect(phone.revoke.mock.calls).toEqual([[{ id: 'dev_1' }]]);
  expect(phone.forget.mock.calls).toEqual([[undefined]]);
});

it('R5427: a person who does not confirm is signed out here and told what the computer keeps', async () => {
  const phone = await setup();
  phone.lock();
  vi.mocked(confirm).mockRejectedValueOnce(new KodaError('remote.webauthn_not_allowed'));
  await leave(phone);
  expect(phone.revoke).not.toHaveBeenCalled();
  expect(phone.forget.mock.calls).toEqual([['listed']]);
});

it('R5427: a sign-out without a connection says that the computer did not hear of it', async () => {
  const phone = await setup();
  phone.h.transport.close();
  await leave(phone);
  expect(phone.revoke).not.toHaveBeenCalled();
  expect(phone.forget.mock.calls).toEqual([['listed']]);
});

it('R5427: the last word of the Core counts when its answer is lost, and a broken line alone does not', async () => {
  for (const word of [true, false]) {
    const phone = await setup();
    phone.revoke.mockImplementationOnce(() => {
      phone.h.transport.close();
      if (word) queueMicrotask(() => phone.h.layer.connection.setState('unpaired'));
      return Promise.reject(new KodaError('rpc.cancelled'));
    });
    await leave(phone);
    expect(phone.forget.mock.calls).toEqual([[word ? undefined : 'listed']]);
  }
});
