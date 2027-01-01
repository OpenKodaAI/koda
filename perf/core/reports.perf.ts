import { expect, it, onTestFinished } from 'vitest';
import { createInProcessClient, openTestCore } from '../../src/core/api/testing';
import { percentile, record } from '../../test/fixtures/perf-record';
import { LARGE, seededCopy, seedTime } from '../seed';
import { observed } from './observed';

it('L27 AC 9: a report over a million rows of the ledger runs in a reader, B17', async () => {
  const copy = await seededCopy(LARGE);
  const t = openTestCore({}, copy.dir, { clockStart: seedTime(Date.now()) });
  onTestFinished(() => {
    t.close();
    copy.cleanup();
  });
  const client = createInProcessClient(t.core, 'local-desktop');
  await client.reports.usage({ range: '90d' });
  const samples: number[] = [];
  const { statements } = await observed(t.core.db, async () => {
    for (let n = 0; n < 20; n++) {
      const start = performance.now();
      const report = await client.reports.usage({ range: '90d' });
      samples.push(performance.now() - start);
      expect(report.totals.requests).toBeGreaterThan(100_000);
    }
  });
  // The Core thread may read a setting. The tables of the ledger are read by the thread of a reader.
  const own = statements.filter(({ sql }) => /usage_(?:events|hourly)/.test(sql));
  record('B17.query', percentile(samples, 0.95), samples.length, {
    median: percentile(samples, 0.5),
  });
  record('B17.core', own.length, samples.length);
  expect(own).toEqual([]);
});
