import { constants } from 'node:fs';
import { lstat, open, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { READ_BYTES } from '@koda/contracts/entities/uploads';
import { KodaError } from '../kernel';
import type { SpaceReservation } from '../storage';
import { digest } from './derive';
import { VERSION_LIMIT } from './file-types';
import { directories, forbidden, sameFile } from './paths';
import type { ArtifactSnapshot, FrameDeps, FrameFile } from './ports';

const MEMORY_BYTES = 32 * 1024 * 1024;
const SMALL_FILE = 2 * READ_BYTES;
type Append = (data: Uint8Array) => Promise<void>;

async function anonymous(deps: FrameDeps) {
  const dir = await directories(deps, deps.dataDir, ['cache', 'artifact-frames']);
  return deps.files.withDirectory(deps.dataDir, dir, 'write', async (folder, check) => {
    if (folder.real !== dir) forbidden();
    await check();
    const id = Buffer.from(deps.random(16)).toString('hex');
    const path = join(folder.ref, id + '.tmp');
    const fh = await open(
      path,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await check();
      if (!sameFile(await fh.stat(), await lstat(path))) forbidden();
      // No payload is ever visible by name, even if the Core exits mid-copy.
      await unlink(path);
      return fh;
    } catch (error) {
      await fh.close();
      throw error;
    }
  });
}

async function read(fh: FileHandle, position: number, length: number) {
  const result = Buffer.alloc(length);
  for (let n = 0; n < length;) {
    const { bytesRead } = await fh.read(result, n, length - n, position + n);
    if (!bytesRead) forbidden();
    n += bytesRead;
  }
  return result;
}

export function frameStorage(deps: FrameDeps) {
  let available = MEMORY_BYTES;
  return () => {
    let spill: FileHandle | undefined;
    let next = 0;
    let used = 0;
    const reservations: SpaceReservation[] = [];
    const files = new Map<
      string,
      { size: number; read: (offset: number, length: number) => Promise<Buffer> }
    >();

    async function store(name: string, size: number, copy: (append: Append) => Promise<void>) {
      const lease = deps.accounting.reserveWorkspace(size, 'artifact');
      reservations.push(lease);
      const fh = (spill ??= await anonymous(deps));
      const start = next;
      if (!Number.isSafeInteger(start + size)) forbidden();
      await copy(async (bytes) => {
        if (next + bytes.byteLength > start + size) forbidden();
        for (let n = 0; n < bytes.byteLength;) {
          const { bytesWritten } = await fh.write(bytes, n, bytes.byteLength - n, next);
          if (!bytesWritten) forbidden();
          n += bytesWritten;
          next += bytesWritten;
        }
      });
      if (next !== start + size) forbidden();
      files.set(name, { size, read: (offset, length) => read(fh, start + offset, length) });
    }

    async function add(file: FrameFile) {
      const { size, name } = file;
      if (files.has(name) || !Number.isSafeInteger(size) || size < 0) forbidden();
      if (size > SMALL_FILE || size > available) return store(name, size, file.copy);
      available -= size;
      used += size;
      const data = await file.read(size);
      if (data.length !== size) forbidden();
      files.set(name, {
        size,
        read: (offset, length) => Promise.resolve(data.subarray(offset, offset + length)),
      });
    }

    return {
      async capture(entry: string, source: ArtifactSnapshot) {
        const data = await entryData(deps, source, VERSION_LIMIT);
        await add({
          name: entry,
          size: data.length,
          read: async () => data,
          copy: (fn) => fn(data),
        });
        for await (const file of source.files()) await add(file);
        source.check();
      },
      async read(name: string, offset: number) {
        const file = files.get(name);
        if (!file || !Number.isSafeInteger(offset) || offset < 0 || offset > file.size) return null;
        if (offset === file.size && offset !== 0) return null;
        const data = await file.read(offset, Math.min(file.size - offset, READ_BYTES));
        return { size: file.size, data: data.toString('base64') };
      },
      async close() {
        files.clear();
        available += used;
        used = 0;
        try {
          await spill?.close();
        } finally {
          for (const lease of reservations.splice(0)) lease.release();
        }
      },
    };
  };
}
export type FrameStorage = ReturnType<ReturnType<typeof frameStorage>>;

export async function entryData(deps: FrameDeps, source: ArtifactSnapshot, limit: number) {
  source.check();
  const data = await deps.readBlob(source.blobId, limit);
  if (data.length > limit || 'blb_' + digest(data) !== source.blobId)
    throw new KodaError('artifact.preview_failed');
  source.check();
  return data;
}
