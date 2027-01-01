import type { SkillForm } from '@koda/contracts/entities/skills';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { ArchiveFile } from '../storage';
import { hash, manifest, readVerified, validatePaths, type StoredFile } from './files';
import type { Context, Row } from './records';

function invalid(): never {
  throw new KodaError('skill.invalid');
}

export function sameFiles(files: StoredFile[], next: StoredFile[]) {
  if (files.length !== next.length) return false;
  return files.every((left) =>
    next.some(
      (right) =>
        left.path === right.path &&
        left.blobId === right.blobId &&
        left.executable === right.executable,
    ),
  );
}
function verifyDetails(expected: UploadRef, actual: UploadRef) {
  if (
    expected.name !== actual.name ||
    expected.blobId !== actual.blobId ||
    expected.sizeBytes !== actual.sizeBytes
  )
    throw new KodaError('upload.expired');
}

export async function fromUploads(
  ctx: Context,
  principal: Principal,
  form: SkillForm,
  uploads: UploadRef[],
  current?: Row,
) {
  validatePaths(
    ctx.archives.validateArchiveEntries,
    form.files.map((f) => ({ path: f.name, sizeBytes: f.sizeBytes })),
  );
  if (new Set(uploads.map((u) => u.name)).size !== uploads.length) invalid();
  const staged = new Map(uploads.map((u) => [u.name, u]));
  const files: StoredFile[] = [];
  for (const { name: path, sizeBytes } of form.files) {
    const ref = staged.get(path);
    const old = current?.files.find((f) => f.path === path);
    if (!ref) {
      if (!old || sizeBytes !== old.sizeBytes) invalid();
      files.push(old);
      continue;
    }
    const actual = ctx.claims.inspect(principal, ref.uploadId);
    verifyDetails(ref, actual);
    if (sizeBytes !== ref.sizeBytes) invalid();
    const mode = actual.flags.executable ? 0o755 : 0o644;
    const bytes = await readVerified(ctx.blobs, {
      path,
      sizeBytes,
      script: false,
      executable: false,
      blobId: actual.blobId,
    });
    files.push(manifest({ name: path, bytes, mode }));
    staged.delete(path);
  }
  if (staged.size) invalid();
  return {
    files,
    claim(tx: WriteTx) {
      for (const ref of uploads) {
        const owner = { kind: 'skill_file' as const, id: 'claim:' + ref.uploadId };
        const actual = ctx.claims.claim(tx, principal, ref.uploadId, owner);
        verifyDetails(ref, actual);
        ctx.blobs.removeRef(tx, actual.blobId, owner);
      }
    },
  };
}

/** Temporary references protect the bytes until the owner's synchronous commit. */
export async function stageFiles(ctx: Context, source: readonly ArchiveFile[]) {
  const files = source.map(manifest);
  validatePaths(ctx.archives.validateArchiveEntries, files);
  const prefix = 'stage:' + ctx.ids.ulid() + ':';
  let count = 0;
  function release() {
    if (!count) return;
    ctx.db.write((tx) => {
      for (const [i, file] of files.slice(0, count).entries())
        ctx.blobs.removeRef(tx, file.blobId, { kind: 'skill_file', id: prefix + i });
    });
    count = 0;
  }
  try {
    for (const [i, file] of source.entries()) {
      await ctx.blobs.put(
        file.bytes,
        { kind: 'skill_file', id: prefix + i },
        {
          maxBytes: file.bytes.length,
          expectedId: 'blb_' + hash(file.bytes),
        },
      );
      count++;
    }
    return { files, release };
  } catch (error) {
    release();
    throw error;
  }
}

export function purgeStaging(ctx: Context) {
  const rows = ctx.db.conn
    .prepare(
      "select owner_id id,blob_id blobId from blob_refs where owner_kind='skill_file' and owner_id glob 'stage:*'",
    )
    .all() as { id: string; blobId: string }[];
  if (rows.length)
    ctx.db.write((tx) => {
      for (const row of rows)
        ctx.blobs.removeRef(tx, row.blobId, { kind: 'skill_file', id: row.id });
    });
}
