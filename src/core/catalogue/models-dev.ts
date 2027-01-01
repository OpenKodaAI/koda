import * as z from 'zod';
import { BRANDS, PROVIDER_BRANDS } from '@koda/contracts/providers/brands';

/**
 * The models.dev `api.json` shape (L04 §5.3, `m2-verify` item 1, checked against the live file on
 * 2026-12-11: `docs/testing/verify-log.md`). Only the providers of the brand map are validated;
 * every other provider is ignored unread. Unknown model keys are dropped (the format grows); the
 * fields Koda maps are typed and bounded (L04 §7: prices ≤ $10,000/MTok, context ≤ 100M tokens).
 */

/** L04 §5.3 refresh body cap (decoded). */
export const MAX_CATALOGUE_BYTES = 25 * 1024 * 1024;
/** L04 §5.4: at most 2,000 models per provider. */
export const MAX_PROVIDER_MODELS = 2_000;

/** models.dev provider ids of the brand map, in brand order (`ollama` may be absent). */
export const CATALOGUE_PROVIDERS: readonly string[] = PROVIDER_BRANDS.flatMap((brand) => {
  const id = BRANDS[brand].catalogueProvider;
  return id === null ? [] : [id];
});

/** USD per 1M tokens as models.dev writes it; ≤ $10,000 (L04 §7). */
const Usd = z.number().min(0).max(10_000);
const Tokens = z.number().int().min(0).max(100_000_000);
const ShortText = z.string().max(64);

const CostParts = {
  input: Usd.optional(),
  output: Usd.optional(),
  cache_read: Usd.optional(),
  cache_write: Usd.optional(),
  input_audio: Usd.optional(),
  output_audio: Usd.optional(),
};

const CostSchema = z.object({
  ...CostParts,
  tiers: z
    .array(
      z.object({
        ...CostParts,
        tier: z.object({ type: ShortText, size: Tokens.optional() }),
      }),
    )
    .max(8)
    .optional(),
  context_over_200k: z.object(CostParts).optional(),
});
export type ModelsDevCost = z.infer<typeof CostSchema>;

const ReasoningOptionSchema = z.object({
  type: ShortText,
  values: z.array(ShortText).max(16).optional(),
  min: Tokens.optional(),
  max: Tokens.optional(),
});
export type ReasoningOption = z.infer<typeof ReasoningOptionSchema>;

export const ModelsDevModelSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  /** Plain text; cut to 2,000 characters when mapped (L04 §7). */
  description: z.string().max(20_000).optional(),
  family: z.string().min(1).max(64).optional(),
  /** `chat` when absent; `image`, `video`, `realtime`, `reranking` have no `ModelProfile.kind`. */
  type: ShortText.optional(),
  reasoning: z.boolean().optional(),
  reasoning_options: z.array(ReasoningOptionSchema).max(8).optional(),
  tool_call: z.boolean().optional(),
  structured_output: z.boolean().optional(),
  knowledge: z.string().max(32).optional(),
  release_date: z.string().max(32).optional(),
  modalities: z.object({
    input: z.array(ShortText).max(16),
    output: z.array(ShortText).max(16),
  }),
  open_weights: z.boolean().optional(),
  limit: z.object({ context: Tokens, output: Tokens, input: Tokens.optional() }),
  status: ShortText.optional(),
  cost: CostSchema.optional(),
});
export type ModelsDevModel = z.infer<typeof ModelsDevModelSchema>;

export const ModelsDevProviderSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(200).optional(),
  models: z
    .record(z.string().min(1).max(200), z.unknown())
    .refine((models) => Object.keys(models).length <= MAX_PROVIDER_MODELS, 'too many models'),
});

/** The top level: a map of providers; only `CATALOGUE_PROVIDERS` are read. */
const TopLevelSchema = z.record(z.string(), z.unknown());

/** Kinds a profile can hold (L04 §2.6). */
const KINDS = new Set(['chat', 'embedding', 'transcription', 'speech']);

/** Reads only `type`, leniently, to skip unmapped kinds before the full schema. */
const KindProbe = z.object({ type: z.string().optional() });

export interface ParsedProvider {
  id: string;
  models: readonly ModelsDevModel[];
}

export type ParseOutcome =
  { ok: true; providers: readonly ParsedProvider[] } | { ok: false; detail: string };

function issuePaths(error: z.ZodError, prefix: string): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => [prefix, ...issue.path.map(String)].join('.'))
    .join(', ');
}

/**
 * Validates a decoded `api.json` (or the bundled subset of it). Any failure of a mapped provider
 * fails the whole body, so the previous snapshot stays active (L04 §5.3). The `detail` names
 * paths only, never values.
 */
export function parseModelsDev(json: unknown): ParseOutcome {
  const top = TopLevelSchema.safeParse(json);
  if (!top.success) return { ok: false, detail: 'not an object of providers' };
  const providers: ParsedProvider[] = [];
  for (const id of CATALOGUE_PROVIDERS) {
    const raw = top.data[id];
    if (raw === undefined) continue;
    const provider = ModelsDevProviderSchema.safeParse(raw);
    if (!provider.success) return { ok: false, detail: issuePaths(provider.error, id) };
    const models: ModelsDevModel[] = [];
    for (const [key, value] of Object.entries(provider.data.models)) {
      // A kind Koda does not map (image, video, reranking…) is skipped before validation, so its
      // shape cannot reject the body; an entry whose `type` is not a string is validated as usual.
      const kind = KindProbe.safeParse(value);
      if (kind.success && kind.data.type !== undefined && !KINDS.has(kind.data.type)) continue;
      const model = ModelsDevModelSchema.safeParse(value);
      if (!model.success) return { ok: false, detail: issuePaths(model.error, `${id}.${key}`) };
      if (KINDS.has(model.data.type ?? 'chat')) models.push(model.data);
    }
    providers.push({ id, models });
  }
  if (providers.length === 0) return { ok: false, detail: 'no provider of the brand map' };
  return { ok: true, providers };
}
