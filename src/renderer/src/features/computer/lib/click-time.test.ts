import { expect, it } from 'vitest';
import { clickTime } from './click-time';

const now = { epoch: 1_700_000_000_000, monotonic: 5_000 };

it('L23 AC 36: the time of a click is the wall clock of the moment it happened', () => {
  const press = { isTrusted: true, detail: 1, timeStamp: 4_880.4 };
  expect(clickTime(press, now)).toBe(1_699_999_999_880);
});

it('L23 AC 36: a computer that slept does not move the time of a click', () => {
  // The monotonic clock stood still for an hour: only its difference counts.
  const later = { epoch: now.epoch + 3_600_000, monotonic: 5_100 };
  const press = { isTrusted: true, detail: 1, timeStamp: 5_000 };
  expect(clickTime(press, later)).toBe(later.epoch - 100);
});

it.each([
  ['a key', { isTrusted: true, detail: 0, timeStamp: 1 }],
  ['a script', { isTrusted: false, detail: 0, timeStamp: 1 }],
  ['a script that says it is a pointer', { isTrusted: false, detail: 1, timeStamp: 1 }],
])('L23 AC 36: %s has no click time', (_name, press) => {
  expect(clickTime(press, now)).toBeUndefined();
});
