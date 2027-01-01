import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BridgeParams, CoreToMainMethod } from '@koda/contracts/host-bridge';
import { FakeClock, KodaError } from '../../kernel';
import { createDesktopHost, LOST_GRACE_MS, type MainBridge } from './host';
import { createDesktopPlatform, supportOf } from './platform';
import { fakeDriverPort } from './testing';

const FAILED = { code: 'computer.driver_failed' };
const SESSION = 'cus_01J00000000000000000000001' as const;

function bridgeOf(answers: Partial<Record<CoreToMainMethod, (params: never) => unknown>>) {
  const calls: { method: string; params: unknown }[] = [];
  const bridge: MainBridge = {
    async call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>) {
      calls.push({ method, params });
      const answer = answers[method];
      if (!answer) throw new KodaError('core.internal', { detail: method });
      return (await answer(params as never)) as never;
    },
  };
  return { bridge, calls };
}

const SCREEN = {
  id: '1',
  label: '',
  primary: true,
  x: 0,
  y: 0,
  widthPx: 1280,
  heightPx: 800,
  scale: 1,
};

function setup() {
  const clock = new FakeClock(0);
  const desktop = createDesktopHost({ clock });
  let epoch = 1;
  const { bridge, calls } = bridgeOf({
    'computer.startDriver': () => ({ driverEpoch: epoch }),
    'computer.indicator.hide': () => ({ ok: true }),
  });
  const host = desktop.host(bridge);
  const lost = vi.fn();
  host.onDriverLost(lost);
  return {
    clock,
    desktop,
    host,
    calls,
    lost,
    next: () => void (epoch += 1),
    async driver(peer = fakeDriverPort()) {
      desktop.inbox.driverPort(epoch, peer.port);
      return { peer, input: await host.driver('robotjs', SCREEN) };
    },
  };
}

describe('the driver of the Core', () => {
  it('waits for the port of the driver that main started', async () => {
    const t = setup();
    const peer = fakeDriverPort();
    const input = t.host.driver('robotjs', SCREEN);
    await Promise.resolve();
    t.desktop.inbox.driverPort(1, peer.port);
    await (await input).click({ x: 1, y: 2 }, 'left', 2);
    expect(peer.asked).toEqual([
      { id: 1, op: 'open', backend: 'robotjs' },
      { id: 2, op: 'click', at: { x: 1, y: 2 }, button: 'left', count: 2 },
    ]);
  });

  it('gives up when no port comes', async () => {
    const t = setup();
    const input = t.host.driver('robotjs', SCREEN);
    const checked = expect(input).rejects.toMatchObject(FAILED);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    t.clock.advance(5_000);
    await checked;
  });

  it('refuses the port of an older driver', async () => {
    const t = setup();
    t.next();
    const { input } = await t.driver();
    const old = fakeDriverPort();
    t.desktop.inbox.driverPort(1, old.port);
    expect(old.state.closed).toBe(true);
    await input.move({ x: 1, y: 1 });
  });

  it('passes the refusal of the driver on, and nothing it does not know', async () => {
    const t = setup();
    const { input } = await t.driver(
      fakeDriverPort(({ op }) => (op === 'click' ? 'computer.self_target' : {})),
    );
    await expect(input.click({ x: 1, y: 1 }, 'left', 1)).rejects.toMatchObject({
      code: 'computer.self_target',
    });
    // `{}` is no cursor.
    await expect(input.cursor()).rejects.toMatchObject(FAILED);
    await expect(input.move({ x: 1, y: 1 })).rejects.toMatchObject(FAILED);
  });

  it('L23 AC 39: a driver that dies fails its calls at once and is reported', async () => {
    const t = setup();
    const { peer, input } = await t.driver();
    peer.state.silent = true;
    const move = input.move({ x: 1, y: 1 });
    peer.die();
    await expect(move).rejects.toMatchObject(FAILED);
    expect(t.lost).not.toHaveBeenCalled();
    t.clock.advance(LOST_GRACE_MS);
    expect(t.lost.mock.calls).toEqual([['died']]);
    // The next session gets a new one.
    t.next();
    const again = await t.driver();
    await again.input.releaseAll();
  });

  it('L23 §6: one that crashes right after its start counts as a death', async () => {
    const t = setup();
    const { peer } = await t.driver();
    peer.die();
    t.clock.advance(LOST_GRACE_MS);
    expect(t.lost.mock.calls).toEqual([['died']]);
  });

  it('L23 §6: one that says that the sharing ended is no death, also when it stays', async () => {
    const t = setup();
    const { peer, input } = await t.driver();
    peer.state.silent = true;
    const move = input.move({ x: 1, y: 1 });
    peer.say({ type: 'closed' });
    await expect(move).rejects.toMatchObject(FAILED);
    // The Core hears nothing more of it. Main ends it with the session.
    expect(peer.state.closed).toBe(true);
    peer.say({ type: 'closed' });
    peer.die();
    t.clock.advance(60_000);
    expect(t.lost.mock.calls).toEqual([['ended']]);
  });

  it('believes no notice of a driver that is not the one of the session', async () => {
    const t = setup();
    const old = (await t.driver()).peer;
    await t.host.call('computer.indicator.hide', { sessionId: SESSION });
    t.next();
    const { peer, input } = await t.driver();
    old.say({ type: 'closed' });
    t.clock.advance(60_000);
    expect(t.lost).not.toHaveBeenCalled();
    await input.releaseAll();
    // A notice with more in it is nonsense, and that counts.
    peer.say({ type: 'closed', reason: 'canary' });
    t.clock.advance(LOST_GRACE_MS);
    expect(t.lost.mock.calls).toEqual([['died']]);
  });

  it('L23 AC 5: a driver that main killed for a stop is not a lost one', async () => {
    const t = setup();
    const { peer } = await t.driver();
    peer.die();
    // The stop arrives, and the session ends.
    await t.host.call('computer.indicator.hide', { sessionId: SESSION });
    t.clock.advance(60_000);
    expect(t.lost).not.toHaveBeenCalled();
  });

  it('a driver that hangs is reported, so that main ends it', async () => {
    const t = setup();
    const { peer, input } = await t.driver();
    peer.state.silent = true;
    const typed = input.type('canary', 0);
    const checked = expect(typed).rejects.toMatchObject(FAILED);
    t.clock.advance(5_000);
    expect(t.lost).not.toHaveBeenCalled();
    t.clock.advance(1_500);
    await checked;
    expect(String(await typed.catch((error: unknown) => JSON.stringify(error)))).not.toContain(
      'canary',
    );
    t.clock.advance(LOST_GRACE_MS);
    expect(t.lost).toHaveBeenCalledTimes(1);
    expect(peer.state.closed).toBe(true);
  });

  it('a driver that talks nonsense is closed', async () => {
    const t = setup();
    const { peer } = await t.driver();
    peer.say({ id: 1, ok: false, code: 'something.else' });
    expect(peer.state.closed).toBe(true);
  });

  it('leaves nothing behind when the Core closes', async () => {
    const t = setup();
    const { peer } = await t.driver();
    t.desktop.close();
    expect(peer.state.closed).toBe(true);
    const late = fakeDriverPort();
    t.next();
    t.desktop.inbox.driverPort(2, late.port);
    expect(late.state.closed).toBe(true);
    t.clock.advance(60_000);
    expect(t.lost).not.toHaveBeenCalled();
  });
});

