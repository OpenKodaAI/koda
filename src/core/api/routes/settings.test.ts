import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError, type KodaError } from '@koda/contracts/errors';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { Principal } from '@koda/contracts/principal';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient } from '../client';
import { fakeHostBridge, openTestCore, type TestCoreOptions } from '../testing';

/** L26 §3, §5.1: `settings.set`, `settings.reset`, `settings.all` through the real router. */

const DEVICE_A: Principal = 'device:dev_01JF00000000000000000000AA';

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => t?.close());

function open(options: TestCoreOptions = {}, scopes: DeviceScope[] = ['read', 'manage']) {
  t = openTestCore({}, undefined, {
    ...options,
    guards: { scopes: { scopesOf: () => scopes } },
  });
  const core = t.core;
  return {
    local: createInProcessClient(core),
    as: (principal: Principal): KodaClient => createInProcessClient(core, principal),
    core,
  };
}

async function failure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

function rowCount(key: string): number {
  const raw = t?.core.settings.get(key);
  return raw === undefined ? 0 : 1;
}

describe('settings.set validation', () => {
  it('L26 AC 2: an out-of-range value, an unknown key and a removed key are refused', async () => {
    const { local } = open();
    const range = await failure(local.settings.set({ key: 'fontSize', value: 16 }));
    expect(range.code).toBe('settings.invalid_value');
    expect(range.detail).toContain('(root)');
    expect((await failure(local.settings.set({ key: 'nope', value: 1 }))).code).toBe(
      'settings.unknown_key',
    );
    expect((await failure(local.settings.set({ key: 'telemetry', value: true }))).code).toBe(
      'settings.unknown_key',
    );
  });

  it('L26 AC 3: setting a key to its default deletes its row and reads the default', async () => {
    const { local } = open();
    await local.settings.set({ key: 'confirmClose', value: false });
    expect(rowCount('confirmClose')).toBe(1);
    const result = await local.settings.set({ key: 'confirmClose', value: true });
    expect(result.value).toEqual({ key: 'confirmClose', value: true });
    expect(rowCount('confirmClose')).toBe(0);
    expect((await local.settings.all({})).workspace.confirmClose).toBe(true);
  });

  it('L26 AC 4: device values of one principal are invisible to another', async () => {
    const { local, as } = open();
    await as(DEVICE_A).settings.set({ key: 'locale', value: 'pt-BR' });
    await as(DEVICE_A).settings.set({ key: 'theme', value: 'light' });
    await local.settings.set({ key: 'theme', value: 'dark' });
    expect((await local.settings.all({})).device).toMatchObject({ locale: 'en', theme: 'dark' });
    expect((await as(DEVICE_A).settings.all({})).device).toMatchObject({
      locale: 'pt-BR',
      theme: 'light',
      timeFormat: '24h',
    });
  });

  it('L26 AC 5: policy L is local-only for a device; policy S is forbidden for everyone', async () => {
    const { local, as } = open();
    const device = await failure(as(DEVICE_A).settings.set({ key: 'launchAtLogin', value: true }));
    expect(device).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'local_only' } },
    });
    const flag = await failure(local.settings.set({ key: 'runtimes.codex', value: true }));
    expect(flag.code).toBe('settings.forbidden');
  });

  it('L26 AC 6: changing locale emits settings.changed and leaves agentLocale unchanged', async () => {
    const { local, core } = open();
    const changes: unknown[] = [];
    core.bus.on('settings.changed', (payload) => changes.push(payload));
    const before = (await local.settings.all({})).workspace.agentLocale;
    const result = await local.settings.set({ key: 'locale', value: 'pt-BR' });
    expect(changes).toEqual([{ key: 'locale', scope: 'device', principal: 'local-desktop' }]);
    expect(result.changeSeq).toBe(core.feed.head());
    expect((await local.settings.all({})).workspace.agentLocale).toBe(before);
  });

  it('L26 AC 20: hosts.* and computer.* ranges are enforced; hosts.* is local-only', async () => {
    const { local, as } = open();
    for (const [key, value] of [
      ['hosts.maxOfflineHours', 0],
      ['computer.desktop.typeDelayMs', 51],
    ] as const) {
      expect((await failure(local.settings.set({ key, value }))).code, key).toBe(
        'settings.invalid_value',
      );
    }
    const device = await failure(
      as(DEVICE_A).settings.set({ key: 'hosts.maxOfflineHours', value: 12 }),
    );
    expect(device).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'local_only' } },
    });
  });

  it('L26 AC 23: crash upload is off by default, local-only, and refuses http off loopback', async () => {
    const { local, as } = open();
    expect((await local.settings.all({})).workspace['diagnostics.crashUpload.enabled']).toBe(false);
    const device = await failure(
      as(DEVICE_A).settings.set({ key: 'diagnostics.crashUpload.enabled', value: true }),
    );
    expect(device.code).toBe('rpc.forbidden');
    const http = await failure(
      local.settings.set({
        key: 'diagnostics.crashUpload.endpoint',
        value: 'http://sentry.example.com/1',
      }),
    );
    expect(http.code).toBe('settings.invalid_value');
    await local.settings.set({
      key: 'diagnostics.crashUpload.endpoint',
      value: 'http://127.0.0.1:9000/1',
    });
  });
});

