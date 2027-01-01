import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { seedImageRead } from '../../../test/fixtures/tool-image';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { createBlobMaintenance, GC_GRACE_MS, type BackupTimes } from './blob-gc';
import { createBlobStore } from './blob-store';
import { createDiskMonitor } from './disk';
import { createKeyedMutex } from './keyed-mutex';
import { blobPath, storageLayout } from './layout';
import type { FaultPoint } from './ports';

let t: MigratedTestDb;
let free: number | undefined;
let fault: FaultPoint | undefined;
let backupTimes: { daily: number | null; undo: number | null };

function setup() {
  const layout = storageLayout(t.dir);
  const mutex = createKeyedMutex();
  const disk = createDiskMonitor({ dataDir: t.dir, freeDiskBytes: () => free });
  const faultPoint: FaultPoint = (p) => fault?.(p);
  const blobs = createBlobStore({ ...t, layout, mutex, disk, fault: faultPoint });
  const backups: BackupTimes = {
    oldestDaily: () => backupTimes.daily,
    oldestUndo: () => backupTimes.undo,
  };
  const maint = createBlobMaintenance({
    ...{ ...t, layout, mutex, backups, fault: faultPoint },
    verify: blobs.verify,
  });
  return { layout, blobs, maint };
}

const bytes = (s: string) => new TextEncoder().encode(s);
const idOf = (s: string) => `blb_${createHash('sha256').update(s).digest('hex')}`;
const owner = (id: string) => ({ kind: 'upload' as const, id });
const rows = () => t.db.conn.prepare('select count(*) from blobs').pluck().get();

/** Ages every file under `dir` to `ms` (fake-clock time). */
function age(path: string, ms: number) {
  utimesSync(path, ms / 1000, ms / 1000);
}

beforeEach(() => {
  t = migratedTestDb();
  free = undefined;
  fault = undefined;
  backupTimes = { daily: null, undo: null };
});
afterEach(() => t.close());

