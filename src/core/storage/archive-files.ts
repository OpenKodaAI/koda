import { constants, fstatSync, lstatSync, realpathSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { open, opendir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';
import { KodaError } from '../kernel';
import type { ArchiveEntry, ArchiveFile, ArchiveLimits } from './agent-usage-ports';
import { validateArchiveEntries, AGENT_ARCHIVE_LIMITS } from './archive-entries';
import { badName, badType } from './archive-check';
import { readAt, readZipListing, type ListedEntry } from './zip-read';

function cancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new KodaError('rpc.cancelled');
}

function unsafe(): never {
  throw new KodaError('import.unsafe_path');
}
function invalid(): never {
  throw new KodaError('import.invalid');
}

function checkIdentity(before: Stats, after: Stats) {
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.ctimeMs !== after.ctimeMs
  )
    unsafe();
}

/** A checked leaf stays on the same descriptor until its last byte is consumed. */
async function pinned<T>(path: string, stat: Stats, read: (fd: number) => Promise<T>) {
  if (!stat.isFile() || stat.nlink !== 1) unsafe();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    checkIdentity(stat, fstatSync(file.fd));
    const result = await read(file.fd);
    checkIdentity(stat, fstatSync(file.fd));
    checkIdentity(stat, lstatSync(path));
    return result;
  } finally {
    await file.close();
  }
}

function listed(entry: ListedEntry): ArchiveEntry {
  const type = (entry.attributes >>> 16) & 0o170000;
  if (badType(entry) || (type !== 0 && type !== (entry.isDirectory ? 0o040000 : 0o100000)))
    unsafe();
  if (entry.attributes & 0x400) unsafe(); // Windows reparse point
  if (entry.flags & ~0x080e || (entry.method !== 0 && entry.method !== 8)) invalid();
  return {
    name: entry.name,
    type: entry.isDirectory ? 'directory' : 'file',
    size: entry.size,
    compressedSize: entry.compressedSize,
  };
}

function checkLocalSize(header: Buffer, entry: ListedEntry) {
  if (entry.flags & 0x08) return;
  if (
    header.readUInt32LE(14) !== entry.crc ||
    header.readUInt32LE(18) !== entry.compressedSize ||
    header.readUInt32LE(22) !== entry.size
  )
    invalid();
}

function dataOffset(fd: number, entry: ListedEntry) {
  const base = entry.localOffset;
  const header = readAt(fd, base, 30);
  if (
    header.readUInt32LE(0) !== 0x04034b50 ||
    header.readUInt16LE(6) !== entry.flags ||
    header.readUInt16LE(8) !== entry.method
  )
    invalid();
  const name = readAt(fd, base + 30, header.readUInt16LE(26));
  if (!name.equals(Buffer.from(entry.name))) unsafe();
  checkLocalSize(header, entry);
  const start = base + 30 + name.length + header.readUInt16LE(28);
  if (start + entry.compressedSize > entry.directoryAt) invalid();
  return start;
}

async function unpack(data: Buffer, entry: ListedEntry, signal?: AbortSignal) {
  if (entry.method === 0) return data;
  const inflate = createInflateRaw();
  const chunks: Buffer[] = [];
  let count = 0;
  await pipeline(
    Readable.from([data]),
    inflate,
    // Node 22 can mask a throw from a for-await sink with AbortError during iterator cleanup.
    new Writable({
      write(buf: Buffer, _encoding, done) {
        count += buf.length;
        if (count > entry.size) return done(new KodaError('import.too_large'));
        chunks.push(buf);
        done();
      },
    }),
    { signal },
  );
  // A valid stream followed by padding would bypass a ratio check based on the listing.
  if (inflate.bytesWritten !== entry.compressedSize) invalid();
  return Buffer.concat(chunks, count);
}

