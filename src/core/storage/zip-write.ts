import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { KodaError } from '../kernel';

/**
 * A minimal streaming zip writer for `.koda.zip` exports (L02 §5.10). L02 names `yazl`; the M1
 * dependency freeze has none, so this writes the subset Koda needs: stored entries (no
 * compression), UTF-8 names, data descriptors, Unix modes. No ZIP64: an archive over 4 GiB or
 * 65 535 entries fails, which the report lists as an M1 limit.
 */

const U32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;
const FLAGS = 0x0808; // bit 3: data descriptor; bit 11: UTF-8 names
const MADE_BY = (3 << 8) | 20; // Unix, zip 2.0
const DOS_EPOCH = (1 << 5) | 1 | (0 << 9); // 1980-01-01, a fixed time: archives are reproducible

export interface ZipSource {
  name: string;
  /** A file to copy, or literal bytes. */
  file?: string;
  bytes?: Uint8Array;
  mode?: number;
  /** What the bytes have to be. An entry with others, or one that cannot be read, is left out. */
  sha256?: string;
  /** A file that others may delete meanwhile. One that cannot be read is left out (R5749). */
  mayBeGone?: boolean;
}

/** What was actually written for one entry: its name, SHA-256 and size. */
export interface ZipWritten {
  name: string;
  sha256: string;
  bytes: number;
}

interface Written {
  name: Buffer;
  crc: number;
  size: number;
  offset: number;
  mode: number;
}

function localHeader(name: Buffer): Buffer {
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(FLAGS, 6);
  h.writeUInt16LE(0, 8); // stored
  h.writeUInt16LE(0, 10);
  h.writeUInt16LE(DOS_EPOCH, 12);
  h.writeUInt16LE(name.length, 26);
  return Buffer.concat([h, name]);
}

function descriptor(w: Written): Buffer {
  const d = Buffer.alloc(16);
  d.writeUInt32LE(0x08074b50, 0);
  d.writeUInt32LE(w.crc, 4);
  d.writeUInt32LE(w.size, 8);
  d.writeUInt32LE(w.size, 12);
  return d;
}

function centralEntry(w: Written): Buffer {
  const h = Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50, 0);
  h.writeUInt16LE(MADE_BY, 4);
  h.writeUInt16LE(20, 6);
  h.writeUInt16LE(FLAGS, 8);
  h.writeUInt16LE(0, 10);
  h.writeUInt16LE(0, 12);
  h.writeUInt16LE(DOS_EPOCH, 14);
  h.writeUInt32LE(w.crc, 16);
  h.writeUInt32LE(w.size, 20);
  h.writeUInt32LE(w.size, 24);
  h.writeUInt16LE(w.name.length, 28);
  h.writeUInt32LE(((w.mode & 0xffff) << 16) >>> 0, 38);
  h.writeUInt32LE(w.offset, 42);
  return Buffer.concat([h, w.name]);
}

/**
 * Writes `entries` to `dest` (created exclusively), fsyncs it and returns its size. `last`, when
 * given, builds one more entry from the hashes and sizes of the bytes just written, so a manifest
 * describes exactly what the archive holds even if a source file changed meanwhile. A source that
 * is not what its `sha256` says, or that may be gone and is, is in neither.
 */
export async function writeZip(
  dest: string,
  entries: Iterable<ZipSource>,
  last?: (written: readonly ZipWritten[]) => ZipSource,
): Promise<number> {
  const file = await open(dest, 'wx', 0o600);
  const written: Written[] = [];
  const hashed: ZipWritten[] = [];
  let offset = 0;
  const put = async (bytes: Uint8Array) => {
    for (let done = 0; done < bytes.byteLength;) {
      const { bytesWritten } = await file.write(bytes, done, bytes.byteLength - done, offset);
      done += bytesWritten;
      offset += bytesWritten;
    }
  };
  const writeEntry = async (entry: ZipSource) => {
    if (written.length >= MAX_ENTRIES) {
      throw new KodaError('core.internal', { detail: 'archive over 65535 entries (no ZIP64)' });
    }
    const name = Buffer.from(entry.name, 'utf8');
    const w: Written = { name, crc: 0, size: 0, offset, mode: entry.mode ?? 0o100644 };
    await put(localHeader(name));
    const hash = createHash('sha256');
    let unread = false;
    async function* chunks(): AsyncGenerator<Uint8Array, void, void> {
      if (entry.file === undefined) return yield entry.bytes ?? new Uint8Array();
      try {
        yield* createReadStream(entry.file) as AsyncIterable<Uint8Array>;
      } catch (error) {
        if (entry.sha256 === undefined && !entry.mayBeGone) throw error;
        unread = true;
      }
    }
    for await (const chunk of chunks()) {
      w.crc = crc32(chunk, w.crc);
      w.size += chunk.byteLength;
      hash.update(chunk);
      await put(chunk);
    }
    const sha256 = hash.digest('hex');
    if (unread || (entry.sha256 !== undefined && entry.sha256 !== sha256)) {
      // The next entry begins where this one did.
      offset = w.offset;
      await file.truncate(offset);
      return;
    }
    if (w.size > U32 || offset > U32) {
      throw new KodaError('core.internal', { detail: 'archive over 4 GiB (no ZIP64)' });
    }
    await put(descriptor(w));
    written.push(w);
    hashed.push({ name: entry.name, sha256, bytes: w.size });
  };
  try {
    for (const entry of entries) await writeEntry(entry);
    if (last) await writeEntry(last(hashed));
    const cdStart = offset;
    for (const w of written) await put(centralEntry(w));
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(written.length, 8);
    eocd.writeUInt16LE(written.length, 10);
    eocd.writeUInt32LE(offset - cdStart, 12);
    eocd.writeUInt32LE(cdStart, 16);
    await put(eocd);
    await file.sync();
    return offset;
  } finally {
    await file.close();
  }
}