describe('blob store (L02 §5.6)', () => {
  it.each([1, 0])(
    'never publishes a truncated blob when the first write returns %i',
    async (first) => {
      const { blobs, layout } = setup();
      const probe = await open(join(t.dir, 'probe'), 'wx');
      const handles = Object.getPrototypeOf(probe) as {
        write(chunk: Uint8Array): Promise<{ bytesWritten: number; buffer: Uint8Array }>;
      };
      await probe.close();
      const original = handles.write;
      const partial = vi.spyOn(handles, 'write').mockImplementationOnce(function (
        this: typeof handles,
        chunk,
      ) {
        return original.call(this, chunk.subarray(0, first));
      });
      try {
        const text = 'a complete chunk';
        const id = idOf(text);
        const result = blobs.put(bytes(text), owner('upl_partial'), { expectedId: id });
        if (first === 0) {
          await expect(result).rejects.toMatchObject({ code: 'storage.dir_unavailable' });
          expect(rows()).toBe(0);
          expect(existsSync(blobs.pathOf(id))).toBe(false);
        } else {
          await expect(result).resolves.toMatchObject({ id, sizeBytes: bytes(text).length });
          expect(readFileSync(blobs.pathOf(id), 'utf8')).toBe(text);
        }
        expect(readdirSync(layout.blobsTmp)).toEqual([]);
      } finally {
        partial.mockRestore();
      }
    },
  );

  it('rejects streamed upload size and hash mismatches before publishing bytes or an owner', async () => {
    const { blobs, layout } = setup();
    const source = bytes('test');
    const ref = owner('upl_test');
    await expect(blobs.put(source, ref, { maxBytes: 3 })).rejects.toMatchObject({
      code: 'upload.too_large',
    });
    await expect(blobs.put(source, ref, { expectedId: idOf('other') })).rejects.toMatchObject({
      code: 'upload.hash_mismatch',
    });
    expect(readdirSync(layout.blobsTmp)).toEqual([]);
    expect(existsSync(blobs.pathOf(idOf('test')))).toBe(false);
    expect(rows()).toBe(0);
  });

  it('rejects an asynchronous owner bind before committing the blob and reference', async () => {
    const { blobs } = setup();
    await expect(
      blobs.put(bytes('test'), owner('upl_async'), {
        bind: () => Promise.resolve(),
      }),
    ).rejects.toMatchObject({ code: 'core.internal' });
    expect(rows()).toBe(0);
    expect(t.db.conn.prepare('select count(*) from blob_refs').pluck().get()).toBe(0);
  });

  it('binds a pending upload after the reference and rolls back both when binding fails', async () => {
    const { blobs } = setup();
    const source = bytes('hé');
    const ref = owner('upl_test');
    const bind = vi.fn((tx: WriteTx, id: string, size: number) => {
      expect(tx.conn.inTransaction).toBe(true);
      expect(blobs.info(id)).toMatchObject({ refs: 1, sizeBytes: 3 });
      expect(size).toBe(3);
      tx.conn
        .prepare('insert into kernel_meta(key,value,updated_at) values (?, ?, 0)')
        .run('test', 'true');
      throw new KodaError('upload.expired');
    });
    await expect(blobs.put(source, ref, { bind })).rejects.toMatchObject({
      code: 'upload.expired',
    });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(rows()).toBe(0);
    expect(t.db.conn.prepare("select 1 from kernel_meta where key='test'").get()).toBeUndefined();
    const result = await blobs.put(source, ref, { expectedId: idOf('hé'), maxBytes: 3 });
    expect(blobs.info(result.id)).toMatchObject({ refs: 1, sizeBytes: 3 });
  });

  it('L02 AC 7: same bytes for two owners → one file, one row, two refs', async () => {
    const { blobs, layout } = setup();
    const a = await blobs.put(bytes('hello'), owner('upl_a'));
    const b = await blobs.put(bytes('hello'), owner('upl_b'));
    expect(a.id).toBe(b.id);
    expect(a.id).toBe(idOf('hello'));
    expect(rows()).toBe(1);
    expect(blobs.info(a.id)).toMatchObject({ refs: 2, zeroRefSince: null, sizeBytes: 5 });
    expect(readFileSync(blobs.pathOf(a.id), 'utf8')).toBe('hello');
    expect(readdirSync(layout.blobsTmp)).toEqual([]);
    t.db.write((tx) => blobs.removeRef(tx, a.id, owner('upl_a')));
    expect(blobs.info(a.id)?.zeroRefSince).toBeNull();
    t.db.write((tx) => blobs.removeRef(tx, a.id, owner('upl_b')));
    expect(blobs.info(a.id)?.zeroRefSince).toBe(t.clock.now());
  });

  it('L02 AC 8: preview cache refresh and expiry preserve other blob owners and the GC grace period', async () => {
    const { blobs, maint } = setup();
    const cache = { kind: 'link_preview' as const, id: 'page' };
    const { id } = await blobs.put(bytes('image'), cache);
    const shared = await blobs.put(bytes('shared'), cache);
    await blobs.put(bytes('shared'), owner('upl_1'));
    t.clock.advance(GC_GRACE_MS - 1);
    await blobs.put(bytes('image'), cache);
    t.clock.advance(1);
    expect(await maint.gc()).toBe(0);
    expect(blobs.info(shared.id)?.refs).toBe(1);
    expect(blobs.info(id)?.refs).toBe(1);
    t.clock.advance(GC_GRACE_MS - 1);
    expect(await maint.gc()).toBe(0);
    expect(blobs.info(id)).toMatchObject({ refs: 0, zeroRefSince: t.clock.now() });
    t.clock.advance(GC_GRACE_MS);
    expect(await maint.gc()).toBe(1);
    expect(blobs.resolve(shared.id)).toBeDefined();
  });

  it('L02 AC 8: zero refs for 24 h → GC removes file and row; a new ref cancels it', async () => {
    const { blobs, maint } = setup();
    const kept = await blobs.put(bytes('kept'), owner('upl_1'));
    const gone = await blobs.put(bytes('gone'), owner('upl_2'));
    t.db.write((tx) => {
      blobs.removeRef(tx, kept.id, owner('upl_1'));
      blobs.removeRef(tx, gone.id, owner('upl_2'));
    });
    t.clock.advance(GC_GRACE_MS - 1);
    expect(await maint.gc()).toBe(0);
    t.db.write((tx) => blobs.addRef(tx, kept.id, owner('upl_3')));
    t.clock.advance(1);
    expect(await maint.gc()).toBe(1);
    expect(existsSync(blobs.pathOf(gone.id))).toBe(false);
    expect(blobs.info(gone.id)).toBeUndefined();
    expect(blobs.info(kept.id)?.refs).toBe(1);
    expect(existsSync(blobs.pathOf(kept.id))).toBe(true);
  });

  it('GC keeps a blob a kept daily backup may still reference (≤ 8 days)', async () => {
    const { blobs, maint } = setup();
    backupTimes.daily = t.clock.now() - 1;
    const b = await blobs.put(bytes('x'), owner('upl_1'));
    t.db.write((tx) => blobs.removeRef(tx, b.id, owner('upl_1')));
    t.clock.advance(GC_GRACE_MS);
    expect(await maint.gc()).toBe(0);
    t.clock.advance(8 * GC_GRACE_MS);
    expect(await maint.gc()).toBe(1);
  });

  it('L02 AC 37: pruning bypasses the grace period and backups only on the last version ref', async () => {
    const { blobs, maint } = setup();
    const version = { kind: 'artifact_version' as const, id: 'art_1:3' };
    const { id } = await blobs.put(bytes('last'), version);
    const shared = await blobs.put(bytes('shared'), version);
    const extra = owner('shared');
    backupTimes.daily = t.clock.now() - 1;
    t.db.write((tx) => {
      blobs.addRef(tx, shared.id, extra);
      blobs.pruneVersion(tx, id, version.id);
      blobs.pruneVersion(tx, shared.id, version.id);
      blobs.removeRef(tx, shared.id, extra);
    });
    await blobs.dropPrunedVersion(id);
    await blobs.dropPrunedVersion(shared.id);
    expect(existsSync(blobs.pathOf(id))).toBe(false);
    expect(blobs.info(id)).toBeUndefined();
    expect(existsSync(blobs.pathOf(shared.id))).toBe(true);
    backupTimes.daily = null;
    t.clock.advance(GC_GRACE_MS - 1);
    expect(await maint.gc()).toBe(0);
    t.clock.advance(1);
    expect(await maint.gc()).toBe(1);
  });

  it('L02 AC 37: rollback and same-tick reacquisition cancel a queued deletion', async () => {
    const { blobs } = setup();
    const version = { kind: 'artifact_version' as const, id: 'art_1:2' };
    const { id } = await blobs.put(bytes('renew'), version);
    const prune = (tx: WriteTx) => blobs.pruneVersion(tx, id, version.id);
    expect(() =>
      t.db.write((tx) => {
        prune(tx);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    await blobs.dropPrunedVersion(id);
    expect(blobs.info(id)?.refs).toBe(1);
    t.db.write(prune);
    const drop = blobs.dropPrunedVersion(id);
    t.db.write((tx) => {
      blobs.addRef(tx, id, owner('again'));
      blobs.removeRef(tx, id, owner('again'));
      blobs.pruneVersion(tx, id, version.id);
    });
    await drop;
    expect(blobs.info(id)).toMatchObject({ refs: 0, zeroRefSince: t.clock.now() });
    expect(existsSync(blobs.pathOf(id))).toBe(true);
  });

  it('L02 AC 9: a crash between temp write and rename leaves no row; boot removes the temp', async () => {
    const { blobs, maint, layout } = setup();
    fault = (p) => {
      if (p === 'blob.afterTempWrite') throw new Error('crash');
    };
    await expect(blobs.put(bytes('lost'), owner('upl_1'))).rejects.toThrow('crash');
    expect(rows()).toBe(0);
    expect(readdirSync(layout.blobsTmp)).toHaveLength(1);
    maint.sweepAtBoot();
    expect(readdirSync(layout.blobsTmp)).toEqual([]);
  });

  it('L02 AC 15: with 400 MiB free a blob write fails storage.disk_full', async () => {
    const { blobs } = setup();
    free = 400 * 1024 * 1024;
    await expect(blobs.put(bytes('x'), owner('upl_1'))).rejects.toMatchObject({
      code: 'storage.disk_full',
    });
  });

  it('resolve serves only an ok, referenced blob and marks an absent file missing', async () => {
    const { blobs, maint } = setup();
    const b = await blobs.put(bytes('img'), owner('upl_1'));
    expect(blobs.resolve(b.id)).toMatchObject({ size: 3, mime: 'application/octet-stream' });
    writeFileSync(blobs.pathOf(b.id), 'tampered');
    expect(await blobs.verify(b.id)).toBe('corrupt');
    expect(blobs.resolve(b.id)).toBeUndefined();
    await blobs.put(bytes('img'), owner('upl_2'));
    expect(blobs.info(b.id)?.status).toBe('ok');
    const c = await blobs.put(bytes('gone'), owner('upl_3'));
    await import('node:fs').then((fs) => fs.rmSync(blobs.pathOf(c.id)));
    expect(await maint.reconcile()).toMatchObject({ markedMissing: 1 });
    expect(blobs.info(c.id)?.status).toBe('missing');
  });
});

describe('blob races (L02 AC 20, fault injection)', () => {
  it('L02 AC 20: GC deleting a hash while a writer of the same bytes runs ends with file, row and ref', async () => {
    const { blobs, maint } = setup();
    const b = await blobs.put(bytes('race'), owner('upl_1'));
    t.db.write((tx) => blobs.removeRef(tx, b.id, owner('upl_1')));
    t.clock.advance(GC_GRACE_MS);
    let releaseGc!: () => void;
    let gcPaused!: () => void;
    const paused = new Promise<void>((r) => (gcPaused = r));
    fault = (p) =>
      p === 'gc.afterUnlink'
        ? new Promise<void>((r) => {
            releaseGc = r;
            gcPaused();
          })
        : undefined;
    const gc = maint.gc();
    await paused;
    const write = blobs.put(bytes('race'), owner('upl_2'));
    await new Promise((r) => setImmediate(r));
    releaseGc();
    await gc;
    await write;
    expect(existsSync(blobs.pathOf(b.id))).toBe(true);
    expect(blobs.info(b.id)).toMatchObject({ refs: 1, status: 'ok', zeroRefSince: null });
    expect(rows()).toBe(1);
  });

  it('L02 AC 20: a ref added between GC unlinking the file and deleting the row keeps the row (review M1 #16)', async () => {
    const { blobs, maint } = setup();
    const b = await blobs.put(bytes('late ref'), owner('upl_1'));
    t.db.write((tx) => blobs.removeRef(tx, b.id, owner('upl_1')));
    t.clock.advance(GC_GRACE_MS);
    fault = (p) => {
      if (p === 'gc.afterUnlink') t.db.write((tx) => blobs.addRef(tx, b.id, owner('upl_2')));
    };
    await expect(maint.gc()).resolves.toBe(0);
    // The file went first; the row stays, referenced, and says what is true of it.
    expect(blobs.info(b.id)).toMatchObject({ refs: 1, status: 'missing' });
  });

  it('L02 AC 20: reconcile between a writer rename and its transaction keeps the file', async () => {
    const { blobs, maint } = setup();
    let release!: () => void;
    let renamed!: () => void;
    const atRename = new Promise<void>((r) => (renamed = r));
    fault = (p) =>
      p === 'blob.afterRename'
        ? new Promise<void>((r) => {
            release = r;
            renamed();
          })
        : undefined;
    const write = blobs.put(bytes('fresh'), owner('upl_1'));
    await atRename;
    const path = blobs.pathOf(idOf('fresh'));
    age(path, t.clock.now() - 2 * GC_GRACE_MS);
    t.clock.advance(10 * GC_GRACE_MS);
    const reconcile = maint.reconcile();
    release();
    await write;
    await reconcile;
    expect(existsSync(path)).toBe(true);
    expect(blobs.info(idOf('fresh'))?.refs).toBe(1);
  });

  it('L02 AC 20: writing bytes whose row is corrupt replaces the file and sets ok', async () => {
    const { blobs } = setup();
    const b = await blobs.put(bytes('fix me'), owner('upl_1'));
    writeFileSync(blobs.pathOf(b.id), 'garbage');
    expect(await blobs.verify(b.id)).toBe('corrupt');
    await blobs.put(bytes('fix me'), owner('upl_2'));
    expect(readFileSync(blobs.pathOf(b.id), 'utf8')).toBe('fix me');
    expect(blobs.info(b.id)?.status).toBe('ok');
  });
});

describe('blob reconcile (L02 §5.6)', () => {
  function orphan(layout: ReturnType<typeof storageLayout>, content: string, mtime: number) {
    const hex = createHash('sha256').update(content).digest('hex');
    const path = blobPath(layout, hex);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    age(path, mtime);
    return path;
  }

  it('L02 AC 40: a row-less file newer than the oldest kept pre-restore backup stays', async () => {
    const { maint, layout } = setup();
    const now = t.clock.now();
    backupTimes.undo = now - 3 * GC_GRACE_MS;
    const protectedFile = orphan(layout, 'after backup', now - 2 * GC_GRACE_MS);
    const oldFile = orphan(layout, 'before backup', now - 4 * GC_GRACE_MS);
    const young = orphan(layout, 'young', now - 60_000);
    const tmp = join(layout.blobsTmp, 'stale');
    mkdirSync(layout.blobsTmp, { recursive: true });
    writeFileSync(tmp, 'x');
    age(tmp, now - 2 * 3_600_000);
    const result = await maint.reconcile();
    expect(existsSync(protectedFile)).toBe(true);
    expect(existsSync(young)).toBe(true);
    expect(existsSync(oldFile)).toBe(false);
    expect(existsSync(tmp)).toBe(false);
    expect(result.removedFiles).toBe(2);
  });

  it('protection by an undo backup is capped at 8 days', async () => {
    const { maint, layout } = setup();
    const now = t.clock.now();
    backupTimes.undo = now - 30 * GC_GRACE_MS;
    const file = orphan(layout, 'nine days', now - 9 * GC_GRACE_MS);
    await maint.reconcile();
    expect(existsSync(file)).toBe(false);
  });
});

it.each(['steps', 'agents', 'conversations'] as const)(
  'L02 §5.6: a bound image survives GC before repair and releases on cascade from %s',
  async (table) => {
    const { blobs, maint } = setup();
    const { agentId, step: id, runId } = seedImageRead(t, 'done');
    const { conn } = t.db;
    const tool = { kind: 'tool_result' as const, id };
    const image = await blobs.put(bytes('rendition'), tool);
    conn.prepare('insert into tool_result_images values(?,0,?)').run(id, image.id);
    t.db.write((tx) => blobs.removeRef(tx, image.id, tool));
    t.clock.advance(GC_GRACE_MS + 1);
    expect(await maint.gc()).toBe(0);
    expect(existsSync(blobs.pathOf(image.id))).toBe(true);
    t.db.write((tx) => blobs.addRef(tx, image.id, tool));
    if (table === 'agents') conn.prepare('delete from agents where id=?').run(agentId);
    else if (table === 'conversations')
      conn
        .prepare('delete from conversations where id=(select conversation_id from runs where id=?)')
        .run(runId);
    else conn.prepare('delete from steps where id=?').run(id);
    expect(blobs.info(image.id)?.refs).toBe(0);
    // The deletion trigger timestamps the last reference with SQLite's wall clock.
    const released = blobs.info(image.id)?.zeroRefSince;
    expect(released).toBeTypeOf('number');
    t.clock.advance(Math.max(0, Number(released) - t.clock.now()));
    t.clock.advance(GC_GRACE_MS + 1);
    expect(await maint.gc()).toBe(1);
  },
);

it('L02 §5.6 / L16 AC 27: protects a native file from version pruning and GC until its last owner goes away', async () => {
  const { blobs, maint } = setup();
  const { step } = seedImageRead(t, 'running');
  const tool = { kind: 'tool_result' as const, id: step };
  const file = await blobs.put(bytes('inert'), tool);
  const copy = { kind: 'artifact_version' as const, id: 'version:1' };
  t.db.write((tx) => {
    tx.conn
      .prepare('insert into native_tool_files(step_id,blob_id) values(?,?)')
      .run(step, file.id);
    blobs.addRef(tx, file.id, copy);
    blobs.removeRef(tx, file.id, tool);
    blobs.pruneVersion(tx, file.id, copy.id);
  });
  await blobs.dropPrunedVersion(file.id);
  t.clock.advance(GC_GRACE_MS + 1);
  expect(await maint.gc()).toBe(0);
  expect(existsSync(blobs.pathOf(file.id))).toBe(true);
  t.db.conn.prepare('delete from steps where id=?').run(step);
  expect(await maint.gc()).toBe(1);
});
