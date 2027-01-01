import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { BlobIdSchema } from './storage';

export const CHUNK_BYTES = 1_048_576;
export const READ_BYTES = 262_144;
export const UploadIdSchema = idSchema('upl');
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const BlobUrlSchema = z
  .string()
  .regex(/^koda-blob:\/\/blb_[a-f0-9]{64}\/?(?:\?(?:d|derivative)=(?:display-image|thumbnail))?$/);
export const UploadFlagsSchema = z.strictObject({
  extension_mismatch: z.boolean().optional(),
  executable: z.boolean().optional(),
});
const Count = z.int().nonnegative();
export const UploadRefSchema = z.strictObject({
  uploadId: UploadIdSchema,
  blobId: BlobIdSchema,
  name: z.string().min(1).max(512),
  mime: z.string().min(1).max(128),
  sizeBytes: Count,
  width: Count.optional(),
  height: Count.optional(),
  durationMs: Count.optional(),
  pageCount: Count.optional(),
  flags: UploadFlagsSchema,
});
export type UploadRef = z.infer<typeof UploadRefSchema>;
export type UploadFlags = z.infer<typeof UploadFlagsSchema>;
