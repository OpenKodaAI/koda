import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it, onTestFinished } from 'vitest';
import { createInProcessClient, openTestCore } from '../../src/core/api/testing';
import { createReaderPool } from '../../src/core/db';
import { realClock } from '../../src/core/kernel';
import { testKernel } from '../../src/core/kernel/testing';
import { percentile, recordOther } from '../../test/fixtures/perf-record';
import { idOf, LARGE, seededCopy, seedTime } from '../seed';
import { observed } from './observed';
import { slowReport } from './slow-report.ts';

it('L02 AC 2: commands are written while two readers work on reports of 2 s', async () => {
  const copy = await seededCopy(LARGE);
  const t = openTestCore({}, copy.dir, { clockStart: seedTime(Date.now()) });
  const pool = createReaderPool({
    file: t.core.db.conn.name,
    entry: new URL('./slow-report.ts', import.meta.url),
    // The clock of this Core jumps, and the pool ends a read that is late.
    clock: realClock,
    logger: testKernel().logger,
    size: 2,
  });
  onTestFinished(async () => {
    await pool.close();
    t.close();
    copy.cleanup();
  });
  const client = createInProcessClient(t.core, 'local-desktop');
  // Both threads are up before anything is measured.
  await Promise.all([pool.read(slowReport, { ms: 1 }), pool.read(slowReport, { ms: 1 })]);

  const loop = monitorEventLoopDelay({ resolution: 1 });
  let over = false;
  const reports = Promise.all(
    [0, 1].map(async () => {
      for (let n = 0; n < 3; n++) await pool.read(slowReport, { ms: 2_000 });
    }),
  ).finally(() => (over = true));
  loop.enable();
  const { writes } = await observed(t.core.db, async () => {
    for (let n = 0; !over; n++) {
      t.clock.advance(1_000);
      await client.conversations.update({ id: idOf('cnv', 2 + (n % 500)), pinned: n % 2 === 0 });
      await wait(5);
    }
  });
  loop.disable();
  await reports;
  const [write, lag] = [percentile(writes, 0.99), loop.percentile(99) / 1e6];
  recordOther('L02 AC 2 write of a command under two reports, p99', write, 'ms', 5);
  recordOther('L02 AC 2 event loop under two reports, p99', lag, 'ms', 50);
  console.warn(
    `[perf] ${String(writes.length)} writes, median ${percentile(writes, 0.5).toFixed(2)} ms, longest ${Math.max(...writes).toFixed(1)} ms`,
  );
  expect(writes.length).toBeGreaterThan(200);
});
