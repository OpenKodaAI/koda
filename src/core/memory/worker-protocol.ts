import * as z from 'zod';
import { MatchSchema, RankInput } from './ranking';

export const MAX_BATCH = 64;
export const Request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('rank'), input: RankInput }),
  z.strictObject({
    op: z.literal('embed'),
    mode: z.enum(['query', 'passage']),
    texts: z.array(z.string().max(100_000)).min(1).max(MAX_BATCH),
  }),
  z.strictObject({
    op: z.literal('ocr'),
    image: z.instanceof(Uint8Array).refine((a) => a.length > 0 && a.length <= 50_000_000),
  }),
]);
export type Work = z.output<typeof Request>;
export const Results = {
  rank: z.array(MatchSchema).max(100),
  embed: z
    .array(z.instanceof(Float32Array).refine((v) => v.length === 384))
    .min(1)
    .max(MAX_BATCH),
  ocr: z.string().max(4_000_000),
};
