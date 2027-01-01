import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeHostBridge } from '../api/testing';
import { migratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { createGlobalShortcuts, toAccelerator } from './global-shortcuts';
import type { SettingChange } from './ports';
import { createSettingsStore } from './store';

const open: { close(): void }[] = [];
afterEach(() => {
  for (const t of open.splice(0)) t.close();
});

const ID = 'stop-computer-use';
const OWNER = 'local-desktop';
const DEFAULT = 'Control+Alt+Shift+S';

function setup(answer: (accelerator: string) => boolean = () => true, platform = 'win32') {
  const t = migratedTestDb();
  open.push(t);
  const calls: string[] = [];
  const host = fakeHostBridge({
    'os.globalShortcut.register': ({ accelerator }) => {
      calls.push('+' + accelerator);
      return { ok: answer(accelerator) };
    },
    'os.globalShortcut.unregister': ({ accelerator }) => {
      calls.push('-' + accelerator);
      return { ok: true };
    },
  });
  const store = createSettingsStore(t);
  const listeners = new Set<(change: SettingChange) => void>();
  const globals = createGlobalShortcuts({ ...t, host, store, listeners, platform });
  const bind = (overrides: Record<string, string[]>) => {
    t.db.write((tx) => store.putDevice(tx, OWNER, 'shortcuts.overrides', overrides));
    for (const listener of listeners)
      listener({ key: 'shortcuts.overrides', scope: 'device', principal: OWNER });
  };
  const announced = () =>
    t.db.conn
      .prepare("select count(*) from change_feed where topic = 'settings'")
      .pluck()
      .get() as number;
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  return { calls, globals, bind, announced, settled };
}

describe('R4732: global shortcuts', () => {
  it('names the keys as main reads them', () => {
    expect(toAccelerator(['ctrl', 'alt', 'shift', 'K'])).toBe('Control+Alt+Shift+K');
  });

  it.each([
    ['darwin', 'Control+Alt+CommandOrControl+K'],
    ['win32', DEFAULT],
  ])('asks for the default of the system: %s', async (platform, accelerator) => {
    const { calls, globals, settled } = setup(undefined, platform);
    globals.hold(ID);
    await settled();
    expect(calls).toEqual(['+' + accelerator]);
  });

  it('gives the old keys back first, so two shortcuts can change places', async () => {
    const { calls, globals, bind, settled } = setup();
    globals.hold(ID);
    globals.hold('kill-switch');
    await settled();
    calls.length = 0;
    bind({ [ID]: ['ctrl', 'alt', 'shift', 'K'], 'kill-switch': ['ctrl', 'alt', 'shift', 'S'] });
    await settled();
    const kill = 'Control+Alt+Shift+K';
    expect(calls).toEqual(['-' + DEFAULT, '-' + kill, '+' + kill, '+' + DEFAULT]);
    calls.length = 0;
    bind({ [ID]: [], 'kill-switch': ['ctrl', 'alt', 'shift', 'S'] });
    await settled();
    expect(calls).toEqual(['-' + kill]);
  });

  it('tells of keys that another app holds until other keys are set or it lets go', async () => {
    let free = false;
    const { globals, bind, announced, settled } = setup(() => free);
    globals.hold(ID);
    await settled();
    expect(globals.problem(ID)).toBe('taken');
    expect(announced()).toBe(1);
    bind({ [ID]: [] });
    expect(globals.problem(ID)).toBeUndefined();
    await settled();
    bind({});
    await settled();
    expect(globals.problem(ID)).toBe('taken');

    free = true;
    const before = announced();
    bind({ 'new-chat': ['mod', 'J'] });
    await settled();
    expect(globals.problem(ID)).toBeUndefined();
    expect(announced()).toBe(before + 1);
  });

  it('no answer of main is no problem of the keys', async () => {
    const { globals, announced, settled } = setup(() => {
      throw new KodaError('core.no_host');
    });
    globals.hold(ID);
    await settled();
    expect(globals.problem(ID)).toBeUndefined();
    expect(announced()).toBe(0);
  });

  it('L23 AC 4: keys count only when the system gave them', async () => {
    const taken = new Set([DEFAULT]);
    const { globals, bind, settled } = setup((accelerator) => !taken.has(accelerator));
    const changed = vi.fn();
    const hold = globals.hold(ID, changed);
    await settled();
    expect(hold.registered()).toBe(false);
    bind({ [ID]: ['ctrl', 'alt', 'J'] });
    await settled();
    expect(hold.registered()).toBe(true);
    // A change to refused keys: the settings show them, and they do not work.
    bind({ [ID]: ['ctrl', 'alt', 'shift', 'S'] });
    expect(hold.registered()).toBe(false);
    await settled();
    expect(hold.registered()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('gives the keys back when they are released', async () => {
    const { calls, globals, settled } = setup();
    const hold = globals.hold(ID);
    await settled();
    hold.release();
    await settled();
    expect(calls).toEqual(['+' + DEFAULT, '-' + DEFAULT]);
    expect(hold.registered()).toBe(false);
    globals.hold(ID);
    await settled();
    expect(calls.at(-1)).toBe('+' + DEFAULT);
  });

  it('asks for nothing after its release', async () => {
    const { calls, globals, bind, settled } = setup();
    globals.hold(ID).release();
    bind({ [ID]: ['ctrl', 'alt', 'J'] });
    await settled();
    expect(calls).toEqual([]);
  });
});
