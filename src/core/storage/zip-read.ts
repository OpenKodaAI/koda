import { closeSync, createReadStream, fstatSync, openSync, readSync } from 'node:fs';
import { pipeline, Readable, Transform } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import { KodaError } from '../kernel';

/**
 * A minimal zip reader for import archives (L02 §5.10; `yauzl` is not in the M1 dependency set).
 * Reads the central directory only (local headers are never trusted for sizes), supports stored
 * and deflated entries, and fails `export.invalid_archive` on anything malformed.
 */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  /** Unix `st_mode` from the external attributes, when the archive was made on Unix. */
  unixMode: number | null;
  /** MS-DOS attribute bits (low byte of the external attributes). */
  dosAttributes: number;
  isDirectory: boolean;
}

const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
/**
 * The central directory is read into memory: 65 535 entries of at most 46 + 3 × 65 535 bytes
 * could claim gigabytes. 64 MiB holds every directory a Koda export writes (L02 §5.10).
 */
export const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;

function invalid(problem: string, entry?: string): KodaError {
  return new KodaError('export.invalid_archive', {
    params: entry ? { problem, entry: entry.slice(0, 512) } : { problem },
  });
}

export function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const n = readSync(fd, buf, 0, length, position);
  if (n !== length) throw invalid('truncated');
  return buf;
}

/** Lists the entries of the zip at `path` from its central directory. */
export function readZipDirectory(path: string): ZipEntry[] {
  const fd = openSync(path, 'r');
  try {
    return readZipListing(fd);
  } finally {
    closeSync(fd);
  }
}

export interface ListedEntry extends ZipEntry {
  crc: number;
  flags: number;
  attributes: number;
  directoryAt: number;
}

function endOfDirectory(fd: number) {
  const size = fstatSync(fd).size;
  if (size < EOCD_MIN) throw invalid('not_a_zip');
  const tailLength = Math.min(size, EOCD_MIN + MAX_COMMENT);
  const tail = readAt(fd, size - tailLength, tailLength);
  let at = -1;
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      at = i;
      break;
    }
  }
  if (at < 0) throw invalid('not_a_zip');
  return { tail, at, tailLength, size };
}

function readDirectory(fd: number, maxFiles?: number) {
  const { tail, at, tailLength, size } = endOfDirectory(fd);
  const count = tail.readUInt16LE(at + 10);
  const cdSize = tail.readUInt32LE(at + 12);
  const cdOffset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw invalid('zip64_unsupported');
  if (cdSize > MAX_DIRECTORY_BYTES) throw invalid('directory_too_large');
  if (cdOffset + cdSize > size) throw invalid('truncated');
  if (maxFiles !== undefined) {
    if (count > maxFiles) throw new KodaError('import.too_large');
    if (
      at + EOCD_MIN + tail.readUInt16LE(at + 20) !== tailLength ||
      tail.readUInt32LE(at + 4) !== 0 ||
      tail.readUInt16LE(at + 8) !== count ||
      cdOffset + cdSize !== size - tailLength + at
    )
      throw invalid('bad_directory');
  }
  const cd = readAt(fd, cdOffset, cdSize);
  return { count, cdOffset, cd };
}

/** The package reader pins one descriptor across validation and decompression. */
export function readZipListing(fd: number, maxFiles?: number): ListedEntry[] {
  const { count, cdOffset, cd } = readDirectory(fd, maxFiles);
  const entries: ListedEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw invalid('bad_directory');
    const madeBy = cd.readUInt16LE(p + 4);
    const nameLength = cd.readUInt16LE(p + 28);
    const extraLength = cd.readUInt16LE(p + 30);
    const commentLength = cd.readUInt16LE(p + 32);
    const external = cd.readUInt32LE(p + 38);
    const nameBytes = cd.subarray(p + 46, p + 46 + nameLength);
    const name = new TextDecoder('utf-8', {
      fatal: maxFiles !== undefined,
      ignoreBOM: true,
    }).decode(nameBytes);
    const unixMode = madeBy >> 8 === 3 ? (external >>> 16) & 0xffff : null;
    entries.push({
      name,
      crc: cd.readUInt32LE(p + 16),
      flags: cd.readUInt16LE(p + 8),
      attributes: external,
      directoryAt: cdOffset,
      method: cd.readUInt16LE(p + 10),
      compressedSize: cd.readUInt32LE(p + 20),
      size: cd.readUInt32LE(p + 24),
      localOffset: cd.readUInt32LE(p + 42),
      unixMode,
      dosAttributes: external & 0xff,
      isDirectory: name.endsWith('/'),
    });
    p += 46 + nameLength + extraLength + commentLength;
  }
  if (maxFiles !== undefined && p !== cd.length) throw invalid('bad_directory');
  return entries;
}
/** A stream of the entry's uncompressed bytes (stored or deflated). */
export function openZipEntry(path: string, entry: ZipEntry): Readable {
  const fd = openSync(path, 'r');
  let start: number;
  try {
    const header = readAt(fd, entry.localOffset, 30);
    if (header.readUInt32LE(0) !== 0x04034b50) throw invalid('bad_local_header', entry.name);
    start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  } finally {
    closeSync(fd);
  }
  if (entry.method !== 0 && entry.method !== 8) throw invalid('unsupported_method', entry.name);
  if (entry.compressedSize === 0) {
    return Readable.from([]);
  }
  const raw = createReadStream(path, { start, end: start + entry.compressedSize - 1 });
  const steps = entry.method === 0 ? [raw] : [raw, createInflateRaw()];
  const bytes = capAt(entry);
  // `pipe` keeps an error to the stream that has it, where nobody listens, and that ends the Core
  // (R5724). Whoever reads gets it, and one that stops early closes the file.
  for (const step of steps)
    step.once('error', () => bytes.destroy(invalid('unreadable', entry.name)));
  pipeline([...steps, bytes], () => undefined);
  return bytes;
}

/** Fails `export.invalid_archive` once more bytes than the entry declares come out (a bomb). */
function capAt(entry: ZipEntry): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.byteLength;
      if (seen > entry.size) done(invalid('size_mismatch', entry.name));
      else done(null, chunk);
    },
  });
}
