import { monitorEventLoopDelay } from 'node:perf_hooks';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { createInProcessClient, openTestCore } from '../../src/core/api/testing';
import { percentile, recordOther } from '../../test/fixtures/perf-record';
import { wordAt } from '../seed/content';
import { LARGE, seededCopy, seedTime } from '../seed';
import { observed } from './observed';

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

/** From a word that most texts have to one that few have, and two together. */
const QUERIES = {
  common: wordAt(0),
  usual: wordAt(40),
  rare: wordAt(5_000),
  two: `${wordAt(3)} ${wordAt(25)}`,
  prefix: wordAt(900).slice(0, 2),
};

it('L25 AC 5: a search over 200,000 messages', async () => {
  const loop = monitorEventLoopDelay({ resolution: 1 });
  for (const [name, q] of Object.entries(QUERIES)) {
    const samples: number[] = [];
    let texts = 0;
    loop.reset();
    loop.enable();
    const { statements } = await observed(t.core.db, async () => {
      for (let n = 0; n < 30; n++) {
        const start = performance.now();
        const { groups } = await client.search.query({ q });
        samples.push(performance.now() - start);
        texts = groups.reduce((sum, group) => sum + group.total, 0);
        await new Promise((resolve) => setImmediate(resolve));
      }
    });
    loop.disable();
    const longest = Math.max(...statements.map(({ ms }) => ms));
    recordOther(`L25 AC 5 search.query ${name}`, percentile(samples, 0.95), 'ms', 50);
    console.warn(
      `[perf] ${name} "${q}": ${String(texts)} hits, median ${percentile(samples, 0.5).toFixed(1)} ms, ` +
        `longest statement of the Core ${longest.toFixed(1)} ms, loop max ${(loop.max / 1e6).toFixed(1)} ms`,
    );
    expect(texts).toBeGreaterThan(0);
  }
});
