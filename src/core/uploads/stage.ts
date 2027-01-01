import { lstat, mkdir, open, realpath, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { UploadIdSchema } from '@koda/contracts/entities/uploads';
import { KodaError } from '../kernel';
import { checkedFile } from './source';
import type { UploadResources } from './resources';

async function ensure(deps: UploadResources) {
  const root = join(await realpath(deps.dataDir), 'blobs');
  if ((await realpath(root)) !== root) throw new KodaError('upload.grant_invalid');
  const folder = join(root, 'uploads');
  await deps.withUploadDir(root, async (ref) => {
    await mkdir(join(ref, 'uploads'), { mode: 0o700 }).catch((err) => {
      if (err.code !== 'EEXIST') throw new KodaError('upload.not_found');
    });
  });
  if ((await realpath(folder)) !== folder || !(await lstat(folder)).isDirectory())
    throw new KodaError('upload.grant_invalid');
  return folder;
}

export function createStage(deps: UploadResources) {
  async function path(id: string) {
    return join(await ensure(deps), UploadIdSchema.parse(id));
  }
  async function create(id: string) {
    const dir = await ensure(deps);
    await deps.withUploadDir(dir, async (ref) => {
      const file = await open(join(ref, UploadIdSchema.parse(id)), 'wx', 0o600);
      await file.close();
    });
  }
  async function remove(id: string) {
    const dir = await ensure(deps);
    await deps.withUploadDir(dir, async (ref) => {
      const file = join(ref, UploadIdSchema.parse(id));
      const stat = await lstat(file).catch(() => null);
      if (stat?.isFile() && stat.nlink === 1) await unlink(file);
    });
  }
  async function append(id: string, bytes: Buffer, offset: number) {
    const file = await checkedFile(deps, await path(id), true);
    try {
      if (file.stat.size < offset) throw new KodaError('upload.offset_mismatch');
      // A crash can leave a tail beyond the durable offset. Overwrite only that tail on retry.
      if (file.stat.size > offset) await file.fh.truncate(offset);
      let at = 0;
      while (at < bytes.length) {
        const { bytesWritten } = await file.fh.write(bytes, at, bytes.length - at, offset + at);
        if (!bytesWritten) throw new KodaError('storage.disk_full');
        at += bytesWritten;
      }
      await file.fh.sync();
    } finally {
      await file.fh.close();
    }
  }
  async function recoverOrphans() {
    const dir = await ensure(deps);
    for (const name of await readdir(dir)) {
      if (!UploadIdSchema.safeParse(name).success) continue;
      await deps.mutex.run(name, async () => {
        const pending = deps.db.conn
          .prepare('SELECT 1 FROM uploads_pending WHERE id=? AND blob_id IS NULL')
          .get(name);
        if (!pending) await remove(name);
      });
    }
  }
  return { path, create, remove, append, recoverOrphans };
}
