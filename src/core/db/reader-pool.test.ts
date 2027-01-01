import { setImmediate as turn, setTimeout as wait } from 'node:timers/promises';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  count,
  crash,
  deaf,
  huge,
  pages,
  refuse,
  spin,
  mapped,
  twice,
  whole,
  write,
} from './reader-pool.fixture.ts';
import { createReaderPool, READ_GRACE_MS, READER_IDLE_MS, type ReaderPool } from './reader-pool';
import { startReader } from './reader-thread';
import { migratedTestDb, type MigratedTestDb } from './testing';

const FOREVER = 2_000_000_000;
/** About 2 s of SQLite on a CI machine. */
const LONG = 12_000_000;

let t: MigratedTestDb;
let pool: ReaderPool;
let warn: ReturnType<typeof vi.fn>;
const open = (size = 2) =>
  createReaderPool({
    file: t.file,
    entry: new URL('./reader-pool.fixture.ts', import.meta.url),
    clock: t.clock,
    logger: { ...t.logger, warn: warn as never },
    size,
  });
beforeEach(() => {
  t = migratedTestDb();
  warn = vi.fn();
  pool = open();
});
afterEach(async () => {
  await pool.close();
  t.close();
});

const insert = (key: string) =>
  t.db.write((tx) =>
    tx.conn.prepare('insert into kernel_meta (key, value, updated_at) values (?, 1, 0)').run(key),
  );
const rows = () => t.db.conn.prepare('select count(*) from kernel_meta').pluck().get() as number;
const code = (name: string) => expect.objectContaining({ code: name });

