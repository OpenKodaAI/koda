import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInProcessClient, fakeHostBridge, openTestCore } from '../api/testing';
import { tempDir, testKernel } from '../kernel/testing';

const LEAVES = 'update search_fts_data set block = zeroblob(8) where id > 100';
const STRUCTURE = 'delete from search_fts_data where id = 10';
/** The documents of the index cannot be made again. */
const STUCK =
  "create trigger stuck before delete on search_docs begin select raise(abort, 'stuck'); end";

describe('a broken text index (L02 §5.9, R5653, R5718)', { timeout: 60_000 }, () => {
  let kernel: ReturnType<typeof testKernel>;
  let tmp: ReturnType<typeof tempDir>;
  let close: () => void;
  beforeEach(() => {
    kernel = testKernel();
    tmp = tempDir();
  });
  afterEach(() => {
    close();
    tmp.cleanup();
  });

  async function open() {
    const t = openTestCore({}, join(tmp.path, 'data'), {
      ports: { clock: kernel.clock, ids: kernel.ids, hostBridge: fakeHostBridge({}) },
      storage: { osTmpDir: tmp.path },
    });
    close = () => t.close();
    const client = createInProcessClient(t.core);
    const { conn } = t.core.db;
    for (let i = 0; i < 30; i += 1) await client.tasks.create({ title: `Harbour ${i.toString()}` });
    await client.search.query({ q: 'harbour' });
    return {
      damage(sql: string) {
        conn.unsafeMode(true);
        conn.exec(sql);
        conn.unsafeMode(false);
      },
      async check(full = true) {
        const { value } = await client.storage.checkIntegrity({ full });
        kernel.clock.advance(0);
        let status = '';
        for await (const frame of await client.jobs.watch({ jobId: value.jobId }))
          if (frame.type === 'snapshot') status = frame.value.status;
        return status;
      },
      found: () =>
        client.search.query({ q: 'harbour' }).then(
          ({ groups }) => groups.length > 0,
          () => false,
        ),
      told: () =>
        conn
          .prepare("select count(*) from events where name = 'storage.integrity_failed'")
          .pluck()
          .get(),
      whole: () => {
        try {
          return conn.pragma('integrity_check', { simple: true }) === 'ok';
        } catch {
          return false;
        }
      },
    };
  }

  it.each([
    ['its leaves', LEAVES],
    ['its structure', STRUCTURE],
  ])('is made again when %s are damaged, and nobody has to restore a backup', async (_, damage) => {
    const { damage: hit, check, found, told, whole } = await open();
    hit(damage);
    expect(whole()).toBe(false);
    expect(await check()).toBe('done');
    expect([whole(), await found(), told()]).toEqual([true, true, 0]);
    // The structure of the index before the repair is still in the thread that checks.
    expect([await check(false), await check(), told()]).toEqual(['done', 'done', 0]);
  });

  it('is told to the person when it cannot be made again', async () => {
    const { damage, check, told } = await open();
    damage(LEAVES);
    damage(STUCK);
    expect(await check()).toBe('failed');
    expect(told()).toBe(1);
  });
});
