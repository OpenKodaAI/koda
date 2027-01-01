import { workerData } from 'node:worker_threads';
import * as z from 'zod';
import { serveReads, type ReadDefinition } from '../../src/core/db/reads.ts';

/** A report that keeps its reader busy for `ms`. This file is the entry of the reader threads too. */
export const slowReport: ReadDefinition<{ ms: number }, number> = {
  name: 'perf.slowReport',
  input: z.object({ ms: z.int() }),
  run({ conn }, { ms }) {
    const scan = conn.prepare(
      `select sum(requests) from (select model_id, count(*) as requests
         from usage_events group by model_id, at / 3600000)`,
    );
    const end = performance.now() + ms;
    let rows = 0;
    while (performance.now() < end) rows += scan.pluck().get() as number;
    return rows;
  },
};

const init = workerData as { cancelled?: unknown } | null;
if (init?.cancelled) serveReads([slowReport]);
