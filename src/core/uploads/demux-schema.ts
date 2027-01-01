import * as z from 'zod';
import { FILE_BYTES, MAX_AUDIO_BYTES, MAX_AUDIO_MS } from './media-schema.ts';

export const MAX_TRACK_MS = 4 * 60 * 60_000;
const bytes = (max: number) =>
  z.custom<Uint8Array>(
    (value) => value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= max,
  );
export const Recording = z.strictObject({ bytes: bytes(FILE_BYTES) });
const timestamp = z.int().nonnegative().max(MAX_TRACK_MS);
export const Clip = z
  .strictObject({
    startMs: timestamp,
    endMs: timestamp,
    audio: bytes(MAX_AUDIO_BYTES),
    mime: z.enum([
      'audio/webm',
      'audio/mp4',
      'audio/mpeg',
      'audio/flac',
      'audio/wav',
      'audio/x-matroska',
    ]),
  })
  .refine(({ startMs, endMs }) => endMs > startMs && endMs - startMs <= MAX_AUDIO_MS);
export type Clip = z.infer<typeof Clip>;
export const Reply = z.union([
  Clip,
  z.strictObject({ done: z.literal(true) }),
  z.strictObject({ error: z.enum(['knowledge.too_large', 'knowledge.unsupported_type']) }),
]);
export type Reply = z.infer<typeof Reply>;
