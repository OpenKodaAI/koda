import { expect, it, onTestFinished } from 'vitest';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../api/testing';
import { tempDir, testKernel } from '../kernel/testing';

const [HOUR, DAY] = [3_600_000, 86_400_000];

it('L02 §5.8: a daily backup says when it was made, and there is one for each date', async () => {
  const kernel = testKernel();
  const data = tempDir();
  // 17:00 UTC, nine in the morning in San Francisco.
  const morning = Math.ceil(kernel.clock.now() / DAY) * DAY + 17 * HOUR;
  kernel.clock.advance(morning - kernel.clock.now());
  const t = openTestCore({}, data.path, {
    ports: { clock: kernel.clock, ids: kernel.ids, hostBridge: fakeHostBridge({}) },
  });
  onTestFinished(() => {
    t.close();
    data.cleanup();
  });
  const client = createInProcessClient(t.core);
  const made = async () =>
    (await client.storage.listBackups({})).items
      .filter(({ kind }) => kind === 'daily')
      .map(({ createdAt }) => (Date.parse(createdAt) - morning) / HOUR);
  const until = (count: number, step: number) =>
    expect
      .poll(
        async () => {
          kernel.clock.advance(step);
          return (await made()).length;
        },
        { timeout: 20_000, interval: 100 },
      )
      .toBe(count);
  await until(1, 60_000);
  const [first = -1] = await made();
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(1);
  // Midnight comes seven hours later, and a new date with it.
  kernel.clock.advance(5 * HOUR);
  await client.storage.listBackups({});
  expect(await made()).toHaveLength(1);
  await until(2, HOUR / 2);
  const [second = -1] = await made();
  expect(second).toBeGreaterThanOrEqual(7);
  expect(second).toBeLessThan(12);
}, 60_000);
