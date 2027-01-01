import * as z from 'zod';

/** The one JSON object that `--smoke` prints (L29 §5.7). Plain Node loads this file
 * for `scripts/package/smoke.ts`, so it imports no contract. */
export const SmokeStepSchema = z.strictObject({
  /** The module, the helper or the part that was checked. */
  name: z.string().min(1).max(100),
  ok: z.boolean(),
  /** This system has no build of it, which L29 §8 lists. */
  skipped: z.literal(true).optional(),
  ms: z.int().min(0),
  saw: z.string().max(1_000).optional(),
  error: z.string().max(1_000).optional(),
});
export type SmokeStep = z.infer<typeof SmokeStepSchema>;

export const SmokeReportSchema = z.strictObject({
  koda: z.literal('smoke'),
  ok: z.boolean(),
  version: z.string().max(100),
  commit: z.string().max(64).nullable(),
  platform: z.string().max(20),
  arch: z.string().max(20),
  electron: z.string().max(40),
  packaged: z.boolean(),
  track: z.string().max(20).nullable(),
  /** The gaps that the build was allowed to have, with the reason of each. */
  missingParts: z
    .array(z.strictObject({ part: z.string().max(200), reason: z.string().max(100) }))
    .max(64),
  ms: z.int().min(0),
  steps: z.array(SmokeStepSchema).max(100),
});
export type SmokeReport = z.infer<typeof SmokeReportSchema>;
