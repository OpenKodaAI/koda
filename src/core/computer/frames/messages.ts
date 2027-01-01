import * as z from 'zod';

/** Messages between the Core and the worker that encodes pictures (L23 §5.3). */

const Side = z.int().min(1).max(32_768);
/** An 8K screen in BGRA is 133 MB. */
const Bytes = z.custom<Uint8Array>(
  (value) => value instanceof Uint8Array && value.byteLength <= 512 * 1024 * 1024,
);
const Frame = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('bgra'), data: Bytes, widthPx: Side, heightPx: Side }),
  z.strictObject({ format: z.literal('encoded'), data: Bytes }),
]);

export const EncodeTask = z.discriminatedUnion('task', [
  z.strictObject({
    task: z.literal('frame'),
    frame: Frame,
    limits: z.strictObject({
      maxWidth: z.number().positive(),
      maxHeight: z.number().positive(),
      maxPixels: z.number().positive(),
    }),
    modelFormat: z.enum(['png', 'webp', 'jpeg']),
  }),
  z.strictObject({ task: z.literal('preview'), stored: Bytes }),
]);
export type EncodeTask = z.infer<typeof EncodeTask>;

export const EncodedFrame = z.strictObject({
  /** WebP. */
  stored: Bytes,
  forModel: Bytes,
  widthPx: Side,
  heightPx: Side,
  scale: z.number().positive().max(1),
});
export type EncodedFrame = z.infer<typeof EncodedFrame>;

export const EncodedPreview = z.strictObject({ jpeg: Bytes, widthPx: Side, heightPx: Side });
export type EncodedPreview = z.infer<typeof EncodedPreview>;

/** A failure says nothing about the picture. */
export const EncodeReply = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ ok: z.literal(false) }),
]);
