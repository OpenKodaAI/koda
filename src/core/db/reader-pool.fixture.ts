import { workerData } from 'node:worker_threads';
import * as z from 'zod';
import { ReadFailure, serveReads, type ReadDefinition, type StreamDefinition } from './reads.ts';

/** Reads for reader-pool.test.ts. The same file is the entry of its reader threads. */
const none = z.object({});

export const count: ReadDefinition<{ table: string }, { rows: number; thread: number }> = {
  name: 'test.count',
  input: z.object({ table: z.enum(['kernel_meta']) }),
  run: ({ conn }, { table }) => ({
    rows: conn.prepare(`select count(*) from ${table}`).pluck().get() as number,
    thread: Number(conn.prepare('select 1').pluck().get()),
  }),
};

/** Counts to `n` in one statement, with a check once in 4,096 rows. */
export const spin: ReadDefinition<{ n: number }, number> = {
  name: 'test.spin',
  input: z.object({ n: z.int() }),
  run: ({ conn }, { n }) =>
    conn
      .prepare(
        `with recursive c(i) as (select 1 union all select i + 1 from c where i < ?
          and case when i % 4096 = 0 then check_read() else 1 end)
         select count(*) from c`,
      )
      .pluck()
      .get(n) as number,
};

/** The same statement without a check: nothing can end it early. */
export const deaf: ReadDefinition<{ n: number }, number> = {
  name: 'test.deaf',
  input: z.object({ n: z.int() }),
  run: ({ conn }, { n }) =>
    conn
      .prepare(
        'with recursive c(i) as (select 1 union all select i + 1 from c where i < ?) select count(*) from c',
      )
      .pluck()
      .get(n) as number,
};

export const write: ReadDefinition<object, void> = {
  name: 'test.write',
  input: none,
  run: ({ conn }) => void conn.exec("insert into kernel_meta values ('x', '1', 0)"),
};

export const refuse: ReadDefinition<object, void> = {
  name: 'test.refuse',
  input: none,
  run() {
    throw new ReadFailure('db.busy');
  },
};

export const crash: ReadDefinition<object, void> = {
  name: 'test.crash',
  input: none,
  run: () => process.exit(3),
};

export const huge: ReadDefinition<object, string> = {
  name: 'test.huge',
  input: none,
  run: () => 'x'.repeat(9 * 1024 * 1024),
};

export const pages: StreamDefinition<{ rows: number; size: number }, number[]> = {
  name: 'test.pages',
  input: z.object({ rows: z.int(), size: z.int() }),
  *pages({ conn }, { rows, size }) {
    let page: number[] = [];
    const all = conn
      .prepare(
        'with recursive c(i) as (select 1 union all select i + 1 from c where i < ?) select i from c',
      )
      .pluck()
      .iterate(rows) as IterableIterator<number>;
    for (const row of all) {
      page.push(row);
      if (page.length === size) {
        yield page;
        page = [];
      }
    }
    if (page.length > 0) yield page;
  },
};

/** The rows of a table at two moments of one read. */
export const twice: StreamDefinition<object, number> = {
  name: 'test.twice',
  input: none,
  *pages({ conn }) {
    const rows = conn.prepare('select count(*) from kernel_meta').pluck();
    yield rows.get() as number;
    yield rows.get() as number;
  },
};

/** How much of the file the thread may map. */
export const mapped: ReadDefinition<object, number> = {
  name: 'test.mapped',
  input: none,
  run: ({ conn }) => conn.pragma('mmap_size', { simple: true }) as number,
};
export const whole: ReadDefinition<object, number> = {
  ...mapped,
  name: 'test.whole',
  wholeFile: true,
};

const init = workerData as { cancelled?: unknown } | null;
if (init?.cancelled)
  serveReads([count, spin, deaf, write, refuse, crash, huge, pages, twice, mapped, whole]);
