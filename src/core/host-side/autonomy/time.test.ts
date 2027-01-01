import { beforeEach, expect, it } from 'vitest';
import { FakeClock } from '../../kernel';
import type { AutonomyState } from './state';
import { createTime, STANDS_MS } from './time';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let clock: FakeClock;
let start: number;
let desktopAt: number;
let kept: { at: number; desktopAt: number } | undefined;
const state = {
  lastDesktopAt: () => desktopAt,
  get: () => kept,
  set: ({ seen }: { seen: typeof kept }) => void (kept = seen),
} as unknown as AutonomyState;
beforeEach(() => {
  clock = new FakeClock();
  start = desktopAt = clock.now();
  kept = undefined;
});
/** The time passes. */
const set = (at: number) => clock.set(at);
/** Somebody sets the clock. */
const jump = (at: number) => clock.setWall(at);

it('R5438: a clock that is set back does not give time back', () => {
  const time = createTime({ clock, state });
  for (let day = 1; day <= 29; day += 1) {
    set(start + day * DAY);
    time.look();
  }
  jump(start);
  expect(time.now()).toBe(start + 29 * DAY);
  // The time that passes counts from there.
  clock.sleep(HOUR);
  expect(time.now()).toBe(start + 29 * DAY + HOUR);
  time.look();
  // After a new start of the Core too.
  expect(createTime({ clock, state }).look()).toEqual({
    now: start + 29 * DAY + HOUR,
    leapt: false,
  });
  // The desktop is here, and with it the right time.
  desktopAt = clock.now();
  expect(time.now()).toBe(desktopAt);
});

it('R5438: a leap stops at once, and counts for good once it has stood', () => {
  const time = createTime({ clock, state });
  jump(start + 60 * DAY);
  expect(time.now()).toBe(start + 60 * DAY);
  expect(time.look()).toEqual({ now: start, leapt: true });
  jump(start + HOUR);
  expect(time.look()).toEqual({ now: start + HOUR, leapt: false });
  expect(time.now()).toBe(start + HOUR);

  jump(start + 60 * DAY);
  expect(time.look().leapt).toBe(true);
  clock.sleep(STANDS_MS);
  expect(time.look()).toEqual({ now: start + 60 * DAY + STANDS_MS, leapt: false });
});
