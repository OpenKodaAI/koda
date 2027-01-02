import type { OsPermission } from '@koda/contracts/views/permissions';
import { describe, expect, it } from 'vitest';
import type { Step } from './guide';
import { createOsPermissions } from './permissions';
import type { PermissionSystem } from './sources';

function fixture(more: Partial<PermissionSystem> = {}, opens = true) {
  const log: string[] = [];
  const guides: Step[][] = [];
  const system = {
    platform: 'darwin',
    screen: () => 'denied',
    screenNow: () => Promise.resolve(false),
    accessibility: () => false,
    microphone: {
      state: () => 'not-determined' as const,
      ask() {
        log.push('ask microphone');
        return Promise.resolve('granted' as const);
      },
      openSettings() {
        log.push('microphone settings');
        return Promise.resolve(true);
      },
    },
    loginItem: () => 'off' as const,
    folders() {
      log.push('read folders');
      return Promise.resolve('denied' as const);
    },
    touchNetwork() {
      log.push('touch network');
      return Promise.resolve();
    },
    ...more,
  };
  const permissions = createOsPermissions({
    system,
    guide: () => ({
      start(steps, still) {
        guides.push([...steps]);
        if (still) log.push('still');
        return Promise.resolve(opens);
      },
    }),
    openNotifications() {
      log.push('notification settings');
      return Promise.resolve(true);
    },
    changed: () => void log.push('changed'),
    restart: () => void log.push('restart'),
  });
  const read = async () =>
    Object.fromEntries(
      (await permissions.handlers['os.permissions.read']({})).items.map(({ kind, state }) => [
        kind,
        state,
      ]),
    );
  const request = async (kind: OsPermission, how = {}) =>
    (await permissions.handlers['os.permissions.request']({ kind, ...how })).outcome;
  return { log, guides, permissions, read, request };
}

describe('what is there', () => {
  it('lists what macOS says, and says nothing more', async () => {
    expect(await fixture().read()).toEqual({
      microphone: 'not-determined',
      screen: 'denied',
      accessibility: 'denied',
      notifications: 'unknown',
      files: 'unknown',
      localNetwork: 'unknown',
      loginItem: 'off',
    });
  });

  it('knows that macOS allows the screen only to the next Koda', async () => {
    const t = fixture({ screenNow: () => Promise.resolve(true) });
    expect((await t.read())['screen']).toBe('needs-restart');
    expect(await t.request('screen')).toBe('restarting');
    expect(t.log).toEqual(['restart']);
  });

  it('asks for no second process once the screen is there', async () => {
    const t = fixture({
      screen: () => 'granted',
      screenNow: () => Promise.reject(new Error('not needed')),
    });
    expect((await t.read())['screen']).toBe('granted');
  });

  it('has only the two of Windows there, and none on Linux', async () => {
    expect(await fixture({ platform: 'win32' }).read()).toEqual({
      microphone: 'not-determined',
      notifications: 'unknown',
    });
    expect(await fixture({ platform: 'linux' }).read()).toEqual({});
  });

  it('leaves out a login item that nobody can read', async () => {
    expect(await fixture({ loginItem: () => null }).read()).not.toHaveProperty('loginItem');
    expect((await fixture({ loginItem: () => 'blocked' }).read())['loginItem']).toBe('denied');
  });
});

describe('asking', () => {
  it('L26 AC 31: asks the system first for the microphone, and leads to the switch after a refusal', async () => {
    const first = fixture();
    expect(await first.request('microphone')).toBe('asked');
    expect(first.log).toEqual(['ask microphone', 'changed']);
    expect(first.guides).toEqual([]);

    const refused = fixture({
      microphone: {
        state: () => 'denied',
        ask: () => Promise.reject(new Error('macOS asks once')),
        openSettings: () => Promise.resolve(true),
      },
    });
    expect(await refused.request('microphone')).toBe('guided');
    expect(refused.guides).toEqual([[{ kind: 'microphone', stale: false }]]);
  });

  it('L26 AC 31: asks for control and for the screen together, the screen last', async () => {
    const steps = [
      { kind: 'accessibility', stale: false },
      { kind: 'screen', stale: false },
    ];
    for (const kind of ['screen', 'accessibility'] as const) {
      const t = fixture();
      expect(await t.request(kind, { still: true })).toBe('guided');
      expect(t.guides).toEqual([steps]);
      expect(t.log).toEqual(['still']);
    }
    const half = fixture({ accessibility: () => true });
    await half.request('screen');
    expect(half.guides).toEqual([[{ kind: 'screen', stale: false }]]);
  });

  it('asks again for a grant that does not work', async () => {
    const t = fixture({ accessibility: () => true, screen: () => 'granted' });
    expect(await t.request('accessibility')).toBe('granted');
    expect(t.guides).toEqual([]);
    expect(await t.request('accessibility', { stale: true })).toBe('guided');
    expect(t.guides).toEqual([[{ kind: 'accessibility', stale: true }]]);
  });

  it('reads the folders to ask for them, and then knows the answer', async () => {
    const t = fixture();
    expect(await t.request('files')).toBe('asked');
    await Promise.resolve();
    expect((await t.read())['files']).toBe('denied');
    expect(await t.request('files')).toBe('guided');
    expect(t.log.filter((line) => line === 'read folders')).toHaveLength(1);
  });

  it('lets macOS ask for the network once, and then opens its page', async () => {
    const t = fixture();
    expect(await t.request('localNetwork')).toBe('asked');
    expect(await t.request('localNetwork')).toBe('guided');
    expect(t.log).toEqual(['touch network', 'changed']);
  });

  it('opens the pages of Windows', async () => {
    const t = fixture({ platform: 'win32' });
    expect(await t.request('microphone')).toBe('opened');
    expect(await t.request('notifications')).toBe('opened');
    expect(await t.request('screen')).toBe('unavailable');
    expect(t.log).toEqual(['microphone settings', 'notification settings']);
  });

  it('has nothing for a switch of Koda, a managed Mac, or settings that do not open', async () => {
    expect(await fixture().request('loginItem')).toBe('unavailable');
    expect(await fixture({ screen: () => 'restricted' }).request('screen')).toBe('unavailable');
    expect(await fixture({}, false).request('accessibility')).toBe('unavailable');
  });
});

it('answers the older calls of computer use and of the microphone', async () => {
  const t = fixture({ accessibility: () => true });
  await expect(t.permissions.requestForComputer('screen')).resolves.toEqual({
    openedSettings: true,
    relaunchRequired: true,
  });
  await expect(t.permissions.microphoneSettings()).resolves.toBe(true);
  expect(t.guides.at(-1)).toEqual([{ kind: 'microphone', stale: false }]);
  const windows = fixture({ platform: 'win32' });
  await expect(windows.permissions.microphoneSettings()).resolves.toBe(true);
  expect(windows.log).toEqual(['microphone settings']);
});
