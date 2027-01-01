import { expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import { failureOf, waitAfter } from './failures';

const slow = (retryAfterMs: number) =>
  failureOf(new KodaError('rpc.rate_limited', { params: { retryAfterMs } }));

it('R5756: a tracker can hold its account for an hour at most', () => {
  expect(slow(1e15)).toMatchObject({ kind: 'transient', waitMs: 3_600_000 });
  expect(waitAfter(1, 3_600_000)).toBe(3_600_000);
});

it('a wait within the hour is obeyed, and is longer than the first pauses of our own', () => {
  expect(slow(600_000)).toMatchObject({ waitMs: 600_000 });
  expect(waitAfter(1, 600_000)).toBe(600_000);
});
