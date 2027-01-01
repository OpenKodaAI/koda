import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Db } from '../db';
import { KodaError, type Clock, type IdGenerator } from '../kernel';
import { fsyncDir, hashFile, writeHashed } from './blob-files';
import type { KeyedMutex } from './keyed-mutex';
import { blobHex, blobPath, type StorageLayout } from './layout';
import {
  BLOB_OWNER_KINDS,
  type BlobInfo,
  type BlobOwner,
  type Blobs,
  type DiskMonitor,
  type FaultPoint,
} from './ports';

interface Raw {
  id: string;
  size_bytes: number;
  mime: string;
  status: BlobInfo['status'];
  zero_ref_since: number | null;
}

function hexOf(id: string): string {
  const hex = blobHex(id);
  if (!hex) throw new KodaError('core.internal', { detail: 'not a blob id' });
  return hex;
}

function checkOwner(owner: BlobOwner): void {
  if (!(BLOB_OWNER_KINDS as readonly string[]).includes(owner.kind) || owner.id.length === 0) {
    throw new KodaError('core.internal', { detail: `unregistered blob owner ${owner.kind}` });
  }
}

/** A sector that the disk does not give back is damage. Any other failure says nothing of the file. */
const hashOf = (path: string) =>
  hashFile(path).catch((error: unknown) => {
    if ((error as { code?: unknown }).code === 'EIO') return undefined;
    throw error;
  });

/**
 * The content-addressed blob store (L02 §5.6, states §4.1). Hashing and streaming to the temp
 * file run outside the per-hash mutex; everything that looks at or changes the final file or the
 * row of a hash runs under it.
 */
