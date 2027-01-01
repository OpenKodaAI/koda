import { afterEach, expect, it } from 'vitest';
import type { PerfProbe } from '../../diagnostics';
import { createInProcessClient, openTestCore } from '../testing';

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

/** A Core whose statements take the time that `nap(ms)` in them names. */
function slowCore(strict = false) {
  let extra = 0;
  let elapsed = () => 0;
  const perf: PerfProbe = {
    elapsed: () => elapsed() + extra,
    loop: () => ({ p99Ms: 1, maxMs: 2, count: 50, worst: [2, 1] }),
    usage: () => ({ cpuMicros: 0, rssBytes: 1_000, heapUsedBytes: 500 }),
    strict,
  };
  const t = openTestCore({}, undefined, { ports: { perf } });
  closers.push(() => t.close());
  elapsed = () => t.clock.monotonic();
  t.core.db.conn.function('nap', (ms: number) => {
    extra += ms;
    return ms;
  });
  const { db } = t.core;
  const budgets = () =>
    t.sink.records.filter(({ msg }) => msg === 'perf budget exceeded').map(({ metric }) => metric);
  const client = createInProcessClient(t.core);
  return { ...t, db, budgets, client, nap: db.conn.prepare('SELECT nap(?), ? AS words') };
}

it('L27 AC 7: a slow statement of the Core is in diagnostics.perf and is one event', async () => {
  const t = slowCore();
  t.db.write(() => void t.nap.get(20, 'KODA-CANARY'));
  t.nap.get(30, 'KODA-CANARY');
  const { slow } = await t.client.diagnostics.perf({});
  expect(slow).toEqual([
    { at: expect.any(String), kind: 'sql', name: 'SELECT nap(?), ? AS words', ms: 20 },
    { at: expect.any(String), kind: 'sql', name: 'SELECT nap(?), ? AS words', ms: 30 },
  ]);
  expect(t.budgets()).toEqual(['db.statement']);
  expect(JSON.stringify([slow, t.budgets(), t.sink.records])).not.toContain('KODA-CANARY');
});

it('L27 AC 7: a strict Core refuses the statement, and one without a probe times nothing', async () => {
  const t = slowCore(true);
  expect(() => t.nap.get(17, '')).toThrow('core.internal');
  expect(t.nap.get(16, '')).toBeDefined();
  const plain = openTestCore();
  closers.push(() => plain.close());
  plain.core.db.conn.function('nap', () => 1);
  plain.core.db.conn.prepare('SELECT nap()').get();
  plain.clock.advance(5_000);
  expect(await createInProcessClient(plain.core).diagnostics.perf({})).toEqual({
    ...{ samples: [], slow: [] },
  });
});

it('L27 §3: samples come once a second, live too, and a mark is in the local log', async () => {
  const t = slowCore();
  t.clock.advance(3_000);
  const { samples } = await t.client.diagnostics.perf({});
  expect(samples).toHaveLength(3);
  expect(samples[0]).toMatchObject({ eventLoopP99Ms: 1, eventLoopMaxMs: 2, rssBytes: 1_000 });
  const live = await t.client.diagnostics.perfLive({});
  expect(await live.next()).toMatchObject({ value: { type: 'snapshot', value: samples[2] } });
  t.clock.advance(1_000);
  expect(await live.next()).toMatchObject({ value: { type: 'items' } });
  await live.return?.();
  await t.client.diagnostics.mark({ name: 'interactive', atMs: 1_234.5 });
  expect(t.sink.records).toContainEqual(
    expect.objectContaining({ msg: 'perf mark', name: 'interactive', atMs: 1_234.5 }),
  );
});

it('L27 §7: the speed of this computer is for no device and no host', async () => {
  const t = slowCore();
  for (const principal of ['device:dev_1', 'host:hst_1'] as const)
    await expect(
      createInProcessClient(t.core, principal, 'other').diagnostics.perf({}),
    ).rejects.toMatchObject({ code: 'rpc.forbidden' });
});
