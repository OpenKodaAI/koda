import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Display } from '@koda/contracts/computer-bridge';
import { FakeClock, KodaError } from '../../kernel';
import { createDesktopHost, LOST_GRACE_MS } from './host';
import { isStreamOf, onStream, type Stream } from './place';
import { supportOf } from './platform';
import type { PortalTokens } from './portal';
import { fakeDriverPort } from './testing';
import { checkUinput } from './uinput';
import { createWaylandChoice, FIRST_RETRY_MS, LAST_RETRY_MS } from './wayland';

const screen = (over: Partial<Display> = {}): Display => ({
  id: '1',
  label: '',
  primary: true,
  x: 0,
  y: 0,
  widthPx: 1920,
  heightPx: 1080,
  scale: 1.25,
  ...over,
});
/** Right of the first one, with another scale. */
const SECOND = screen({
  id: '2',
  primary: false,
  x: 1920,
  widthPx: 3840,
  heightPx: 2160,
  scale: 2,
});
const stream = (widthPx: number, heightPx: number, displayId = ''): Stream => ({
  widthPx,
  heightPx,
  displayId,
});
const REFUSED = {
  code: 'computer.permission_missing',
  messageRef: { params: { permission: 'accessibility' } },
};

describe('the screen behind a stream', () => {
  it('knows it by its size, in units or in pixels', () => {
    const one = [screen()];
    expect(isStreamOf(stream(1536, 864), screen(), one)).toBe(true);
    expect(isStreamOf(stream(1920, 1080), screen(), one)).toBe(true);
    expect(isStreamOf(stream(1280, 720), screen(), one)).toBe(false);
    // 1366 / 1.25 is no whole number.
    const odd = screen({ widthPx: 1366, heightPx: 768 });
    expect(isStreamOf(stream(1093, 614), odd, [odd])).toBe(true);
  });

  it('takes no screen that could be another one', () => {
    const twin = screen({ id: '2', x: 1920, primary: false });
    const twins = [screen(), twin];
    expect(isStreamOf(stream(1536, 864), screen(), twins)).toBe(false);
    expect(isStreamOf(stream(1536, 864, '0,0'), screen(), twins)).toBe(true);
    expect(isStreamOf(stream(1536, 864, '1536,0'), screen(), twins)).toBe(false);
    expect(isStreamOf(stream(1536, 864, '1536,0'), twin, twins)).toBe(true);
    expect(isStreamOf(stream(1920, 1080), screen(), [screen(), SECOND])).toBe(false);
  });
});