async function fromZip(
  fd: number,
  limits: ArchiveLimits,
  signal?: AbortSignal,
): Promise<ArchiveFile[]> {
  // Bound compressed I/O even for empty members padded to consume the caller's CPU budget.
  const overheadPerEntry = 65_536;
  const entries = readZipListing(fd, limits.maxFiles);
  let compressedBudget = limits.maxTotalBytes + entries.length * overheadPerEntry;
  validateArchiveEntries(entries.map(listed), limits);
  const files: ArchiveFile[] = [];
  let through = 0;
  for (const entry of entries.sort((a, b) => a.localOffset - b.localOffset)) {
    cancelled(signal);
    if (entry.localOffset < through) invalid();
    const start = dataOffset(fd, entry);
    through = start + entry.compressedSize;
    compressedBudget -= entry.compressedSize;
    if (compressedBudget < 0 || entry.compressedSize > limits.maxFileBytes + overheadPerEntry)
      throw new KodaError('import.too_large');
    const bytes = await unpack(readAt(fd, start, entry.compressedSize), entry, signal);
    if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) invalid();
    if (!entry.isDirectory) files.push({ name: entry.name, bytes, mode: entry.unixMode ?? 0 });
  }
  return files;
}

async function packageFiles(signal: AbortSignal | undefined, read: () => Promise<ArchiveFile[]>) {
  cancelled(signal);
  try {
    const files = await read();
    cancelled(signal);
    return files;
  } catch (error) {
    cancelled(signal);
    if (error instanceof KodaError && error.code.startsWith('import.')) throw error;
    invalid();
  }
}

export function readValidatedZip(
  path: string,
  limits: ArchiveLimits,
  signal?: AbortSignal,
): Promise<ArchiveFile[]> {
  return packageFiles(signal, () =>
    pinned(path, lstatSync(path), (fd) => fromZip(fd, limits, signal)),
  );
}

// Work from the approved bytes so a conversion never resolves the user's path a second time.
export async function readZipBytes(
  bytes: Uint8Array,
  signal: AbortSignal,
  limits: ArchiveLimits = AGENT_ARCHIVE_LIMITS,
) {
  cancelled(signal);
  const dir = await mkdtemp(join(tmpdir(), 'koda-package-'));
  try {
    const file = join(dir, 'archive');
    await writeFile(file, bytes, { mode: 0o600, flag: 'wx', signal });
    return await readValidatedZip(file, limits, signal);
  } catch (error) {
    cancelled(signal);
    throw error;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
interface DiskEntry extends ArchiveEntry {
  path: string;
  stat: Stats;
}

function exact(path: string) {
  if (relative(path, realpathSync.native(path)) !== '') unsafe();
}

async function folderEntries(root: string, limits: ArchiveLimits, signal?: AbortSignal) {
  const entries: DiskEntry[] = [];
  const pending = [{ path: root, prefix: '' }];
  for (let dir = pending.pop(); dir; dir = pending.pop()) {
    exact(dir.path);
    for await (const leaf of await opendir(dir.path)) {
      cancelled(signal);
      if (entries.length >= limits.maxFiles) throw new KodaError('import.too_large');
      const name = dir.prefix + leaf.name;
      if (badName(name)) unsafe();
      const path = join(dir.path, leaf.name);
      const stat = lstatSync(path);
      if (!stat.isFile() && !stat.isDirectory()) unsafe();
      exact(path);
      if (stat.isDirectory()) pending.push({ path, prefix: name + '/' });
      entries.push({
        path,
        stat,
        name,
        type: stat.isFile() ? 'file' : 'directory',
        size: stat.isFile() ? stat.size : 0,
      });
    }
    exact(dir.path);
  }
  validateArchiveEntries(entries, limits);
  return entries;
}

export function readValidatedFolder(
  path: string,
  limits: ArchiveLimits,
  signal?: AbortSignal,
): Promise<ArchiveFile[]> {
  return packageFiles(signal, async () => {
    const root = join(realpathSync.native(dirname(path)), basename(path));
    if (!lstatSync(root).isDirectory()) unsafe();
    const files: ArchiveFile[] = [];
    for (const item of await folderEntries(root, limits, signal)) {
      cancelled(signal);
      if (item.type === 'directory') continue;
      const bytes = await pinned(item.path, item.stat, async (fd) => {
        exact(item.path);
        return readAt(fd, 0, item.size);
      });
      files.push({ name: item.name, bytes, mode: item.stat.mode });
    }
    return files;
  });
}