describe('settings.reset', () => {
  it('L26 AC 25: S keys are forbidden; a device mixing an L key is refused atomically', async () => {
    const { local, as } = open();
    expect((await failure(local.settings.reset({ keys: ['onboarding.completedAt'] }))).code).toBe(
      'settings.forbidden',
    );
    expect(
      (await failure(local.settings.reset({ keys: ['guardrails.limits.identicalCalls'] }))).code,
    ).toBe('settings.forbidden');
    await as(DEVICE_A).settings.set({ key: 'theme', value: 'light' });
    const mixed = await failure(as(DEVICE_A).settings.reset({ keys: ['theme', 'launchAtLogin'] }));
    expect(mixed).toMatchObject({
      code: 'rpc.forbidden',
      messageRef: { params: { reason: 'local_only' } },
    });
    expect((await as(DEVICE_A).settings.all({})).device.theme).toBe('light');
  });

  it('L26 AC 25: absent keys reset every device key of the caller, and only the caller', async () => {
    const { local, as } = open();
    await local.settings.set({ key: 'density', value: 'compact' });
    await as(DEVICE_A).settings.set({ key: 'density', value: 'compact' });
    const { value } = await as(DEVICE_A).settings.reset({});
    expect(value.reset).toContain('density');
    expect(value.reset).not.toContain('timezone');
    expect((await as(DEVICE_A).settings.all({})).device.density).toBe('comfortable');
    expect((await local.settings.all({})).device.density).toBe('compact');
  });

  it('refuses the whole call when one key is unknown', async () => {
    const { local } = open();
    await local.settings.set({ key: 'density', value: 'compact' });
    const error = await failure(local.settings.reset({ keys: ['density', 'nope'] }));
    expect(error.code).toBe('settings.unknown_key');
    expect((await local.settings.all({})).device.density).toBe('compact');
  });
});

describe('main-side effects', () => {
  it('L26 AC 7: launchAtLogin calls main with openAtLogin, and false removes it', async () => {
    const host = fakeHostBridge({ 'os.setLoginItem': () => ({ ok: true, method: 'fake' }) });
    const { local } = open({ ports: { hostBridge: host } });
    await local.settings.set({ key: 'launchAtLogin', value: true });
    await local.settings.set({ key: 'launchAtLogin', value: false });
    const calls = host.calls.filter((c) => c.method === 'os.setLoginItem');
    expect(calls.map((c) => c.params)).toEqual([{ openAtLogin: true }, { openAtLogin: false }]);
    expect((await local.settings.all({})).workspace.launchAtLogin).toBe(false);
  });

  it('L26 §6: a login item main cannot set leaves the value unchanged', async () => {
    const host = fakeHostBridge({ 'os.setLoginItem': () => ({ ok: false, method: 'autostart' }) });
    const { local } = open({ ports: { hostBridge: host } });
    const error = await failure(local.settings.set({ key: 'launchAtLogin', value: true }));
    expect(error).toMatchObject({
      code: 'settings.precondition',
      messageRef: { params: { key: 'launchAtLogin', reason: 'login_item' } },
    });
    expect((await local.settings.all({})).workspace.launchAtLogin).toBe(false);
  });

  it('applies the local desktop theme through main, not a device theme', async () => {
    const host = fakeHostBridge({ 'os.setThemeSource': () => ({ ok: true }) });
    const { local, as } = open({ ports: { hostBridge: host } });
    await as(DEVICE_A).settings.set({ key: 'theme', value: 'light' });
    await local.settings.set({ key: 'theme', value: 'dark' });
    const calls = host.calls.filter((c) => c.method === 'os.setThemeSource');
    expect(calls.map((c) => c.params)).toEqual([{ source: 'dark' }]);
  });
});
