import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import type { Activity } from '@koda/contracts/host-bridge';
import { createBridgeHandlers, type HostApi } from './bridge-handlers';
import { FakeMainClock } from './fake-core.test-support';
import type { OsPermissions } from './permissions/permissions';
import { decideQuit, staysAlive } from './quit-gate';
import { mainStrings } from './strings';

function fakeHost() {
  const opened: string[] = [];
  const clipboard = { value: '', cleared: 0 };
  const host: HostApi = {
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
    showItemInFolder: () => undefined,
    openPath: () => Promise.resolve(''),
    trashItem: () => Promise.resolve(),
    vault: {
      backend: () => 'gnome_libsecret',
      asyncAvailable: () => Promise.resolve(true),
      encrypt: (plain) => Promise.resolve(Buffer.from(`enc:${plain}`)),
      decrypt(wrapped) {
        const text = wrapped.toString();
        if (!text.startsWith('enc:')) return Promise.reject(new Error('bad'));
        return Promise.resolve(text.slice(4));
      },
    },
    pickFolder: () => Promise.resolve(null),
    pickFiles: () => Promise.resolve([]),
    pickSave: () => Promise.resolve(null),
    confirm: ({ title }) => Promise.resolve(title.length > 0),
    clipboard: {
      read: () => clipboard.value,
      write: (text) => void (clipboard.value = text),
      clear() {
        clipboard.value = '';
        clipboard.cleared += 1;
      },
    },
    setLoginItem: (open) => ({ ok: true, method: open ? 'login-item' : 'none' }),
    getLoginItem: () => false,
    removeLoginItem: () => ({ ok: true, method: 'login-item' }),
    setThemeSource: () => undefined,
    environment: () => ({ systemLanguages: ['pt-BR', 'en'], reducedMotion: true }),
    appMetrics: () => ({ processes: [], online: false }),
    microphone: {
      state: () => 'not-determined',
      ask: () => Promise.resolve('denied'),
      openSettings: () => Promise.resolve(true),
    },
  };
  const clock = new FakeMainClock();
  const call = createBridgeHandlers({ host, clock, strings: mainStrings('en') });
  return { host, call, opened, clipboard, clock };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('main bridge handlers', () => {
  it('L01 AC 33: os.openExternal refuses blocked schemes with net.blocked_scheme and opens nothing', async () => {
    const { call, opened } = fakeHost();
    const refused: [string, 'server' | 'link'][] = [
      ['file:///tmp/x', 'link'],
      ['file:///tmp/x', 'server'],
      ['smb://h/s', 'link'],
      ['smb://h/s', 'server'],
      ['javascript:x', 'link'],
      ['javascript:x', 'server'],
      ['http://example.com', 'server'],
    ];
    for (const [url, source] of refused) {
      await expect(call('os.openExternal', { url, source }), url).rejects.toMatchObject({
        code: 'net.blocked_scheme',
      });
    }
    expect(opened).toEqual([]);
  });

  it('L01 AC 33: https and loopback http open for both sources; http and mailto for links', async () => {
    const { call, opened } = fakeHost();
    const allowed: [string, 'server' | 'link'][] = [
      ['https://example.com', 'server'],
      ['https://example.com', 'link'],
      ['http://127.0.0.1:5173', 'server'],
      ['http://127.0.0.1:5173', 'link'],
      ['http://example.com', 'link'],
      ['mailto:a@b.c', 'link'],
    ];
    for (const [url, source] of allowed) {
      await expect(call('os.openExternal', { url, source })).resolves.toEqual({ ok: true });
    }
    expect(opened).toEqual(allowed.map(([url]) => url));
  });

  it('L14 AC 16: delegates approved files to native open and trash and reports failures without paths', async () => {
    const { call, host } = fakeHost();
    const path = '/private/temporary/report.html';
    const open = vi.spyOn(host, 'openPath');
    const trash = vi.spyOn(host, 'trashItem');
    await expect(call('os.openPath', { path })).resolves.toEqual({ ok: true });
    await expect(call('os.trashItem', { path })).resolves.toEqual({ ok: true });
    expect(open).toHaveBeenCalledExactlyOnceWith(path);
    expect(trash).toHaveBeenCalledExactlyOnceWith(path);
    open.mockResolvedValue('Unable to open ' + path);
    trash.mockRejectedValue(new Error(path));
    for (const method of ['os.openPath', 'os.trashItem'] as const) {
      const error = await call(method, { path }).catch((err: unknown) => err);
      expect(error).toMatchObject({ code: 'artifact.path_forbidden' });
      expect(JSON.stringify(error)).not.toContain(path);
    }
  });

  it('asks before a page can use the network and offers the localized save dialog', async () => {
    const { call, host } = fakeHost();
    const confirm = vi.spyOn(host, 'confirm').mockResolvedValue(false);
    const save = vi.spyOn(host, 'pickSave');
    const input = {
      titleKey: 'artifact.confirm.page.title',
      detailKey: 'artifact.confirm.page.detail',
      params: { path: 'demo.html' },
    };
    await expect(call('os.confirm', input)).resolves.toEqual({ confirmed: false });
    expect(confirm).toHaveBeenCalledWith({
      title: expect.stringContaining('demo.html'),
      detail: expect.stringContaining('network access'),
      yes: 'Continue',
      no: 'Cancel',
    });
    expect(mainStrings('pt-BR').t('shell.confirm.yes')).toBe('Continuar');
    expect(mainStrings('pt-BR').t(input.detailKey)).toContain('acesso à rede');
    await call('os.pickSave', { titleKey: 'artifact.save.title', defaultName: 'demo.html' });
    expect(save).toHaveBeenCalledWith({ title: 'Save a copy', defaultName: 'demo.html' });
  });

  it('wraps and unwraps the vault key through safeStorage; a foreign wrap is vault.unreadable', async () => {
    const { call } = fakeHost();
    expect(await call('vault.backend', {})).toEqual({
      backend: 'gnome_libsecret',
      asyncAvailable: true,
    });
    const { wrapped } = (await call('vault.wrap', { key: 'a2V5' })) as { wrapped: string };
    expect(await call('vault.unwrap', { wrapped })).toEqual({ key: 'a2V5' });
    await expect(
      call('vault.unwrap', { wrapped: Buffer.from('other').toString('base64') }),
    ).rejects.toMatchObject({ code: 'vault.unreadable' });
  });

  it('writes a secret to the clipboard and clears it after clearAfterMs, unless it changed', async () => {
    const { call, clipboard, clock } = fakeHost();
    await call('os.clipboardWriteSecret', { value: 'sk-secret', clearAfterMs: 30_000 });
    expect(clipboard.value).toBe('sk-secret');
    clock.advance(30_000);
    await flush();
    expect(clipboard).toEqual({ value: '', cleared: 1 });

    await call('os.clipboardWriteSecret', { value: 'sk-secret', clearAfterMs: 30_000 });
    clipboard.value = 'something the user copied';
    clock.advance(30_000);
    await flush();
    expect(clipboard.value).toBe('something the user copied');
  });

  it('L16 §5.1.1: gives the clipboard to the Core only when all of it has the shape', async () => {
    const { call, clipboard } = fakeHost();
    const shape = 'github_pat_\\w{20,300}|ghp_\\w{36}';
    const token = 'ghp_' + 'a'.repeat(36);
    for (const [held, text] of [
      [` ${token}\n`, token],
      [`my token is ${token}`, null],
      [`${token}\n${token}`, null],
      ['a private note', null],
      ['', null],
      ['ghp_' + 'a'.repeat(9_000), null],
    ] as const) {
      clipboard.value = held;
      expect(await call('os.clipboardMatch', { shape })).toEqual({ text });
      // Looking changes nothing for the person.
      expect(clipboard.value).toBe(held);
    }
  });

  it('passes the isolated legacy reader result to the Core', async () => {
    const { host, call } = fakeHost();
    const data = { preferences: '{"state":{"theme":"light"}}', origin: 'file://' };
    Object.assign(host, { readLegacySettings: async () => data });
    expect(await call('legacy.readUiSettings', {})).toEqual(data);
  });

  it('takes each answer of the updater and the crash reports that somebody has', async () => {
    const { host, clock } = fakeHost();
    const release = { 'crash.uploadStatus': () => Promise.resolve({ queued: 3 }) };
    const call = createBridgeHandlers({ host, clock, strings: mainStrings('en'), release });
    expect(await call('crash.uploadStatus', {})).toEqual({ queued: 3 });
    await expect(call('update.goBack', {})).rejects.toMatchObject({ code: 'core.internal' });
  });

  it('L14 §5.5: reads the microphone, asks for it, and opens its page', async () => {
    const { call } = fakeHost();
    expect(await call('os.microphone', { action: 'read' })).toEqual({
      state: 'not-determined',
      openedSettings: false,
    });
    expect(await call('os.microphone', { action: 'ask' })).toEqual({
      state: 'denied',
      openedSettings: false,
    });
    expect(await call('os.microphone', { action: 'settings' })).toEqual({
      state: 'not-determined',
      openedSettings: true,
    });
  });

  it('L26 §5.14: answers about the permissions once the app is ready', async () => {
    const { host, clock, call: early } = fakeHost();
    expect(await early('os.permissions.read', {})).toEqual({ items: [] });
    expect(await early('os.permissions.request', { kind: 'screen' })).toEqual({
      outcome: 'unavailable',
    });
    const guide: OsPermissions = {
      handlers: {
        'os.permissions.read': () =>
          Promise.resolve({ items: [{ kind: 'screen', state: 'denied' }] }),
        'os.permissions.request': () => Promise.resolve({ outcome: 'guided' }),
      },
      requestForComputer: () => Promise.resolve({ openedSettings: true, relaunchRequired: true }),
      microphoneSettings: () => Promise.resolve(false),
    };
    const call = createBridgeHandlers({
      ...{ host, clock, strings: mainStrings('en') },
      permissions: () => guide,
    });
    expect(await call('os.permissions.read', {})).toEqual({
      items: [{ kind: 'screen', state: 'denied' }],
    });
    expect(await call('os.permissions.request', { kind: 'screen', stale: true })).toEqual({
      outcome: 'guided',
    });
    // The page of the microphone comes with the guide beside it.
    expect(await call('os.microphone', { action: 'settings' })).toMatchObject({
      openedSettings: false,
    });
  });

  it('answers os.environment, legacy.readUiSettings (absent) and power.cancelAllWakes', async () => {
    const { call } = fakeHost();
    expect(await call('os.environment', {})).toEqual({
      systemLanguages: ['pt-BR', 'en'],
      reducedMotion: true,
    });
    expect(await call('legacy.readUiSettings', {})).toBeNull();
    expect(await call('power.cancelAllWakes', {})).toEqual({ ok: true, removed: 0 });
    expect(await call('os.setLoginItem', { openAtLogin: true })).toEqual({
      ok: true,
      method: 'login-item',
    });
    expect(await call('os.getLoginItem', {})).toEqual({ openAtLogin: false });
  });
});

const idle: Activity = {
  runningRuns: 0,
  waitingRuns: 0,
  queuedRuns: 0,
  heldRuns: 0,
  activeTerminals: 0,
  activeComputerUse: false,
  keepAwake: false,
};
const running: Activity = { ...idle, runningRuns: 1, keepAwake: true };

describe('quit gate (L01 §5.5)', () => {
  const base = { confirmClose: true, platform: 'linux' as const };

  it('asks only when active and confirmClose is on', () => {
    expect(decideQuit({ ...base, trigger: 'quit', activity: running })).toEqual({ kind: 'ask' });
    expect(
      decideQuit({ ...base, trigger: 'quit', activity: running, confirmClose: false }),
    ).toMatchObject({ kind: 'drain', reason: 'quit', deadlineMs: 15_000 });
    expect(decideQuit({ ...base, trigger: 'quit', activity: idle })).toMatchObject({
      kind: 'drain',
    });
    expect(decideQuit({ ...base, trigger: 'quit', activity: undefined })).toMatchObject({
      kind: 'drain',
    });
  });

  it('OS shutdown drains with 5 s and no dialog', () => {
    expect(decideQuit({ ...base, trigger: 'os-shutdown', activity: running })).toEqual({
      kind: 'drain',
      reason: 'os-shutdown',
      deadlineMs: 5_000,
    });
  });

  it('closing the last window stays alive while work exists, else quits (macOS: dock)', () => {
    const held = { ...idle, heldRuns: 1 };
    expect(staysAlive(held)).toBe(true);
    expect(decideQuit({ ...base, trigger: 'last-window-closed', activity: held })).toEqual({
      kind: 'stay-alive',
    });
    expect(decideQuit({ ...base, trigger: 'last-window-closed', activity: idle })).toMatchObject({
      kind: 'drain',
    });
    expect(
      decideQuit({ ...base, platform: 'darwin', trigger: 'last-window-closed', activity: idle }),
    ).toEqual({ kind: 'stay-in-dock' });
  });
});

describe('messages declared before their package (M7 and M9 freezes)', () => {
  it('refuses each one instead of inventing an answer', async () => {
    const { call } = fakeHost();
    const calls: Parameters<typeof call>[] = [
      ['os.idleTime', {}],
      ['tray.setState', { activity: idle, killSwitchEngaged: false }],
      ['os.setBadge', { count: 1 }],
      ['notify.show', { id: 'inb_1', titleKey: 'k', href: '/inbox', silent: true }],
      ['notify.withdraw', { id: 'inb_1' }],
      ['power.scheduleWake', { at: '2026-12-29T09:00:00.000Z' }],
      ['power.cancelWake', {}],
      ['computer.displays', {}],
      ['computer.startDriver', {}],
      ['computer.wasInjected', { at: 0 }],
    ];
    for (const [method, params] of calls)
      await expect(call(method, params), method).rejects.toMatchObject({ code: 'core.internal' });
  });
});

describe('main strings', () => {
  it('uses pt-BR for Portuguese locales and fills params', () => {
    expect(mainStrings('pt-PT').t('shell.blocked.detail', { pid: 7 })).toBe(
      'Esta pasta de dados está em uso pelo koda-core (pid 7).',
    );
    expect(mainStrings('en-GB').t('shell.updating')).toBe('Updating your data…');
    expect(mainStrings('en').t('unknown.key')).toBe('unknown.key');
  });
});