function setup(options: { opened?: unknown; displays?: Display[]; token?: string } = {}) {
  const clock = new FakeClock(0);
  const facts = { displays: options.displays ?? [screen()] };
  const desktop = createDesktopHost({ clock, checkUinput: async () => undefined });
  const kept: string[] = [];
  const tokens: PortalTokens = {
    read: async () => options.token,
    keep: async (token) => void kept.push(token),
    forget: async () => void kept.push('(none)'),
  };
  const bridge = {
    call: async (method: string) => {
      if (method === 'computer.startDriver') return { driverEpoch: 1 };
      if (method === 'computer.displays') return { displays: facts.displays };
      throw new KodaError('core.no_host');
    },
  };
  const host = desktop.host(bridge as never, tokens);
  const lost = vi.fn();
  host.onDriverLost(lost);
  const peer = fakeDriverPort(({ op }) =>
    op === 'open'
      ? (options.opened ?? { restoreToken: 'new', stream: stream(1536, 864, '0,0') })
      : null,
  );
  desktop.inbox.driverPort(1, peer.port);
  return { clock, facts, desktop, host, peer, kept, lost };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('the portal of a session', () => {
  it('opens with the token, keeps the new one and counts in the space of the stream', async () => {
    const t = setup({ token: 'old' });
    const input = await t.host.driver('wayland-portal', screen());
    expect(t.peer.asked[0]).toMatchObject({ op: 'open', restoreToken: 'old' });
    expect(t.kept).toEqual(['new']);
    await input.click({ x: 960, y: 540 }, 'left', 1);
    await input.drag({ x: 0, y: 0 }, { x: 1919, y: 1079 });
    expect(t.peer.asked.slice(1)).toMatchObject([
      { op: 'click', at: { x: 768, y: 432 } },
      { op: 'drag', from: { x: 0, y: 0 }, to: { x: 1535.2, y: 863.2 } },
    ]);
  });

  it('starts at the corner of the second screen, whose scale is another one', async () => {
    // The portal puts the corner at 1536, behind the 1920 pixels of the first screen.
    const t = setup({
      opened: { stream: stream(1920, 1080, '1536,0') },
      displays: [screen({ widthPx: 2560, heightPx: 1440 }), SECOND],
    });
    const input = await t.host.driver('wayland-portal', SECOND);
    await input.move({ x: 1920 + 1920, y: 1080 });
    expect(t.peer.asked.at(-1)).toMatchObject({ op: 'move', to: { x: 960, y: 540 } });
  });

  it('reads an answer without a stream as a no, and forgets the token of another screen', async () => {
    const no = setup({ opened: {} });
    await expect(no.host.driver('wayland-portal', screen())).rejects.toMatchObject(REFUSED);
    expect(no.kept).toEqual([]);
    const other = setup({ opened: { restoreToken: 'x', stream: stream(1280, 720) } });
    await expect(other.host.driver('wayland-portal', screen())).rejects.toMatchObject(REFUSED);
    expect(other.kept).toEqual(['(none)']);
  });

  it('ends when its screen is another one than at the start', async () => {
    const t = setup();
    const input = await t.host.driver('wayland-portal', screen());
    t.desktop.inbox.displaysChanged();
    await settle();
    await input.move({ x: 1, y: 1 });
    t.facts.displays = [screen({ scale: 1 })];
    t.desktop.inbox.displaysChanged();
    await settle();
    await expect(input.move({ x: 1, y: 1 })).rejects.toMatchObject({
      code: 'computer.driver_failed',
    });
    t.clock.advance(LOST_GRACE_MS);
    expect(t.lost.mock.calls).toEqual([['ended']]);
  });

  it('gives `uinput` one screen only', async () => {
    const opened = { stream: stream(65_535, 65_535) };
    const one = setup({ opened });
    const input = await one.host.driver('uinput', screen());
    await input.move({ x: 960, y: 0 });
    expect(one.peer.asked.at(-1)).toMatchObject({ to: { x: 32_767.5, y: 0 } });
    const two = setup({ opened, displays: [screen(), SECOND] });
    await expect(two.host.driver('uinput', screen())).rejects.toMatchObject({
      code: 'computer.unsupported',
    });
  });
});

describe('the way into a Wayland desktop', () => {
  function choice(portal: boolean | 'silent' | 'no answer', optIn = false) {
    const facts = { portal, optIn };
    const clock = new FakeClock(0);
    let asked = 0;
    const changed = vi.fn();
    const host = {
      call: async () => {
        asked += 1;
        if (facts.portal === 'silent') throw new KodaError('computer.driver_failed');
        if (facts.portal === 'no answer') return { ok: false, reason: 'driver_unavailable' };
        return facts.portal ? { ok: true } : { ok: false, reason: 'input_dropped' };
      },
    };
    const made = createWaylandChoice({
      clock,
      host: host as never,
      uinputOptIn: async () => facts.optIn,
      changed,
    });
    return { facts, changed, made, clock, asked: () => asked };
  }

  it('is the portal, and `uinput` only as a choice where there is none', async () => {
    for (const [portal, optIn, support, backend] of [
      [true, false, 'wayland-portal', 'wayland-portal'],
      [true, true, 'wayland-portal', 'wayland-portal'],
      [false, false, 'wayland-no-portal', 'wayland-portal'],
      [false, true, 'wayland-no-portal', 'uinput'],
      // No answer is no "no": `uinput` does not take the place of a portal that starts late.
      ['silent', true, 'wayland-portal', 'wayland-portal'],
      ['no answer', true, 'wayland-portal', 'wayland-portal'],
    ] as const) {
      const { made } = choice(portal, optIn);
      expect(made.known()).toBe(false);
      await made.refresh();
      expect([made.support(), made.backend()]).toEqual([support, backend]);
      expect(made.known()).toBe(typeof portal === 'boolean');
    }
  });

  it('asks again by itself until the desktop answers, each time later', async () => {
    const { made, facts, clock, asked } = choice('no answer', true);
    await made.watch();
    const waits: number[] = [];
    for (let n = 0; n < 9; n += 1) {
      waits.push(clock.nextDueIn() ?? 0);
      clock.advance(clock.nextDueIn() ?? 0);
      await settle();
    }
    expect(asked()).toBe(10);
    expect(waits.slice(0, 3)).toEqual([FIRST_RETRY_MS, 2 * FIRST_RETRY_MS, 4 * FIRST_RETRY_MS]);
    expect(waits.at(-1)).toBe(LAST_RETRY_MS);
    facts.portal = true;
    clock.advance(LAST_RETRY_MS);
    await settle();
    expect([made.known(), made.support()]).toEqual([true, 'wayland-portal']);
    expect(clock.pendingTimers()).toBe(0);
  });

  it('finds a portal that came later, and asks nobody after a stop', async () => {
    const { made, facts, clock, asked } = choice(false, true);
    await made.watch();
    expect(made.backend()).toBe('uinput');
    facts.portal = true;
    clock.advance(LAST_RETRY_MS);
    await settle();
    expect(made.backend()).toBe('wayland-portal');
    facts.portal = 'no answer';
    await made.watch();
    made.stop();
    expect(clock.pendingTimers()).toBe(0);
    // Asked once from outside, it does not go on by itself.
    await made.refresh();
    expect(clock.pendingTimers()).toBe(0);
    expect(asked()).toBe(4);
  });

  it('asks again after the end of a driver, because the portal can have gone with it', async () => {
    const { made, facts, clock } = choice(true, true);
    made.driverLost();
    expect(clock.pendingTimers()).toBe(0);
    await made.watch();
    facts.portal = false;
    made.driverLost();
    clock.advance(FIRST_RETRY_MS);
    await settle();
    expect(made.support()).toBe('wayland-no-portal');
  });

  it('keeps no old answer when the desktop says nothing any more', async () => {
    for (const before of [true, false]) {
      const { made, facts } = choice(before, true);
      await made.refresh();
      facts.portal = 'no answer';
      await made.refresh();
      expect([made.known(), made.backend()]).toEqual([false, 'wayland-portal']);
    }
  });

  it('tells a change once', async () => {
    const { made, facts, changed } = choice(false);
    await made.refresh();
    await made.refresh();
    expect(changed).toHaveBeenCalledTimes(1);
    facts.portal = true;
    await Promise.all([made.refresh(), made.refresh()]);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('knows a Wayland session by either variable', () => {
    const X11 = { DISPLAY: ':0' };
    expect(supportOf('linux', { ...X11, XDG_SESSION_TYPE: 'wayland' })).toBe('wayland-no-portal');
    expect(supportOf('linux', { ...X11, WAYLAND_DISPLAY: 'wayland-0' })).toBe('wayland-no-portal');
    expect(supportOf('linux', { ...X11, XDG_SESSION_TYPE: 'x11' })).toBe('native');
  });

  it('says what `uinput` lacks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'koda-uinput-'));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    const path = join(dir, 'uinput');
    const missing = {
      code: 'computer.unsupported',
      messageRef: { params: { reason: 'uinput_missing' } },
    };
    await expect(checkUinput(path)).rejects.toMatchObject(missing);
    writeFileSync(path, '');
    await checkUinput(path);
  });
});

it('moves no other call to the stream', () => {
  const driver = { type: vi.fn(), key: vi.fn() };
  const placed = onStream(driver as never, stream(10, 10), screen());
  expect(placed.type).toBe(driver.type);
  expect(placed.key).toBe(driver.key);
});
