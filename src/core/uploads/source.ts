import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, realpath, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { BlobIdSchema } from '@koda/contracts/entities/storage';
import { KodaError, matchesDrop, sameFileIdentity } from '../kernel';
import type { FileIdentity, UploadFiles, UploadResources } from './resources';
import { FILE_BYTES, OFFICE_ARCHIVE_LIMITS, type Inspection } from './media-schema';
import { mismatch } from './sniff';
import { officeMime } from './office';

export interface Opened {
  path: string;
  stat: Stats;
  fh: FileHandle;
}

function valid(stat: Stats) {
  return stat.isFile() && stat.nlink === 1;
}

export async function checkedFile(
  deps: Pick<UploadFiles, 'openFile'>,
  path: string,
  write = false,
  expected?: FileIdentity,
): Promise<Opened> {
  const { fh, real, stat } = await deps.openFile(path, write).catch(() => {
    throw new KodaError('upload.grant_invalid');
  });
  try {
    if (real !== path || !valid(stat)) throw new KodaError('upload.grant_invalid');
    if (expected) {
      const current = 'mtimeNs' in expected ? await fh.stat({ bigint: true }) : stat;
      if (!matchesDrop(expected, current)) throw new KodaError('upload.grant_invalid');
    }
  } catch {
    await fh.close();
    throw new KodaError('upload.grant_invalid');
  }
  return { fh, stat, path };
}

export async function recheck(file: Opened) {
  const { fh, stat, path } = file;
  const current = await fh.stat();
  const named = await lstat(path);
  if (
    !valid(current) ||
    !valid(named) ||
    !sameFileIdentity(stat, current) ||
    !sameFileIdentity(stat, named) ||
    stat.ctimeMs !== current.ctimeMs ||
    (await realpath(path)) !== path
  )
    throw new KodaError('upload.grant_invalid');
}

export async function readRange(fh: FileHandle, start: number, length: number) {
  const bytes = Buffer.alloc(length);
  let at = 0;
  while (at < length) {
    const { bytesRead } = await fh.read(bytes, at, length - at, start + at);
    if (bytesRead === 0) throw new KodaError('blob.not_found');
    at += bytesRead;
  }
  return bytes;
}

export async function* chunks(file: Opened) {
  for (let at = 0; at < file.stat.size; at += 262144)
    yield await readRange(file.fh, at, Math.min(file.stat.size - at, 262144));
  await recheck(file);
}

export function sourceStream(file: Opened): Readable {
  return Readable.from(chunks(file), { objectMode: false });
}

export async function readBlob(
  deps: UploadResources,
  id: string,
  limit = FILE_BYTES,
  office?: { mime: string; signal?: AbortSignal | undefined },
): Promise<Buffer> {
  const info = deps.blobs.info(id);
  if (
    !BlobIdSchema.safeParse(id).success ||
    info?.status !== 'ok' ||
    !info.refs ||
    info.sizeBytes > limit
  )
    throw new KodaError('blob.not_found');
  const file = await checkedFile(deps, deps.blobs.pathOf(id));
  try {
    if (file.stat.size !== info.sizeBytes) throw new KodaError('blob.not_found');
    if (office && (await inspectOffice(deps, file, office.signal)) !== office.mime)
      throw new KodaError('blob.forbidden');
    const bytes = await readRange(file.fh, 0, file.stat.size);
    await recheck(file);
    if ('blb_' + createHash('sha256').update(bytes).digest('hex') !== id)
      throw new KodaError('blob.not_found');
    return bytes;
  } finally {
    await file.fh.close();
  }
}

async function inspectOffice(deps: UploadResources, file: Opened, signal?: AbortSignal) {
  const files = await deps.readZip(file.path, OFFICE_ARCHIVE_LIMITS, signal).catch(() => {
    if (signal?.aborted) throw new KodaError('rpc.cancelled');
    return [];
  });
  return officeMime(files);
}

export async function inspectFile(
  deps: UploadResources,
  file: Opened,
  name: string,
): Promise<Inspection> {
  const bytes = await readRange(file.fh, 0, Math.min(8193, file.stat.size));
  const probe = await deps.media.probe(bytes, name);
  if (probe.mime === 'application/zip') {
    const mime = await inspectOffice(deps, file);
    if (mime) return { mime, flags: mismatch(name, mime) ? { extension_mismatch: true } : {} };
  }
  if (!/^(?:image\/|audio\/|video\/webm|application\/pdf)/.test(probe.mime)) return probe;
  const full =
    file.stat.size === bytes.length ? bytes : await readRange(file.fh, 0, file.stat.size);
  return deps.media.inspect(full, name);
}
