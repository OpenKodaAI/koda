import { afterEach, describe, expect, it } from 'vitest';
import { busPaths } from './address';
import { BusError } from './bus';
import { portalDevice } from './device';
import { openSession } from './portal';
import { busAndPortal, option, peer, privateBus, REQUEST, script, SESSION } from './testing';

const open: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

async function rig(told = script()) {
  const all = await busAndPortal(told);
  open.push(all.bus.stop);
  let n = 0;
  return {
    ...all,
    async start(restoreToken?: string) {
      const bus = await all.connect();
      open.push(() => bus.close());
      return openSession(bus, { restoreToken, random: () => `koda_t${(n += 1)}` });
    },
  };
}
const UNSUPPORTED = { code: 'computer.unsupported' };

// The session bus is a program of Linux.
const onLinux = describe.runIf(process.platform === 'linux');

onLinux('the portal of a Wayland session', () => {
  it('asks for keyboard, pointer and one screen, and gives the new token', async () => {
    const t = await rig();
    const session = await t.start('token-1');
    expect(session?.stream).toEqual({
      node: 42,
      position: { x: 0, y: 0 },
      width: 1536,
      height: 864,
    });
    expect(session?.restoreToken).toBe('token-2');
    const [devices] = t.portal.named('SelectDevices');
    expect(option(devices?.body[1], 'types')).toBe(3);
    expect(option(devices?.body[1], 'persist_mode')).toBe(2);
    expect(option(devices?.body[1], 'restore_token')).toBe('token-1');
    const [sources] = t.portal.named('SelectSources');
    expect(option(sources?.body[1], 'types')).toBe(1);
    expect(option(sources?.body[1], 'multiple')).toBe(false);
    await session?.notify('NotifyPointerButton', 'iu', 272, 1);
    expect(t.portal.events).toEqual([['PointerButton', 272, 1]]);
  });

  it('gives null when the person refuses the question or keeps the input', async () => {
    const refused = await rig(script({ code: { Start: 1 } }));
    expect(await refused.start()).toBeNull();
    const without = await rig(script({ devices: 0 }));
    expect(await without.start()).toBeNull();
  });

  it('says that a portal without the interface, or without a pointer, is no portal', async () => {
    const REMOTE = 'org.freedesktop.portal.RemoteDesktop';
    const none = script();
    delete none.properties[`${REMOTE}.version`];
    await expect((await rig(none)).start()).rejects.toMatchObject(UNSUPPORTED);
    const keys = script();
    keys.properties[`${REMOTE}.AvailableDeviceTypes`] = ['u', 1];
    await expect((await rig(keys)).start()).rejects.toMatchObject(UNSUPPORTED);
    const bus = await privateBus();
    open.push(bus.stop);
    const { connectBus } = await import('./bus');
    const alone = await connectBus(bus.env);
    open.push(() => alone.close());
    await expect(
      openSession(alone, { restoreToken: undefined, random: () => 'x' }),
    ).rejects.toMatchObject(UNSUPPORTED);
  });

  it.each(['NoReply', 'TimedOut', 'Disconnected', 'NameHasNoOwner', 'LimitsExceeded', 'Failed'])(
    'L23 §5.4: does not read the error %s as "no portal"',
    async (name) => {
      const t = await rig(script({ propertyError: `org.freedesktop.DBus.Error.${name}` }));
      const failed: unknown = await t.start().catch((error: unknown) => error);
      expect(failed).toBeInstanceOf(BusError);
      expect(failed).not.toMatchObject(UNSUPPORTED);
      // The same desktop a moment later.
      t.portal.told.propertyError = undefined;
      expect(await t.start()).not.toBeNull();
    },
  );

  it('does not hear another process that answers first', async () => {
    const told = script();
    const t = await rig(told);
    const other = await peer(t.bus);
    open.push(() => other.close());
    let lies = 0;
    told.before = ({ member, requestPath, sender }) => {
      if (member !== 'Start') return;
      lies += 1;
      for (const destination of [undefined, sender])
        other.raw.message({
          type: 4,
          serial: other.serial(),
          ...(destination ? { destination } : {}),
          path: requestPath,
          interface: REQUEST,
          member: 'Response',
          signature: 'ua{sv}',
          body: [
            0,
            [
              ['devices', ['u', 3]],
              ['streams', ['a(ua{sv})', [[666, [['size', ['(ii)', [10, 10]]]]]]]],
              ['restore_token', ['s', 'stolen']],
            ],
          ],
        });
      // The portal answers later than the liar.
      const until = Date.now() + 50;
      while (Date.now() < until);
    };
    const session = await t.start();
    expect(lies).toBe(1);
    expect(session?.stream.node).toBe(42);
    expect(session?.restoreToken).toBe('token-2');
    // Nor its end of the session.
    let ended = false;
    session?.onClosed(() => (ended = true));
    for (const path of t.portal.sessions.keys()) other.signal(path, SESSION, 'Closed');
    await session?.notify('NotifyPointerButton', 'iu', 272, 0);
    expect(ended).toBe(false);
  });

  it.each([
    [
      'another path for the request',
      { requestPath: '/org/freedesktop/portal/desktop/request/1_1/x' },
    ],
    ['another session', { sessionHandle: '/org/freedesktop/portal/desktop/session/1_1/x' }],
    ['a size of another type', { stream: [['size', ['(uu)', [1536, 864]]]] }],
    ['a size of zero', { stream: [['size', ['(ii)', [0, 864]]]] }],
    ['no size', { stream: [] }],
    [
      'a window',
      {
        stream: [
          ['source_type', ['u', 2]],
          ['size', ['(ii)', [10, 10]]],
        ],
      },
    ],
    [
      'two screens',
      {
        streams: [
          [1, []],
          [2, []],
        ],
      },
    ],
    ['no screen', { streams: [] }],
    ['an empty token', { token: '' }],
    ['a response of other types', { results: { Start: { signature: 'us', body: [0, 'x'] } } }],
    ['the end of the request', { code: { Start: 2 } }],
    ['the end of the choice', { code: { SelectSources: 2 } }],
  ] as const)('refuses %s', async (_name, change) => {
    const t = await rig(script(structuredClone(change) as never));
    const error: unknown = await t.start().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    // It got as far as the question.
    expect(error).not.toMatchObject(UNSUPPORTED);
  });

  it('fails when the portal goes while the person decides, and hears the end of a session', async () => {
    const told = script({ code: { Start: null } });
    const t = await rig(told);
    told.before = ({ member }) => {
      if (member !== 'Start') return;
      setTimeout(() => t.portal.stop(), 20);
    };
    await expect(t.start()).rejects.toThrow('koda.closed');

    const second = await rig();
    const session = await second.start();
    const ended = new Promise<void>((resolve) => session?.onClosed(resolve));
    second.portal.endSession();
    await ended;
    await expect(session?.notify('NotifyPointerButton', 'iu', 272, 1)).rejects.toThrow();
    expect(second.portal.events).toEqual([]);
  });

  it('has no session without its connection, and an older portal gets no token', async () => {
    const told = script({ token: null });
    told.properties['org.freedesktop.portal.RemoteDesktop.version'] = ['u', 1];
    const t = await rig(told);
    const session = await t.start('token-1');
    expect(session?.restoreToken).toBeUndefined();
    expect(option(t.portal.named('SelectDevices')[0]?.body[1], 'restore_token')).toBeUndefined();
    expect(t.portal.sessions.size).toBe(1);
    for (const close of open.splice(1)) await close();
    await expect.poll(() => t.portal.sessions.size).toBe(0);
  });
});

