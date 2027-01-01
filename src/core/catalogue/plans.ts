import * as z from 'zod';
import { ProviderBrandSchema } from '@koda/contracts/entities/provider';

/**
 * `resources/plans.json` (L04 §2.8): the bundled subscription plans, used **only to pre-fill** the
 * credential dialog. A list price is never stored as the plan price until the user confirms it
 * (§5.11), because region, tax, annual and team pricing differ. List prices are `m2-verify`.
 */

export const BundledPlanSchema = z.strictObject({
  key: z.string().min(1).max(64),
  brand: ProviderBrandSchema,
  name: z.string().min(1).max(80),
  /** $0–$10,000 a month (§5.12), micro-USD. */
  listMonthlyMicro: z.number().int().min(0).max(10_000_000_000),
  /** The day the list price was read, `YYYY-MM-DD`. */
  effectiveFrom: z.iso.date(),
});
export type BundledPlan = z.infer<typeof BundledPlanSchema>;

const PlansFileSchema = z
  .array(BundledPlanSchema)
  .max(64)
  .refine((plans) => new Set(plans.map((p) => p.key)).size === plans.length, 'duplicate key');

/** The bundled plans; an absent or invalid file yields `[]` (the dialog then pre-fills nothing). */
export function parsePlans(bytes: Uint8Array | undefined): readonly BundledPlan[] {
  if (bytes === undefined) return [];
  try {
    const parsed = PlansFileSchema.safeParse(JSON.parse(Buffer.from(bytes).toString('utf8')));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}
