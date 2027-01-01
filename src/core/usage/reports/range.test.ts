import { describe, expect, it } from 'vitest';
import { localBucket } from '../buckets';
import { localIso, periodsOf, startOf } from './range';

/** Hours of a zone at UTC+12:45 whose clock changes at a quarter to the hour (L21 §5.6, R4674). */

const HOUR = 3_600_000;
const QUARTER = HOUR / 4;
const CHATHAM = 'Pacific/Chatham';
/** 5 April 2026: 03:45 becomes 02:45. 27 September 2026: 02:45 becomes 03:45. */
const CHANGES = [Date.UTC(2026, 3, 4, 14), Date.UTC(2026, 8, 26, 14)];

describe.each([CHATHAM, 'Australia/Lord_Howe', 'Europe/Lisbon', 'Asia/Kathmandu'])(
  'the 24 h range in %s',
  (zone) => {
    const around = CHANGES.flatMap((at) =>
      Array.from({ length: 4 * 52 }, (_, i) => at - 2 * HOUR + i * QUARTER),
    );

    it('has each hour that a call of the range can be in, once and in order', () => {
      for (const now of around) {
        const { current, previous } = periodsOf('24h', now, zone);
        const real = new Set<string>();
        for (let at = now - 23 * HOUR; at <= now; at += QUARTER)
          real.add(localBucket(at, zone).bucket);
        expect(current.buckets).toEqual([...real].sort());
        expect([current.from, current.to]).toEqual([current.buckets[0], current.buckets.at(-1)]);
        // The same number of hours, all of them older and none missing between the two.
        expect(previous.buckets).toHaveLength(current.buckets.length);
        expect(previous.to < current.from).toBe(true);
        const gap = startOf(current.from, zone) ?? 0;
        expect(localBucket(gap - 1, zone).bucket).toBe(previous.to);
      }
    });

    it('gives every hour the first of its quarters', () => {
      for (const change of CHANGES) {
        const first = new Map<string, number>();
        for (let at = change - 30 * HOUR; at < change + 30 * HOUR; at += QUARTER) {
          const { bucket } = localBucket(at, zone);
          if (!first.has(bucket)) first.set(bucket, at);
        }
        // The oldest hour can have begun before the walk.
        for (const [bucket, at] of [...first].slice(1)) expect(startOf(bucket, zone)).toBe(at);
      }
    });
  },
);

it('R4674: an hour of a quarter of an hour starts where the clock jumped to', () => {
  const at = startOf('2026-09-27T03', CHATHAM);
  expect(localIso(at ?? 0, CHATHAM)).toBe('2026-09-27T03:45:00+13:45');
});

it('gives no start to an hour or a day that the clock skips', () => {
  expect(startOf('2026-03-29T01', 'Europe/Lisbon')).toBeNull();
  expect(startOf('2011-12-30', 'Pacific/Apia')).toBeNull();
});