async function deviceOn(told = script()) {
  const t = await rig(told);
  const session = await t.start();
  if (!session) throw new Error('refused');
  return { ...t, device: portalDevice(session) };
}

onLinux('the pointer and the keyboard of a portal', () => {
  it('sends a click, a chord, a scroll and characters in the numbers of the portal', async () => {
    const { device, portal } = await deviceOn();
    device.move({ x: 100.5, y: 20 });
    device.click('left', 2);
    device.scroll(240, -30);
    device.chord('t', ['control', 'shift']);
    await device.character('ã');
    await device.character('\n');
    await device.character('\u{1F600}');
    await device.settled?.();
    const tap = (symbol: number) => [
      ['KeyboardKeysym', symbol, 1],
      ['KeyboardKeysym', symbol, 0],
    ];
    expect(portal.events).toEqual([
      ['PointerMotionAbsolute', 42, 100.5, 20],
      ...[1, 0, 1, 0].map((down) => ['PointerButton', 272, down]),
      ['PointerAxisDiscrete', 0, -1],
      ['PointerAxisDiscrete', 1, 2],
      ['KeyboardKeysym', 0xffe3, 1],
      ['KeyboardKeysym', 0xffe1, 1],
      ...tap(0x74),
      ['KeyboardKeysym', 0xffe1, 0],
      ['KeyboardKeysym', 0xffe3, 0],
      ...tap(0xe3),
      ...tap(0xff0d),
      ...tap(0x0101f600),
    ]);
  });

  it('stays on the stream, and lets go of what it holds', async () => {
    const { device, portal } = await deviceOn();
    for (const [x, y] of [
      [-1, 0],
      [1536, 0],
      [0, 864],
      [Number.NaN, 0],
    ] as const)
      expect(() => device.move({ x, y })).toThrow('computer.driver_failed');
    device.button('left', true);
    device.releaseAll();
    device.releaseAll();
    await device.settled?.();
    expect(portal.events).toEqual([
      ['PointerButton', 272, 1],
      ['PointerButton', 272, 0],
    ]);
  });

  it('refuses everything after the end of the session', async () => {
    const { device, portal } = await deviceOn();
    device.button('left', true);
    await device.settled?.();
    portal.endSession();
    await expect
      .poll(() => {
        try {
          device.move({ x: 1, y: 1 });
          return 'sent';
        } catch {
          return 'refused';
        }
      })
      .toBe('refused');
    await expect(device.settled?.()).rejects.toThrow('computer.driver_failed');
    device.releaseAll();
  });
});

describe('the address of the session bus', () => {
  it('takes only a socket of this computer', () => {
    const of = (address: string) => busPaths({ DBUS_SESSION_BUS_ADDRESS: address });
    expect(of('unix:path=/run/user/1000/bus')).toEqual(['/run/user/1000/bus']);
    expect(of('unix:abstract=/tmp/dbus-X,guid=ab')).toEqual(['\0/tmp/dbus-X']);
    expect(of('unixexec:path=/bin/sh;unix:path=/a%20b')).toEqual(['/a b']);
    for (const bad of [
      'tcp:host=example.org,port=1',
      'unixexec:path=/bin/sh',
      'unix:path=relative',
      'unix:path=/a%zz',
      'unix:path=/a%00b',
      'launchd:env=X',
    ])
      expect(of(bad), bad).toEqual([]);
    expect(busPaths({ XDG_RUNTIME_DIR: '/run/user/1 0' })).toEqual(['/run/user/1 0/bus']);
    expect(busPaths({})).toEqual([]);
  });
});