describe('what this computer can do', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the display server', () => {
    expect(supportOf('darwin', {})).toBe('native');
    expect(supportOf('win32', {})).toBe('native');
    expect(supportOf('linux', { DISPLAY: ':0' })).toBe('native');
    expect(supportOf('linux', { DISPLAY: ':0', WAYLAND_DISPLAY: 'w' })).toBe('wayland-no-portal');
    expect(supportOf('linux', {})).toBe('unavailable');
    expect(supportOf('freebsd', { DISPLAY: ':0' })).toBe('unavailable');
  });

  it('L23 AC 25: a granted flag whose test fails is stale until the flag goes or a test passes', async () => {
    const flags = { screen: 'granted', accessibility: 'granted' };
    const results: Record<string, { ok: boolean; reason?: string }> = {
      capture: { ok: false, reason: 'blank_frame' },
      input: { ok: false, reason: 'driver_unavailable' },
    };
    const { bridge, calls } = bridgeOf({
      'computer.permissions': () => ({ ...flags }),
      'computer.selfTest': ({ kind }: { kind: string }) => results[kind],
    });
    let working = false;
    const platform = createDesktopPlatform({
      platform: 'darwin',
      support: 'native',
      host: createDesktopHost({ clock: new FakeClock(0) }).host(bridge),
      controlling: () => working,
      hotkeyRegistered: () => true,
    });
    const granted = { screen: 'granted', accessibility: 'granted' };
    expect(await platform.permissions({ test: false })).toEqual(granted);
    expect(calls).toHaveLength(1);
    const stale = { screen: 'stale', accessibility: 'granted' };
    expect(await platform.permissions({ test: true })).toEqual(stale);
    expect(await platform.permissions({ test: false })).toEqual(stale);
    flags.screen = 'denied';
    expect((await platform.permissions({ test: true })).screen).toBe('denied');
    flags.screen = 'granted';
    results['capture'] = { ok: true };
    results['input'] = { ok: false, reason: 'input_dropped' };
    expect(await platform.permissions({ test: true })).toEqual({
      screen: 'granted',
      accessibility: 'stale',
    });
    // An agent works on the screen: no test moves its pointer, and the last answers count.
    working = true;
    results['input'] = { ok: true };
    calls.length = 0;
    expect(await platform.permissions({ test: true })).toEqual({
      screen: 'granted',
      accessibility: 'stale',
    });
    expect(calls.map(({ method }) => method)).toEqual(['computer.permissions']);
    working = false;
    expect(await platform.permissions({ test: true })).toEqual(granted);
  });

  it('L23 §5.4: says that it does not know yet whether a Wayland desktop has a portal', async () => {
    const flags = { screen: 'unsupported', accessibility: 'unsupported' };
    const { bridge } = bridgeOf({ 'computer.permissions': () => flags });
    let known = false;
    const refresh = vi.fn(async () => undefined);
    const platform = createDesktopPlatform({
      platform: 'linux',
      support: 'wayland-no-portal',
      wayland: {
        support: () => 'wayland-portal',
        backend: () => 'wayland-portal',
        known: () => known,
        refresh,
        watch: refresh,
        driverLost: () => undefined,
        stop: () => undefined,
      },
      host: createDesktopHost({ clock: new FakeClock(0) }).host(bridge),
      controlling: () => false,
      hotkeyRegistered: () => true,
    });
    const unknown = { ...flags, accessibility: 'not-determined' };
    expect(await platform.permissions({ test: false })).toEqual(unknown);
    expect(refresh).not.toHaveBeenCalled();
    refresh.mockImplementation(async () => void (known = true));
    expect(await platform.permissions({ test: true })).toEqual(flags);
    expect(refresh).toHaveBeenCalledOnce();
  });
});
