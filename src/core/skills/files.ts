import { createHash } from 'node:crypto';
import { constants, fstatSync, lstatSync, readSync, openSync, closeSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import * as z from 'zod';
import { BlobIdSchema } from '@koda/contracts/entities/storage';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { ReviewSkill } from '@koda/contracts/entities/skills';
import type { ArchiveFile, Blobs, validateArchiveEntries } from '../storage';
import { KodaError } from '../kernel';

export const MB = 1024 * 1024;
export const LIMITS = { maxFiles: 50, maxFileBytes: 5 * MB, maxTotalBytes: 20 * MB };
export const fileSchema = z.strictObject({
  path: z.string().min(1).max(512),
  sizeBytes: z.int().nonnegative().max(LIMITS.maxFileBytes),
  executable: z.boolean(),
  script: z.boolean(),
  blobId: BlobIdSchema,
});
export type StoredFile = z.infer<typeof fileSchema>;

export function hash(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex');
}
export function utf8(bytes: Uint8Array) {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function validatePaths(
  check: typeof validateArchiveEntries,
  files: readonly Pick<StoredFile, 'path' | 'sizeBytes'>[],
) {
  const entries = files.map(({ path: name, sizeBytes: size }) => {
    if (name.length > 512 || /^skill\.md($|\/)/i.test(name)) throw new KodaError('import.invalid');
    return { name, type: 'file' as const, size };
  });
  check(entries, LIMITS);
}

const SCRIPTS =
  /^scripts\/|\.(?:sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|js|mjs|cjs|ts|php|exe|dll|so|dylib)$/i;
function isScript(path: string, bytes: Uint8Array, executable: boolean) {
  return executable || SCRIPTS.test(path) || (bytes[0] === 35 && bytes[1] === 33);
}
export function manifest({ name: path, bytes, mode }: ArchiveFile): StoredFile {
  const executable = Boolean(mode & 0o111);
  const script = isScript(path, bytes, executable);
  return { path, sizeBytes: bytes.length, executable, script, blobId: 'blb_' + hash(bytes) };
}

export function reviewFile(file: ArchiveFile): ReviewSkill['files'][number] {
  const { path: name, sizeBytes, executable, script, blobId } = manifest(file);
  const text = utf8(file.bytes);
  return {
    name,
    sizeBytes,
    executable,
    script,
    sha256: blobId.slice(4),
    ...(text === undefined ? {} : { text }),
  };
}

function missing(): never {
  throw new KodaError('skill.file_not_found');
}

async function readBytes(fd: FileHandle, file: StoredFile) {
  const bytes = Buffer.alloc(file.sizeBytes);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
    if (!bytesRead) missing();
    offset += bytesRead;
  }
  if (fstatSync(fd.fd).size !== file.sizeBytes || 'blb_' + hash(bytes) !== file.blobId) missing();
  return bytes;
}

/** Read only the pinned manifest entry. A corrupted blob must never inherit its trusted digest. */
export async function readVerified(blobs: Blobs, file: StoredFile) {
  const entry = blobs.resolve(file.blobId);
  if (!entry || entry.size !== file.sizeBytes) missing();
  try {
    const stat = lstatSync(entry.path);
    if (!stat.isFile() || stat.size !== file.sizeBytes) missing();
    const fd = await open(
      entry.path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const check = fstatSync(fd.fd);
      if (check.dev !== stat.dev || check.ino !== stat.ino || !check.isFile()) missing();
      return await readBytes(fd, file);
    } finally {
      await fd.close();
    }
  } catch {
    missing();
  }
}
/** A form save already holds the write transaction. Read at most the shebang here,
 * then reverify all bytes against the stored digest before any read or materialisation. */
export function claimedFile(blobs: Blobs, upload: UploadRef): StoredFile {
  const { blobId, sizeBytes, name: path } = upload;
  const entry = blobs.resolve(blobId);
  if (!entry || entry.size !== sizeBytes) missing();
  try {
    const fd = openSync(
      entry.path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const check = fstatSync(fd);
      if (!check.isFile() || check.size !== sizeBytes) missing();
      const head = Buffer.alloc(Math.min(2, sizeBytes));
      if (readSync(fd, head) !== head.length) missing();
      const executable = !!upload.flags.executable;
      return { path, sizeBytes, blobId, executable, script: isScript(path, head, executable) };
    } finally {
      closeSync(fd);
    }
  } catch {
    missing();
  }
}
