import * as z from 'zod';
import { BlobIdSchema } from '@koda/contracts/entities/storage';
import { ModelIdSchema } from '@koda/contracts/entities/model';
import {
  UploadFlagsSchema,
  UploadIdSchema,
  UploadRefSchema,
  Sha256Schema,
  type UploadRef,
} from '@koda/contracts/entities/uploads';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { UploadStore } from './resources';
import { FILE_BYTES, Waveform, type Inspection } from './media-schema';
import type { UploadClaims } from './ports';

export const HOUR = 3600_000;
export const DAY = HOUR * 24;
const MAX_PENDING = 20;

// One digest can have many labels and owners. The receipt keeps its own sniffed MIME.
const privateFields = UploadFlagsSchema.extend({
  waveform: Waveform.optional(),
  mime: UploadRefSchema.shape.mime.optional(),
  transcribeWith: ModelIdSchema.optional(),
  bridgeVoice: z.boolean().optional(),
});
export function decodeFlags(raw: string) {
  const parsed = privateFields.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new KodaError('upload.not_found');
  const { waveform, mime, transcribeWith, bridgeVoice, ...flags } = parsed.data;
  return { waveform, mime, transcribeWith, bridgeVoice, flags };
}
const count = z.int().nonnegative();
const pending = z.object({
  id: UploadIdSchema,
  name: UploadRefSchema.shape.name,
  declared_size: count.max(FILE_BYTES),
  declared_hash: Sha256Schema.nullable(),
  received_bytes: count.max(FILE_BYTES),
  expires_at: count,
  blob_id: BlobIdSchema.nullable(),
  flags: z.string().max(8192),
  width: count.nullable(),
  height: count.nullable(),
  page_count: count.nullable(),
  duration_ms: count.nullable(),
});
export type Pending = z.infer<typeof pending>;
export interface Begin {
  name: string;
  size: number;
  sha256?: string | undefined;
  meta?: { waveform: number[] } | undefined;
}
export function receipt(tx: Pick<WriteTx, 'conn'>, principal: Principal, id: string, now: number) {
  const row = pending.safeParse(
    tx.conn.prepare('SELECT * FROM uploads_pending WHERE id=? AND principal=?').get(id, principal),
  );
  if (!row.success) throw new KodaError('upload.not_found');
  if (row.data.expires_at <= now) throw new KodaError('upload.expired');
  return row.data;
}

export function beginReceipt(
  tx: WriteTx,
  principal: Principal,
  id: string,
  input: Begin,
  now: number,
) {
  const { conn } = tx;
  const count = conn
    .prepare('SELECT count(*) FROM uploads_pending WHERE principal=? AND expires_at>?')
    .pluck()
    .get(principal, now);
  if (z.int().parse(count) >= MAX_PENDING) throw new KodaError('upload.quota');
  conn
    .prepare(
      `INSERT INTO uploads_pending(id,principal,name,declared_size,declared_hash,temp_path,flags,expires_at,created_at)
 VALUES(?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      id,
      principal,
      input.name,
      input.size,
      input.sha256 ?? null,
      id,
      JSON.stringify(input.meta ?? {}),
      now + HOUR,
      now,
    );
}

export function bindReceipt(
  tx: WriteTx,
  row: Pending,
  principal: Principal,
  blobId: string,
  size: number,
  inspection: Inspection,
  now: number,
) {
  const current = receipt(tx, principal, row.id, now);
  if (current.blob_id || current.declared_size !== size)
    throw new KodaError('upload.hash_mismatch');
  const waveform = inspection.mime.startsWith('audio/')
    ? (decodeFlags(row.flags).waveform ?? inspection.waveform)
    : undefined;
  const { width, height, pageCount, durationMs, mime, flags } = inspection;
  tx.conn
    .prepare(
      `UPDATE uploads_pending SET blob_id=?,temp_path=NULL,received_bytes=?,width=?,height=?,duration_ms=?,page_count=?,flags=?,expires_at=?
 WHERE id=?`,
    )
    .run(
      blobId,
      size,
      width ?? null,
      height ?? null,
      durationMs ?? null,
      pageCount ?? null,
      JSON.stringify({ ...flags, waveform, mime }),
      now + DAY,
      row.id,
    );
}

export function discardReceipt(deps: UploadStore, tx: WriteTx, id: string) {
  const deleted = tx.conn
    .prepare('DELETE FROM uploads_pending WHERE id=? RETURNING blob_id')
    .pluck()
    .get(id);
  if (typeof deleted === 'string') deps.blobs.removeRef(tx, deleted, { kind: 'upload', id });
}

export function createClaims(deps: UploadStore): UploadClaims {
  const { db, blobs, clock } = deps;
  function inspect(principal: Principal, id: string): UploadRef {
    const row = receipt(db, principal, id, clock.now());
    const blobId = row.blob_id;
    if (!blobId) throw new KodaError('upload.not_found');
    const blob = blobs.info(blobId);
    const ref = db.conn
      .prepare("SELECT 1 FROM blob_refs WHERE blob_id=? AND owner_kind='upload' AND owner_id=?")
      .get(blobId, id);
    if (!ref || blob?.status !== 'ok' || blob.sizeBytes !== row.declared_size)
      throw new KodaError('upload.not_found');
    const { flags, mime } = decodeFlags(row.flags);
    return UploadRefSchema.parse({
      uploadId: id,
      blobId,
      name: row.name,
      mime: mime ?? blob.mime,
      sizeBytes: blob.sizeBytes,
      width: row.width ?? undefined,
      height: row.height ?? undefined,
      pageCount: row.page_count ?? undefined,
      durationMs: row.duration_ms ?? undefined,
      flags,
    });
  }
  return {
    inspect,
    claim(tx, principal, id, owner) {
      const upload = inspect(principal, id);
      if (owner.kind === 'upload') throw new KodaError('rpc.invalid_input');
      blobs.addRef(tx, upload.blobId, owner);
      discardReceipt(deps, tx, id);
      return upload;
    },
  };
}

/** Pending transfers and consent for a particular connection are local to this installation. */
export function sanitizeUploads(conn: WriteTx['conn']) {
  conn.prepare("DELETE FROM blob_refs WHERE owner_kind IN ('upload','artifact_download')").run();
  conn.prepare('DELETE FROM uploads_pending').run();
  conn
    .prepare(
      "UPDATE message_attachments SET flags=json_remove(flags, '$.transcribeWith') WHERE json_type(flags,'$.transcribeWith') IS NOT NULL",
    )
    .run();
}
