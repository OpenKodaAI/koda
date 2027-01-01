import * as z from 'zod';
const bytes = z.custom<Uint8Array>((b) => b instanceof Uint8Array && b.byteLength <= 100_000_000);
export const Request = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('chunk'),
    text: z.string().max(8_000_000),
    title: z.string().max(4096),
    format: z.enum(['markdown', 'csv', 'tsv', 'office', 'code']),
    language: z.string().max(32),
  }),
  z.strictObject({ op: z.literal('render'), bytes, page: z.int().positive() }),
  z.strictObject({ op: z.literal('wav'), bytes }),
  z.strictObject({ op: z.literal('tar'), bytes }),
]);
export type Request = z.output<typeof Request>;
export const Chunks = z
  .array(
    z.strictObject({
      hash: z.string().length(64),
      text: z.string(),
      headingPath: z.string().max(4096),
      tokens: z.int().min(1).max(800),
    }),
  )
  .max(100_000);
export const Clips = z
  .array(
    z.strictObject({
      startMs: z.number().nonnegative(),
      endMs: z.number().positive(),
      audio: bytes,
    }),
  )
  .max(24);
export const Tar = z.array(z.strictObject({ name: z.string(), bytes })).max(500);
export const Rendered = bytes;
