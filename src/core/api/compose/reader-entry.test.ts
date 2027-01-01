import { afterEach, beforeEach, expect, it } from 'vitest';
import * as z from 'zod';
import { createReaderPool, type ReaderPool } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';

let t: MigratedTestDb;
let pool: ReaderPool;
beforeEach(() => {
  t = migratedTestDb();
  pool = createReaderPool({
    file: t.file,
    entry: new URL('./reader-entry.ts', import.meta.url),
    clock: t.clock,
    logger: t.logger,
  });
});
afterEach(async () => {
  await pool.close();
  t.close();
});

it('L02 §5.3: the entry loads without a bundler and refuses a read that no module lists', async () => {
  const unknown = { name: 'test.unknown', input: z.object({}), run: () => undefined };
  await expect(pool.read(unknown, {})).rejects.toMatchObject({
    code: 'core.internal',
    detail: 'unknown read test.unknown',
  });
});
