import { describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../kernel';
import { settleOnClock } from '../../kernel/testing';
import { createPersonWatch } from './person';

/** A system whose idle time counts whole seconds, with events of Koda and of the person. */
function desk({ fraction = 0, platform = 'linux', scale = 1 } = {}) {
  const clock = new FakeClock(1_700_000_000_000 + fraction);
  // The system counts the idle time on a clock that nobody sets, and the driver its events (R5204).
  let lastInput = clock.monotonic() - 60_000;
  let injected: number | null = null;
  let cursor = { x: 100, y: 100 };
  const onPerson = vi.fn();
  const watch = createPersonWatch({
    clock,
    driver: {
      cursor: async () => cursor,
      activity: async () => ({
        lastInjectedAt: injected === null ? null : clock.now() - (clock.monotonic() - injected),
        cursor,
      }),
    },
    idleSeconds: async () => Math.floor((clock.monotonic() - lastInput) / 1_000),
    scale: () => scale,
    platform,
    onPerson,
  });
  const { signal } = new AbortController();
  return {
    clock,
    watch,
    onPerson,
    async koda(target: { x: number; y: number } | null = null) {
      injected = lastInput = clock.monotonic();
      if (target) cursor = target;
      await watch.acted(target);
    },
    key: () => (lastInput = clock.monotonic()),
    move(x: number) {
      cursor = { x: cursor.x + x, y: cursor.y };
    },
    touched: (pointer = false) => settleOnClock(clock, watch.touched(pointer, signal)),
  };
}

describe('the person at the desk', () => {
  it.each([0, 1, 250, 999])(
    'R4444: a key in the same second as an event of Koda is found before the next action (%d ms)',
    async (fraction) => {
      for (const later of [101, 300, 900, 1_050]) {
        const d = desk({ fraction });
        await d.koda();
        d.clock.advance(later);
        d.key();
        expect(await d.touched()).toBe(true);
        expect(d.onPerson).toHaveBeenCalledOnce();
      }
    },
  );

  it.each([0, 1, 250, 999])(
    'L23 AC 27: the events of Koda alone find nobody (%d ms)',
    async (f) => {
      const d = desk({ fraction: f });
      for (const pause of [0, 40, 700, 1_000, 1_101, 5_430, 61_007]) {
        await d.koda();
        d.clock.advance(pause);
        expect(await d.touched()).toBe(false);
        expect(await d.watch.interrupted()).toBe(false);
      }
      expect(d.onPerson).not.toHaveBeenCalled();
    },
  );

  it('finds a key long after the last event', async () => {
    for (const later of [1_150, 2_000, 4_321]) {
      const d = desk();
      await d.koda();
      await d.touched();
      d.clock.advance(later);
      d.key();
      d.clock.advance(5);
      expect(await d.touched()).toBe(true);
    }
  });

  it('L23 AC 6: takes 24 points of the mouse and not more, in the unit of the system', async () => {
    for (const [platform, scale, limit] of [
      ['linux', 1, 24],
      ['win32', 2, 48],
      ['darwin', 2, 24],
    ] as const) {
      const d = desk({ platform, scale });
      await d.koda({ x: 500, y: 500 });
      d.move(limit);
      expect(await d.touched(true)).toBe(false);
      d.move(1);
      expect(await d.touched(false)).toBe(false);
      expect(await d.touched(true)).toBe(true);
    }
  });

  it('measures from where Koda put the pointer, so a pull during the action shows', async () => {
    const d = desk();
    await d.koda({ x: 500, y: 500 });
    d.move(60);
    await d.watch.acted({ x: 500, y: 500 });
    expect(await d.touched(true)).toBe(true);
  });

  it('L23 AC 6: a reset accepts what an answer did, and what comes later counts again', async () => {
    const d = desk();
    await d.koda({ x: 500, y: 500 });
    d.clock.advance(3_000);
    d.move(300);
    d.key();
    await d.watch.reset();
    d.clock.advance(400);
    d.key();
    expect(await d.touched(true)).toBe(false);
    d.clock.advance(2_000);
    d.key();
    expect(await d.touched()).toBe(true);
  });

  // The time service, a resume or the person sets it, back or forward.
  describe.each([-600_000, 600_000, -1_500, 1_500])('the clock is set by %d ms', (step) => {
    it('still finds the key after the next event of Koda, and only that', async () => {
      const d = desk();
      await d.koda();
      expect(await d.touched()).toBe(false);
      d.clock.setWall(d.clock.now() + step);
      await d.koda();
      d.clock.advance(1_500);
      expect(await d.touched()).toBe(false);
      expect(await d.watch.interrupted()).toBe(false);
      d.clock.advance(1_500);
      d.key();
      d.clock.advance(5);
      expect(await d.touched()).toBe(true);
      expect(d.onPerson).toHaveBeenCalledOnce();
    });

    it('does not make a look that waits longer, and calls no event of Koda the person', async () => {
      const d = desk();
      await d.koda();
      d.clock.advance(300);
      d.clock.setWall(d.clock.now() + step);
      let answer: boolean | undefined;
      const { signal } = new AbortController();
      void d.watch.touched(false, signal).then((value) => (answer = value));
      for (let i = 0; i < 30; i += 1) {
        d.clock.advance(50);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(answer).toBe(false);
    });
  });

  it('stops a long action when the pointer moves away', async () => {
    const d = desk();
    await d.koda();
    d.move(25);
    expect(await d.watch.interrupted()).toBe(true);
  });

  it('does not wait for a session that ended', async () => {
    const d = desk();
    await d.koda();
    expect(await d.watch.touched(false, AbortSignal.abort())).toBe(false);
  });

  it('fails when the system does not answer, and never says that nobody was there', async () => {
    const clock = new FakeClock();
    const watch = createPersonWatch({
      clock,
      driver: {
        cursor: async () => null,
        activity: async () => ({ lastInjectedAt: clock.now(), cursor: null }),
      },
      idleSeconds: () => Promise.reject(new Error('gone')),
      scale: () => 1,
      platform: 'linux',
      onPerson: () => undefined,
    });
    await watch.acted(null);
    const look = settleOnClock(clock, watch.touched(false, new AbortController().signal));
    await expect(look).rejects.toThrow('gone');
  });
});
