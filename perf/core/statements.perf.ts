import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, openTestCore } from '../../src/core/api/testing';
import { percentile, record } from '../../test/fixtures/perf-record';
import { LARGE, LONG_CONVERSATION, idOf, seededCopy, seedTime } from '../seed';
import { listQueries } from './client';
import { observed } from './observed';
import { portClient } from './port-client';

const RUNS = 20;
/** The clock of this Core stands still, so its limit of calls in a second has to be let on. */
const breathe = () => t.clock.advance(1_000);
let t: ReturnType<typeof openTestCore>;
let client: KodaClient;
let cleanup: () => void;
beforeAll(async () => {
  const copy = await seededCopy(LARGE);
  ({ cleanup } = copy);
  t = openTestCore({}, copy.dir, { clockStart: seedTime(Date.now()) });
  client = createInProcessClient(t.core, 'local-desktop');
});
afterAll(() => {
  t.close();
  cleanup();
});

describe('the database of the Core with W-large', () => {
  it('B15: no statement of the Core thread holds it for long', async () => {
    const queries = Object.entries(listQueries(client, LONG_CONVERSATION));
    const seen = await observed(t.core.db, async () => {
      for (let n = 0; n < RUNS; n++) {
        breathe();
        for (const [, query] of queries) await query();
        const id = idOf('cnv', 2 + n);
        await client.conversations.update({ id, pinned: n % 2 === 0 });
        await client.conversations.markUnread({ id });
        await client.conversations.markRead({ id });
        await client.settings.set({ key: 'density', value: n % 2 ? 'compact' : 'comfortable' });
        await client.tasks.update({ id: idOf('tsk', n + 1), patch: { priority: 'high' } });
        await client.profile.update({ name: `Ana ${String(n)}` });
      }
    });
    const times = seen.statements.map(({ ms }) => ms);
    const slow = seen.statements.toSorted((a, b) => b.ms - a.ms);
    const worst = new Map<string, number>();
    for (const { sql, ms } of slow) if (!worst.has(sql) && worst.size < 8) worst.set(sql, ms);
    for (const [sql, ms] of worst)
      console.warn(`[perf] ${ms.toFixed(1)} ms ${sql.replaceAll(/\s+/g, ' ').slice(0, 160)}`);
    record('B15.p99', percentile(times, 0.99), times.length);
    record('B15.max', percentile(times, 1), times.length);
    record('B15.write', percentile(seen.writes, 0.95), seen.writes.length);
    expect(seen.writes.length).toBeGreaterThan(RUNS * 5);
  });

  it('B18: a small query goes to the Core and back over a port', async () => {
    const port = portClient(t.core);
    const samples: number[] = [];
    for (let n = 0; n <= 500; n++) {
      if (n % 100 === 0) breathe();
      const start = performance.now();
      await port.client.inbox.counts({});
      samples.push(performance.now() - start);
    }
    port.close();
    samples.shift();
    record('B18.p50', percentile(samples, 0.5), samples.length);
    record('B18.p95', percentile(samples, 0.95), samples.length);
  });

  it('B28: a durable write', () => {
    const set = t.core.db.conn.prepare(
      `insert into kernel_meta (key, value, updated_at) values ('perf', @n, 0)
       on conflict (key) do update set value = excluded.value`,
    );
    const samples: number[] = [];
    for (let n = 0; n <= 100; n++) {
      const start = performance.now();
      t.core.db.writeDurable(() => set.run({ n: String(n) }));
      samples.push(performance.now() - start);
    }
    record('B28.durable', percentile(samples.slice(1), 0.95), 100);
  });

  it('writes down how long each list takes', async () => {
    for (const [name, query] of Object.entries(listQueries(client, LONG_CONVERSATION))) {
      const samples: number[] = [];
      breathe();
      for (let n = 0; n < RUNS; n++) {
        const start = performance.now();
        await query();
        samples.push(performance.now() - start);
      }
      const p95 = percentile(samples, 0.95);
      console.warn(
        `[perf] ${name}: median ${percentile(samples, 0.5).toFixed(1)}, p95 ${p95.toFixed(1)} ms`,
      );
    }
  });
});
