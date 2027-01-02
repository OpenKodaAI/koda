import { afterEach, describe, expect, it } from 'vitest';
import type { OsPermissionItem } from '@koda/contracts/permissions-bridge';
import type { BridgeParams } from '@koda/contracts/host-bridge';
import type { DesktopPermissions, DesktopPlatform } from '../../computer';
import { testKernel } from '../../kernel/testing';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../testing';
import { buildPermissions } from './m12-permissions';
import type { Kernel } from './types';

const DEVICE = 'device:dev_01JF00000000000000000000AA';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

const ITEMS: OsPermissionItem[] = [
  { kind: 'microphone', state: 'not-determined' },
  { kind: 'screen', state: 'granted' },
  { kind: 'accessibility', state: 'granted' },
  { kind: 'notifications', state: 'unknown' },
];

/** A Core with main beside it, or alone. */
function core(alone = false) {
  const bridge = fakeHostBridge({
    'os.permissions.read': () => ({ items: ITEMS }),
    'os.permissions.request': () => ({ outcome: 'guided' }),
  });
  const t = openTestCore({}, undefined, {
    ...(alone ? {} : { ports: { hostBridge: bridge } }),
    guards: { scopes: { scopesOf: () => ['read', 'manage'] } },
  });
  closers.push(() => t.close());
  return { ...t, bridge, client: createInProcessClient(t.core) };
}

/** The same service with a screen and notifications that do as they are told. */
function service(tested: Partial<DesktopPermissions> = {}, blocked = false) {
  const t = testKernel();
  const asked: BridgeParams<'os.permissions.request'>[] = [];
  const tests: boolean[] = [];
  const topics: string[] = [];
  const bridge = fakeHostBridge({
    'os.permissions.read': () => ({ items: ITEMS }),
    'os.permissions.request'(params) {
      asked.push(params);
      return { outcome: 'guided' };
    },
  });
  const k = {
    ports: { hostBridge: bridge },
    logger: t.logger,
    db: { write: (work: (tx: unknown) => void) => work({}) },
    feed: {
      head: () => 7,
      append: (_tx: unknown, changes: { topic: string }[]) =>
        void topics.push(...changes.map(({ topic }) => topic)),
    },
  } as unknown as Kernel;
  const desktop = {
    permissions({ test }: { test: boolean }) {
      tests.push(test);
      return Promise.resolve({ screen: 'granted', accessibility: 'granted', ...tested });
    },
  } as unknown as DesktopPlatform;
  const built = buildPermissions(k, { desktop, notificationsBlocked: () => blocked });
  return { ...built, asked, tests, topics };
}

describe('L26 §5.14: the permissions of this computer', () => {
  it('L26 AC 30: lists what main reads, and passes on what it did', async () => {
    const t = core();
    expect(await t.client.system.permissions.list({})).toEqual({ items: ITEMS });
    const { value } = await t.client.system.permissions.request({ kind: 'screen', still: true });
    expect(value).toEqual({ outcome: 'guided' });
    expect(t.bridge.calls.at(-1)).toEqual({
      method: 'os.permissions.request',
      params: { kind: 'screen', still: true },
    });
  });

  it('L26 AC 30: has nothing to show without an app beside it', async () => {
    const t = core(true);
    expect(await t.client.system.permissions.list({})).toEqual({ items: [] });
    await expect(t.client.system.permissions.request({ kind: 'screen' })).rejects.toMatchObject({
      code: 'core.no_host',
    });
  });

  it('L26 AC 30: belongs to this computer: no phone reads or asks', async () => {
    const t = core();
    const phone = createInProcessClient(t.core, DEVICE);
    for (const call of [
      phone.system.permissions.list({}),
      phone.system.permissions.request({ kind: 'screen' }),
    ])
      await expect(call).rejects.toMatchObject({ code: 'rpc.forbidden' });
    expect(t.bridge.calls.filter(({ method }) => method.startsWith('os.permissions'))).toEqual([]);
  });

  it('L26 AC 30: says which grant does not work, and asks for that one anew', async () => {
    const t = service({ accessibility: 'stale' });
    const { items } = await t.services.list();
    expect(items).toContainEqual({ kind: 'accessibility', state: 'stale' });
    expect(items).toContainEqual({ kind: 'screen', state: 'granted' });
    // Only reading it moves nothing on the screen.
    expect(t.tests).toEqual([false]);
    await t.services.request({ kind: 'accessibility' });
    await t.services.request({ kind: 'screen' });
    expect(t.asked).toEqual([{ kind: 'accessibility', stale: true }, { kind: 'screen' }]);
  });

  it('L26 AC 30: knows from a refused notification that they are off', async () => {
    const state = async (blocked: boolean) =>
      (await service({}, blocked).services.list()).items.find(
        ({ kind }) => kind === 'notifications',
      )?.state;
    expect(await state(false)).toBe('unknown');
    expect(await state(true)).toBe('denied');
  });

  it('L26 AC 31: tests a new grant, and tells every window', async () => {
    const t = service();
    expect(t.hostMessage({ type: 'os.permissionsChanged' })).toBe(true);
    await expect.poll(() => t.topics).toEqual(['app', 'computer', 'voice']);
    expect(t.tests).toEqual([true]);
    expect(t.hostMessage({ type: 'computer.displaysChanged' })).toBe(false);
  });
});
