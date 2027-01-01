import { expect, it } from 'vitest';
import { instantsOf, localBucket } from '../../usage';
import { periodOf } from './periods';

const at = (iso: string) => Date.parse(iso);
const begins = (length: 'day' | 'month', zone: string) => (time: number) =>
  instantsOf(localBucket(time, zone).bucket.slice(0, length === 'day' ? 10 : 7), zone).from;

it.each([
  ['America/Sao_Paulo', 'UTC'],
  ['UTC', 'America/Sao_Paulo'],
  ['Asia/Tokyo', 'America/Los_Angeles'],
  ['Pacific/Honolulu', 'Asia/Kolkata'],
  ['UTC', 'UTC'],
])('R5436: the periods of a desktop in %s on a host in %s', (desktop, host) => {
  const told = at('2026-07-31T22:30:00Z');
  for (const length of ['day', 'month'] as const) {
    const theirs = begins(length, desktop);
    const since = theirs(told);
    for (let hours = 0; hours < 24 * 40; hours += 1) {
      const now = told + hours * 3_600_000;
      const from = periodOf(length, { since, now, beginsAt: begins(length, host) });
      expect([length, now, from]).toEqual([length, now, theirs(now)]);
    }
  }
});
