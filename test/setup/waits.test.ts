import { expect, it, vi } from 'vitest';
import { PATIENCE } from './patience';
import { patient } from './waits';

it('gives a wait without a time of its own the one of CI, and keeps every other', async () => {
  const seen: unknown[] = [];
  const note = (_: unknown, own?: unknown) => {
    seen.push(own);
    return Promise.resolve(undefined as never);
  };
  const waits = { waitFor: note, waitUntil: note };
  patient(waits, 15_000);
  await waits.waitFor(() => 1);
  await waits.waitFor(() => 1, { interval: 5 });
  await waits.waitFor(() => 1, { timeout: 300 });
  await waits.waitUntil(() => 1, 400);
  expect(seen).toEqual([
    { timeout: 15_000 },
    { timeout: 15_000, interval: 5 },
    { timeout: 300 },
    400,
  ]);
});

it.runIf(PATIENCE !== undefined)('waits longer than a second on CI', async () => {
  const began = performance.now();
  await vi.waitFor(() => expect(performance.now() - began).toBeGreaterThan(1_200));
});
