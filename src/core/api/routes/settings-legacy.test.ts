import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError, type KodaError } from '@koda/contracts/errors';
import { tempDir } from '../../kernel/testing';
import { createInProcessClient } from '../client';
import { fakeHostBridge, openTestCore, type TestCoreOptions } from '../testing';

/** L26 §5.4 shortcuts and L30 §5.10.1 legacy import through the real router. */

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => t?.close());

function open(options: TestCoreOptions = {}) {
  t = openTestCore({}, undefined, options);
  return createInProcessClient(t.core);
}

async function failure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

describe('shortcuts (§5.4)', () => {
  it('L26 AC 12: reserved keys, conflicts, replace and the global stop key', async () => {
    const local = open();
    expect(
      (await failure(local.settings.setShortcut({ id: 'new-chat', keys: ['mod', 'Q'] }))).code,
    ).toBe('shortcut.reserved');
    const clash = await failure(local.settings.setShortcut({ id: 'new-chat', keys: ['mod', 'K'] }));
    expect(clash).toMatchObject({
      code: 'shortcut.conflict',
      messageRef: { params: { conflicts: 'quick-search' } },
    });
    const replaced = await local.settings.setShortcut({
      id: 'new-chat',
      keys: ['mod', 'K'],
      replace: true,
    });
    expect(replaced.value.conflicts).toEqual(['quick-search']);
    expect(replaced.value.shortcut.keys).toEqual(['mod', 'K']);
    const list = await local.settings.shortcuts({});
    expect(list.find((s) => s.id === 'quick-search')?.keys).toEqual([]);

    const stop = await failure(
      local.settings.setShortcut({ id: 'stop-computer-use', keys: ['ctrl', 'alt', 'shift', 'K'] }),
    );
    expect(stop).toMatchObject({
      code: 'shortcut.conflict',
      messageRef: { params: { conflicts: 'kill-switch' } },
    });
  });

  it('refuses bad grammar and unknown ids; null restores the default', async () => {
    const local = open();
    expect(
      (await failure(local.settings.setShortcut({ id: 'nope', keys: ['mod', 'J'] }))).code,
    ).toBe('shortcut.invalid');
    expect((await failure(local.settings.setShortcut({ id: 'new-chat', keys: ['J'] }))).code).toBe(
      'shortcut.invalid',
    );
    await local.settings.setShortcut({ id: 'new-chat', keys: ['mod', 'J'] });
    await local.settings.setShortcut({ id: 'new-chat', keys: null });
    const entry = (await local.settings.shortcuts({})).find((s) => s.id === 'new-chat');
    expect(entry).toMatchObject({ keys: null, defaultKeys: { mac: ['mod', 'N'] } });
    expect((await local.settings.all({})).device['shortcuts.overrides']).toEqual({});
  });

  it('swaps the send and newline defaults with sendWith = mod-enter', async () => {
    const local = open();
    await local.settings.set({ key: 'sendWith', value: 'mod-enter' });
    const list = await local.settings.shortcuts({});
    expect(list.find((s) => s.id === 'send')?.defaultKeys.other).toEqual(['mod', 'enter']);
    expect(list.find((s) => s.id === 'newline')?.defaultKeys.other).toEqual(['enter']);
  });

  it('compares with the swapped defaults: binding a swapped default stores no override and conflicts follow them', async () => {
    const local = open();
    await local.settings.set({ key: 'sendWith', value: 'mod-enter' });
    const send = await local.settings.setShortcut({ id: 'send', keys: ['mod', 'enter'] });
    expect(send.value.shortcut.keys).toBeNull();
    expect((await local.settings.all({})).device['shortcuts.overrides']).toEqual({});
    const clash = await failure(
      local.settings.setShortcut({ id: 'attach', keys: ['mod', 'enter'] }),
    );
    expect(clash).toMatchObject({
      code: 'shortcut.conflict',
      messageRef: { params: { conflicts: 'send' } },
    });
  });
});

