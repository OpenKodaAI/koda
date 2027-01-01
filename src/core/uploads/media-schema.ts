import * as z from 'zod';
import { WaveformSchema as Waveform } from '../../contracts/schemas/waveform.ts';

export const MB = 1_000_000;
export const FILE_BYTES = 100 * MB;
export const OFFICE_ARCHIVE_LIMITS = {
  maxFiles: 2000,
  maxFileBytes: FILE_BYTES,
  maxTotalBytes: FILE_BYTES,
} as const;
export const MESSAGE_BYTES = 2 * FILE_BYTES;
export { MAX_AUDIO_BYTES, MAX_AUDIO_MS } from '../../contracts/lib/attachment-input.ts';
export const MODEL_IMAGE_BYTES = 5 * MB;
export const MAX_DOC_CHARS = 8_000_000;
export { Waveform };
const count = z.int().nonnegative();
const flags = z.strictObject({
  executable: z.boolean().optional(),
  extension_mismatch: z.boolean().optional(),
});
export const Inspection = z.strictObject({
  mime: z.string().min(1).max(128),
  flags,
  width: count.optional(),
  height: count.optional(),
  pageCount: count.optional(),
  durationMs: count.optional(),
  waveform: Waveform.optional(),
});
export type Inspection = z.infer<typeof Inspection>;
export const Rendition = z.enum(['model-image', 'display-image', 'thumbnail', 'avatar']);
export type Rendition = z.infer<typeof Rendition>;
const bytes = z.custom<Uint8Array>(
  (data) => data instanceof Uint8Array && data.byteLength <= FILE_BYTES,
);
export const Raster = z.strictObject({
  data: bytes,
  mime: z.enum(['image/jpeg', 'image/png']),
  width: count,
  height: count,
});
export type Raster = z.infer<typeof Raster>;
export const Wave = z.strictObject({ waveform: Waveform, durationMs: count });
export type Wave = z.infer<typeof Wave>;
export const DocumentText = z.string().max(MAX_DOC_CHARS);
const DocumentFormat = z.enum(['office', 'docx', 'html', 'article']);
export type DocumentFormat = z.infer<typeof DocumentFormat>;
export const MediaTask = z.discriminatedUnion('task', [
  z.strictObject({
    task: z.literal('inspect'),
    bytes,
    probe: z.boolean().optional(),
    name: z.string().min(1).max(512),
  }),
  z.strictObject({ task: z.literal('image'), bytes, kind: Rendition }),
  z.strictObject({ task: z.literal('wave'), bytes }),
  z.strictObject({
    task: z.literal('pdf'),
    bytes,
    pages: z.array(z.int().positive()).max(999_999).optional(),
  }),
  z.strictObject({ task: z.literal('markdown'), bytes, format: DocumentFormat }),
]);
export type MediaTask = z.infer<typeof MediaTask>;
export const Result = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: z.unknown() }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'upload.image_too_large',
      'upload.not_found',
      'voice.unavailable',
      'upload.too_large',
    ]),
  }),
]);