export function createBlobStore(deps: {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  layout: StorageLayout;
  mutex: KeyedMutex;
  disk: DiskMonitor;
  fault?: FaultPoint;
}): Blobs {
  const { db, clock, ids, layout, mutex, disk } = deps;
  const fault = async (point: string) => deps.fault?.(point);
  const c = db.conn;
  const getRaw = c.prepare('select * from blobs where id = ?');
  const countRefs = c.prepare('select count(*) from blob_refs where blob_id = ?').pluck();
  const insertBlob = c.prepare(
    `insert into blobs (id, size_bytes, mime, status, created_at) values (?, ?, ?, 'ok', ?)
     on conflict (id) do update set status = 'ok'`,
  );
  const insertRef = c.prepare(
    `insert into blob_refs (blob_id, owner_kind, owner_id, created_at) values (?, ?, ?, ?)
     on conflict (blob_id, owner_kind, owner_id) do update set created_at = excluded.created_at
     where excluded.owner_kind = 'link_preview'`,
  );
  const deleteRef = c.prepare(
    'delete from blob_refs where blob_id = ? and owner_kind = ? and owner_id = ?',
  );
  const stampZero = c.prepare('update blobs set zero_ref_since = ? where id = ?');
  const setStatus = c.prepare('update blobs set status = ?, verified_at = ? where id = ?');

  // The same hash can be acquired and released again before the mutex is available,
  // even in one clock tick. Capture that transition, including raw SQL writers, transactionally.
  db.write(({ conn }) =>
    conn.exec(`
    CREATE TEMP TABLE IF NOT EXISTS pending_version_prunes(blob_id TEXT PRIMARY KEY) STRICT;
    CREATE TEMP TRIGGER IF NOT EXISTS cancel_version_prune AFTER INSERT ON main.blob_refs
      BEGIN DELETE FROM pending_version_prunes WHERE blob_id=NEW.blob_id; END;
  `),
  );
  const markPruned = c.prepare('insert or ignore into pending_version_prunes values (?)');
  const consumePruned = c.prepare('delete from pending_version_prunes where blob_id = ?');
  const deletePruned = c.prepare(`delete from blobs where id=? and zero_ref_since is not null
    and not exists (select 1 from blob_refs where blob_id=?) and not exists (select 1 from tool_result_images where blob_id=blobs.id)
    and not exists (select 1 from native_tool_files where blob_id=blobs.id)`);

  const tmpPath = () => join(layout.blobsTmp, ids.ulid());

  /** Under the mutex: moves a verified temp file into place. */
  async function place(hex: string, tmp: string): Promise<void> {
    const final = blobPath(layout, hex);
    mkdirSync(dirname(final), { recursive: true, mode: 0o700 });
    try {
      renameSync(tmp, final);
    } catch (error) {
      // Windows does not replace a file that is being read. It may stay when its bytes are right.
      const right = existsSync(final) && (await hashOf(final)) === hex;
      rmSync(tmp, { force: true });
      if (right) return;
      throw error;
    }
    fsyncDir(dirname(final));
    await fault('blob.afterRename');
  }

  const store: Blobs = {
    async put(source, owner, options = {}) {
      checkOwner(owner);
      disk.assertWritable();
      const tmp = tmpPath();
      let written: { hex: string; size: number };
      try {
        written = await writeHashed(source, tmp, options.maxBytes);
        if (options.expectedId !== undefined && options.expectedId !== `blb_${written.hex}`) {
          throw new KodaError('upload.hash_mismatch');
        }
      } catch (error) {
        rmSync(tmp, { force: true });
        throw error;
      }
      // A crash here leaves only the temp file, which the boot sweep removes (AC 9).
      await fault('blob.afterTempWrite');
      const { hex, size } = written;
      const id = `blb_${hex}`;
      await mutex.run(hex, async () => {
        const row = getRaw.get(id) as Raw | undefined;
        if (existsSync(blobPath(layout, hex)) && row?.status === 'ok') rmSync(tmp, { force: true });
        else await place(hex, tmp);
        db.write((tx) => {
          insertBlob.run(id, size, options.mime ?? 'application/octet-stream', clock.now());
          insertRef.run(id, owner.kind, owner.id, clock.now());
          // Let db.write reject a thenable before the owner and reference can commit.
          return options.bind?.(tx, id, size);
        });
      });
      return { id, sizeBytes: size };
    },
    async putFile(source, expectedId) {
      const expected = hexOf(expectedId);
      disk.assertWritable();
      const tmp = tmpPath();
      const { hex } = await writeHashed(source, tmp);
      if (hex !== expected) {
        rmSync(tmp, { force: true });
        throw new KodaError('export.invalid_archive', {
          params: { problem: 'blob_hash_mismatch' },
          detail: expectedId,
        });
      }
      // Also over a file that counts as whole: nobody has looked at it since the disk took it (R5750).
      await mutex.run(hex, () => place(hex, tmp));
    },
    addRef(_tx, blobId, owner) {
      checkOwner(owner);
      insertRef.run(blobId, owner.kind, owner.id, clock.now());
    },
    removeRef(_tx, blobId, owner) {
      deleteRef.run(blobId, owner.kind, owner.id);
      // The trigger stamps SQLite's wall clock; the kernel clock is the one GC compares with.
      if (countRefs.get(blobId) === 0) stampZero.run(clock.now(), blobId);
    },
    pruneVersion(_tx, blobId, ownerId) {
      if (
        !deleteRef.run(blobId, 'artifact_version', ownerId).changes ||
        countRefs.get(blobId) !== 0
      )
        return;
      stampZero.run(clock.now(), blobId);
      markPruned.run(blobId);
    },
    async dropPrunedVersion(blobId) {
      const hex = hexOf(blobId);
      await mutex.run(hex, () =>
        db.write(() => {
          if (!consumePruned.run(blobId).changes) return;
          if (deletePruned.run(blobId, blobId).changes)
            rmSync(blobPath(layout, hex), { force: true });
        }),
      );
    },
    info(id) {
      const raw = getRaw.get(id) as Raw | undefined;
      if (!raw) return undefined;
      return {
        id: raw.id,
        sizeBytes: raw.size_bytes,
        mime: raw.mime,
        status: raw.status,
        zeroRefSince: raw.zero_ref_since,
        refs: countRefs.get(id) as number,
      };
    },
    resolve(id) {
      const info = store.info(id);
      const hex = blobHex(id);
      if (!info || !hex || info.status !== 'ok' || info.zeroRefSince !== null) return undefined;
      const path = blobPath(layout, hex);
      if (!existsSync(path)) {
        db.write(() => setStatus.run('missing', null, id));
        return undefined;
      }
      return { path, mime: info.mime, size: statSync(path).size };
    },
    pathOf: (id) => blobPath(layout, hexOf(id)),
    async verify(id) {
      const hex = hexOf(id);
      return mutex.run(hex, async () => {
        const path = blobPath(layout, hex);
        const status = !existsSync(path)
          ? 'missing'
          : (await hashOf(path)) === hex
            ? 'ok'
            : 'corrupt';
        db.write(() => setStatus.run(status, clock.now(), id));
        return status;
      });
    },
  };
  return store;
}