describe('settings.importLegacy (L30 §5.10.1)', () => {
  it('L26 AC 22 / L30 AC 31: applies real choices, reviews wider ones, and runs once', async () => {
    const local = open();
    const { value } = await local.settings.importLegacy({
      preferences: {
        theme: 'light',
        fontSize: 'big',
        telemetry: true,
        notifications: { sounds: true },
      },
      settings: {
        branchPrefix: 'feat/',
        badge: true,
        permissionMode: 'full-access',
        worktreePath: '~/wt',
        launchAtLogin: true,
        storeLocally: true,
        dndFrom: '23:30',
      },
    });
    expect(value.alreadyImported).toBe(false);
    expect(value.applied).toEqual([
      { key: 'theme', value: 'light' },
      { key: 'notifications.sounds', value: true },
      { key: 'git.branchPrefix', value: 'feat/' },
      { key: 'notifications.doNotDisturb', value: { enabled: false, from: '23:00', to: '08:00' } },
    ]);
    expect(value.skipped).toEqual(
      expect.arrayContaining([
        { key: 'fontSize', reason: 'invalid' },
        { key: 'telemetry', reason: 'unknown' },
        { key: 'badge', reason: 'default' },
        { key: 'permissionMode', reason: 'review' },
        { key: 'worktreePath', reason: 'review' },
        { key: 'launchAtLogin', reason: 'default' },
        { key: 'storeLocally', reason: 'unknown' },
      ]),
    );
    const all = await local.settings.all({});
    expect(all.device.theme).toBe('light');
    expect(all.workspace.permissionMode).toBe('ask');
    expect(all.workspace['git.worktreePath']).toBe('/home/ada/Koda/worktrees');
    expect(await local.settings.legacyReview({})).toEqual([
      { key: 'permissionMode', value: 'full-access' },
      { key: 'git.worktreePath', value: '/home/ada/wt' },
    ]);

    const again = await local.settings.importLegacy({ preferences: { theme: 'dark' } });
    expect(again.value).toEqual({ applied: [], skipped: [], alreadyImported: true });
    expect((await local.settings.all({})).device.theme).toBe('light');
  });

  it('L26 AC 22: dismissLegacyReview empties the review; applying a key removes it', async () => {
    const local = open();
    await local.settings.importLegacy({
      settings: { permissionMode: 'full-access', worktreePath: '~/wt' },
    });
    await local.settings.set({ key: 'permissionMode', value: 'full-access' });
    expect((await local.settings.legacyReview({})).map((e) => e.key)).toEqual(['git.worktreePath']);
    await local.settings.dismissLegacyReview({});
    expect(await local.settings.legacyReview({})).toEqual([]);
  });

  it('imports shortcut overrides through setShortcut checks; a conflicting entry is invalid', async () => {
    const local = open();
    const { value } = await local.settings.importLegacy({
      settings: { shortcutOverrides: { 'new-chat': ['mod', 'J'], 'new-tab': ['mod', 'K'] } },
    });
    expect(value.applied).toEqual([
      { key: 'shortcuts.overrides', value: { 'new-chat': ['mod', 'J'] } },
    ]);
    expect(value.skipped).toContainEqual({ key: 'shortcutOverrides.new-tab', reason: 'invalid' });
  });

  it('reads the UI-phase blobs from main once when a host is attached', async () => {
    const host = fakeHostBridge({
      'legacy.readUiSettings': () => ({
        preferences: JSON.stringify({ state: { density: 'compact' }, version: 0 }),
        origin: 'file://',
      }),
    });
    const local = open({ ports: { hostBridge: host } });
    await expect.poll(async () => (await local.settings.all({})).device.density).toBe('compact');
    const repeat = await local.settings.importLegacy({ preferences: { density: 'comfortable' } });
    expect(repeat.value.alreadyImported).toBe(true);
  });

  it('does not call the legacy reader again after a successful import and restart', async () => {
    const directory = tempDir();
    const host = fakeHostBridge({
      'legacy.readUiSettings': () => ({
        preferences: JSON.stringify({ state: { theme: 'light' }, version: 0 }),
        origin: 'file://',
      }),
    });
    const boot = () => openTestCore({}, directory.path, { ports: { hostBridge: host } });
    try {
      for (let i = 0; i < 2; i++) {
        const instance = boot();
        try {
          const local = createInProcessClient(instance.core);
          await expect.poll(async () => (await local.settings.all({})).device.theme).toBe('light');
        } finally {
          instance.close();
        }
      }
      expect(host.calls.filter((c) => c.method === 'legacy.readUiSettings')).toHaveLength(1);
    } finally {
      directory.cleanup();
    }
  });

  it('L01 §5.3: in safe mode the UI-phase import does not run; the login item is still read', async () => {
    const host = fakeHostBridge({
      'legacy.readUiSettings': () => ({
        preferences: JSON.stringify({ state: { density: 'compact' }, version: 0 }),
        origin: 'file://',
      }),
      'os.getLoginItem': () => ({ openAtLogin: null }),
    });
    t = openTestCore({ safeMode: true }, undefined, { ports: { hostBridge: host } });
    await expect.poll(() => host.calls.map((c) => c.method)).toContain('os.getLoginItem');
    expect(host.calls.map((c) => c.method)).not.toContain('legacy.readUiSettings');
  });
});
