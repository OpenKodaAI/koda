import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { KodaError } from '../kernel';

/** L02 §5.6: max blob size 4 GiB (module limits are lower, L14). */
export const MAX_BLOB_BYTES = 4 * 1024 * 1024 * 1024;

export function toReadable(source: Readable | Uint8Array): Readable {
  return source instanceof Uint8Array ? Readable.from([source]) : source;
}

/** A successful write can store only a prefix. A zero-byte result cannot make progress. */
async function writeChunk(file: FileHandle, chunk: Uint8Array) {
  let offset = 0;
  while (offset < chunk.length) {
    const { bytesWritten } = await file.write(chunk.subarray(offset));
    if (bytesWritten === 0) throw new KodaError('storage.dir_unavailable');
    offset += bytesWritten;
  }
}

/** Streams `source` into `path` while hashing it, then fsyncs. Returns the hex digest and size. */
export async function writeHashed(
  source: Readable | Uint8Array,
  path: string,
  maxBytes = MAX_BLOB_BYTES,
): Promise<{ hex: string; size: number }> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new KodaError('upload.too_large');
  const hash = createHash('sha256');
  const file = await open(path, 'wx', 0o600);
  let size = 0;
  try {
    for await (const chunk of toReadable(source)) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Uint8Array);
      size += bytes.byteLength;
      if (size > maxBytes || size > MAX_BLOB_BYTES) throw new KodaError('upload.too_large');
      hash.update(bytes);
      await writeChunk(file, bytes);
    }
    await file.sync();
  } finally {
    await file.close();
  }
  return { hex: hash.digest('hex'), size };
}

/** SHA-256 hex of a file, streaming. */
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** fsync of a directory so a rename into it survives power loss (no-op where unsupported). */
export function fsyncDir(dir: string): void {
  if (process.platform === 'win32' || !existsSync(dir)) return;
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