describe('L02 §5.3 reader pool', () => {
  it('reads every committed write and never writes', async () => {
    const before = await pool.read(count, { table: 'kernel_meta' });
    insert('one');
    const after = await pool.read(count, { table: 'kernel_meta' });
    expect([before.rows, after.rows]).toEqual([rows() - 1, rows()]);
    await expect(pool.read(write, {})).rejects.toEqual(code('core.internal'));
    expect(rows()).toBe(after.rows);
  });

  it('validates the input in the thread and keeps catalogued errors', async () => {
    await expect(pool.read(count, { table: 'secrets' })).rejects.toEqual(code('core.internal'));
    await expect(pool.read(refuse, {})).rejects.toEqual(code('db.busy'));
    await expect(pool.read(huge, {})).rejects.toEqual(code('core.internal'));
    expect((await pool.read(count, { table: 'kernel_meta' })).rows).toBe(rows());
  });

  it('streams pages on demand from one snapshot', async () => {
    const seen: number[] = [];
    for await (const page of pool.stream(pages, { rows: 10, size: 4 })) seen.push(page.length);
    expect(seen).toEqual([4, 4, 2]);

    const counts: number[] = [];
    for await (const value of pool.stream(twice, {})) {
      counts.push(value);
      insert(`during-${counts.length.toString()}`);
    }
    expect(counts).toEqual([rows() - 2, rows() - 2]);
  });

  it('frees the thread when the consumer leaves a stream', async () => {
    await pool.close();
    pool = open(1);
    for await (const page of pool.stream(pages, { rows: 1_000_000, size: 2 })) {
      expect(page).toEqual([1, 2]);
      break;
    }
    expect((await pool.read(count, { table: 'kernel_meta' })).rows).toBe(rows());
  });

  it('R4670: a stream left while its page is on the way leaves the thread ready', async () => {
    await pool.close();
    pool = open(1);
    // The page is at work at the abort, or the thread has not begun it yet.
    for (const pause of [5, 0]) {
      const leave = new AbortController();
      const stream = pool.stream(pages, { rows: 5e6, size: 500_000 }, { signal: leave.signal });
      expect((await stream.next()).value).toHaveLength(500_000);
      const next = stream.next();
      if (pause) await wait(pause);
      leave.abort();
      await expect(next).rejects.toEqual(code('rpc.cancelled'));
      await expect(pool.read(count, { table: 'kernel_meta' })).resolves.toMatchObject({
        thread: 1,
      });
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('R4670: a page refused before it starts closes its statement and keeps the thread', async () => {
    const exits: boolean[] = [];
    const entry = new URL('./reader-pool.fixture.ts', import.meta.url);
    const reader = startReader(entry, t.file, (expected) => exits.push(expected));
    const id = reader.nextId();
    await reader.request({ type: 'run', id, name: pages.name, input: { rows: 10, size: 2 } });
    reader.cancel(id);
    await expect(reader.request({ type: 'next', id })).rejects.toEqual(code('rpc.cancelled'));
    const after = { id: reader.nextId(), name: count.name, input: { table: 'kernel_meta' } };
    await expect(reader.request({ type: 'run', ...after })).resolves.toMatchObject({ ok: true });
    await reader.stop();
    expect(exits).toEqual([true]);
  });

  it('ends a cancelled scan at its next check and serves the next read on the same thread', async () => {
    await pool.close();
    pool = open(1);
    const abort = new AbortController();
    const long = pool.read(spin, { n: FOREVER }, { signal: abort.signal });
    const next = pool.read(count, { table: 'kernel_meta' });
    await turn();
    abort.abort();
    await expect(long).rejects.toEqual(code('rpc.cancelled'));
    expect((await next).rows).toBe(rows());
    expect(warn).not.toHaveBeenCalled();
  });

  it('a read past its limit fails with the code of its owner', async () => {
    const long = pool.read(
      spin,
      { n: FOREVER },
      { timeoutMs: 5_000, timeoutCode: 'storage.disk_full' },
    );
    await turn();
    t.clock.advance(5_000);
    await expect(long).rejects.toEqual(code('storage.disk_full'));
  });

  it('a read that waits longer than its limit leaves the queue', async () => {
    await pool.close();
    pool = open(1);
    const abort = new AbortController();
    const first = pool.read(spin, { n: FOREVER }, { signal: abort.signal });
    const queued = pool.read(count, { table: 'kernel_meta' }, { timeoutMs: 100 });
    await turn();
    t.clock.advance(100);
    await expect(queued).rejects.toEqual(code('db.busy'));
    abort.abort();
    await expect(first).rejects.toEqual(code('rpc.cancelled'));
  });

  it('replaces a thread that ignores a cancellation and waits for it on close', async () => {
    await pool.close();
    pool = open(1);
    const abort = new AbortController();
    const long = pool.read(deaf, { n: LONG }, { signal: abort.signal });
    await turn();
    abort.abort();
    await expect(long).rejects.toEqual(code('rpc.cancelled'));
    const next = pool.read(count, { table: 'kernel_meta' });
    t.clock.advance(READ_GRACE_MS);
    expect((await next).rows).toBe(rows());
    expect(warn).toHaveBeenCalledWith('reader thread ignored a cancellation', { stuck: 1 });
  });

  it('a crash fails its own read as retryable, and three in a minute leave one thread', async () => {
    for (let i = 0; i < 3; i++) {
      const failed = await pool.read(crash, {}).catch((error: unknown) => error);
      expect(failed).toMatchObject({ code: 'core.internal', retryable: true });
      expect((await pool.read(count, { table: 'kernel_meta' })).rows).toBe(rows());
    }
    expect(warn.mock.calls.map((call) => call[1] as unknown)).toEqual([
      { crashes: 1, limit: 2 },
      { crashes: 2, limit: 2 },
      { crashes: 3, limit: 1 },
    ]);
  });

  it('closes idle threads and starts one again on demand', async () => {
    await pool.read(count, { table: 'kernel_meta' });
    t.clock.advance(READER_IDLE_MS);
    expect((await pool.read(count, { table: 'kernel_meta' })).rows).toBe(rows());
  });

  it('close ends running and queued reads and refuses new ones', async () => {
    const reads = [1, 2, 3].map(() => pool.read(spin, { n: FOREVER }));
    const settled = Promise.allSettled(reads);
    await turn();
    await pool.close();
    for (const result of await settled)
      expect(result).toEqual({ status: 'rejected', reason: code('rpc.cancelled') });
    await expect(pool.read(count, { table: 'kernel_meta' })).rejects.toEqual(code('rpc.cancelled'));
  });

  it('R5496: background work takes one thread, and a read of a screen finds the other one free', async () => {
    const order: string[] = [];
    const run = async (name: string, work: Promise<unknown>) => {
      await work;
      order.push(name);
    };
    const first = pool.read(spin, { n: LONG }, { background: true });
    const second = pool.read(spin, { n: 1 }, { background: true });
    await Promise.all([
      run('first', first),
      run('second', second),
      run('screen', pool.read(count, { table: 'kernel_meta' })),
    ]);
    expect(order).toEqual(['screen', 'first', 'second']);
  });

  it('R5496: background work goes on after the thread of the one before it crashed', async () => {
    await expect(pool.read(crash, {}, { background: true })).rejects.toEqual(code('core.internal'));
    expect(await pool.read(spin, { n: 3 }, { background: true })).toBe(3);
  });

  it('R5517: a read without a limit goes on while the computer sleeps', async () => {
    const work = pool.read(spin, { n: LONG }, { background: true, timeoutMs: null });
    t.clock.advance(24 * 60 * 60_000);
    expect(await work).toBe(LONG);
  });

  it('L27 B13: a read of the whole file does not map it, and the next read maps again', async () => {
    const before = await pool.read(mapped, {});
    expect(before).toBeGreaterThan(0);
    expect(await pool.read(whole, {})).toBe(0);
    expect(await pool.read(mapped, {})).toBe(before);
  });

  it('L02 §5.3: writes commit and the Core stays responsive while two threads scan', async () => {
    const abort = new AbortController();
    const scans = [1, 2].map(() => pool.read(spin, { n: FOREVER }, { signal: abort.signal }));
    const settled = Promise.allSettled(scans);
    // The threads start and enter their scans.
    await wait(500);
    const lag = monitorEventLoopDelay({ resolution: 5 });
    const times: number[] = [];
    lag.enable();
    for (let i = 0; i < 200; i++) {
      const started = performance.now();
      insert(`write-${i.toString()}`);
      times.push(performance.now() - started);
      await wait(5);
    }
    lag.disable();
    abort.abort();
    await settled;
    times.sort((a, b) => a - b);
    const p99 = times[Math.floor(times.length * 0.99)] ?? Infinity;
    // The limits of AC 2 belong to release hardware (M11). These catch a scan on the Core thread.
    expect(p99).toBeLessThan(100);
    expect(lag.percentile(99) / 1e6).toBeLessThan(250);
  }, 60_000);
});
