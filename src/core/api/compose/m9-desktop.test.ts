import { onTestFinished, describe, expect, it, vi } from 'vitest';
import { createDesktopHost } from '../../computer';
import { FakeClock } from '../../kernel';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../testing';

const env = { ...process.env };

async function desktopCore(taken: string[] = []) {
  process.env['DISPLAY'] = ':0';
  delete process.env['WAYLAND_DISPLAY'];
  const calls: string[] = [];
  const t = openTestCore({}, undefined, {
    ports: {
      desktop: createDesktopHost({ clock: new FakeClock(0) }),
      hostBridge: fakeHostBridge({
        'vault.anchorRead': () => ({ unsupported: true }),
        'computer.permissions': () => ({ screen: 'unsupported', accessibility: 'unsupported' }),
        'os.globalShortcut.register': ({ accelerator, id }) => {
          // The kill switch has its own shortcut, also without desktop use.
          if (id === 'stop-computer-use') calls.push(`+${id} ${accelerator}`);
          return { ok: !taken.includes(accelerator) };
        },
        'os.globalShortcut.unregister': ({ id }) => {
          calls.push(`-${id}`);
          return { ok: true };
        },
      }),
    },
  });
  onTestFinished(() => {
    t.close();
    process.env = { ...env };
  });
  const client = createInProcessClient(t.core);
  const status = async () => (await client.computer.status({})).desktop;
  return { client, calls, status };
}

describe('desktop use of a Core with main', () => {
  it('L23 AC 4: says whether the system gave the stop hotkey, and holds it only while on', async () => {
    const t = await desktopCore(['Control+Alt+Shift+S']);
    expect(await t.status()).toMatchObject({ platformSupport: 'native', hotkeyRegistered: false });
    expect(t.calls).toEqual([]);
    await t.client.settings.set({ key: 'computer.desktop.enabled', value: true });
    await vi.waitFor(() => expect(t.calls).toEqual(['+stop-computer-use Control+Alt+Shift+S']));
    expect((await t.status()).hotkeyRegistered).toBe(false);
    await t.client.settings.setShortcut({
      id: 'stop-computer-use',
      keys: ['ctrl', 'alt', 'shift', 'X'],
    });
    await vi.waitFor(async () => expect((await t.status()).hotkeyRegistered).toBe(true));
    await t.client.settings.set({ key: 'computer.desktop.enabled', value: false });
    await vi.waitFor(() => expect(t.calls.at(-1)).toBe('-stop-computer-use'));
    expect((await t.status()).hotkeyRegistered).toBe(false);
  });
});
