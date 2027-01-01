import { expect, it } from 'vitest';
import { endAfter, NO_END, shownEnd } from './lifetime';

it('L24 §4.3: a device without an end is after every time, and says so', () => {
  const now = Date.parse('2026-12-31T10:00:00.000Z');
  expect(endAfter(now, 1)).toBe(now + 86_400_000);
  expect(shownEnd(endAfter(now, 1))).toBe('2027-01-01T10:00:00.000Z');
  expect(endAfter(now, null)).toBe(NO_END);
  expect(shownEnd(NO_END)).toBeNull();
  expect(Number.isNaN(new Date(NO_END).getTime())).toBe(false);
  expect(Math.min(NO_END, endAfter(now, 365))).toBe(endAfter(now, 365));
});
