import { describe, expect, it, vi } from 'vitest';
import { PATIENCE } from './patience';
import { patient } from './waits';

it('makes no wait shorter than the one of CI, and keeps a longer one', async () => {
  const seen: unknown[] = [];
  const note = (_: unknown, own?: unknown) => {
    seen.push(own);
    return undefined as never;
  };
  const waits = { waitFor: note, waitUntil: note };
  const polls = { poll: note };
  patient(waits, polls, 15_000);
  await waits.waitFor(() => 1);
  await waits.waitFor(() => 1, { interval: 5 });
  await waits.waitFor(() => 1, { timeout: 300 });
  await waits.waitUntil(() => 1, 400);
  await waits.waitUntil(() => 1, 20_000);
  polls.poll(() => 1, { timeout: 10_000, interval: 5 });
  polls.poll(() => 1, { timeout: 45_000 });
  expect(seen).toEqual([
    { timeout: 15_000 },
    { timeout: 15_000, interval: 5 },
    { timeout: 15_000 },
    15_000,
    20_000,
    { timeout: 15_000, interval: 5 },
    { timeout: 45_000 },
  ]);
});

describe.runIf(PATIENCE !== undefined)('on CI', () => {
  const over = (ms: number) => {
    const began = performance.now();
    return () => performance.now() - began > ms;
  };
  it('a wait goes on after the time that it names', async () => {
    const [one, other, last] = [over(300), over(600), over(900)];
    await vi.waitFor(() => expect(one()).toBe(true), { timeout: 100 });
    await vi.waitUntil(other, 100);
    await expect.poll(last, { timeout: 100 }).toBe(true);
  });
});
