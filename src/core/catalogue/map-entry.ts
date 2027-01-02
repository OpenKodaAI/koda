import type { ModelProfile } from '@koda/contracts/entities/model';
import {
  PRICE_MAX_MICRO_PER_MTOK,
  type PriceComponents,
  type PriceRule,
} from '@koda/contracts/entities/price';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import { BRANDS, PROVIDER_BRANDS } from '@koda/contracts/providers/brands';
import { effortsFromOptions, familyOf } from './families';
import type { ModelsDevCost, ModelsDevModel, ParsedProvider } from './models-dev';

/**
 * models.dev entry → the catalogue layer of a `ModelProfile` (L04 §2.6, §5.3) and its price rule
 * (§2.5). Only what the entry states is set; capability fields it does not state stay with the
 * "absent" defaults (§2.6), and tier is decided after the merge (§5.4 tier rule).
 */

export interface CatalogueEntry {
  key: string;
  provider: string;
  slug: string;
  fields: Partial<ModelProfile>;
  price: PriceRule | null;
}

/** models.dev provider id → the brand whose effort family and runtime it uses (§5.3 brand map). */
export function brandOfProvider(provider: string): ProviderBrand {
  return PROVIDER_BRANDS.find((brand) => BRANDS[brand].catalogueProvider === provider) ?? 'custom';
}

const INPUTS = ['text', 'image', 'audio', 'video', 'pdf'] as const;
const OUTPUTS = ['text', 'image', 'audio'] as const;
const DESCRIPTION_MAX = 2_000;

const micro = (usd: number | undefined) =>
  usd === undefined ? undefined : Math.min(Math.round(usd * 1_000_000), PRICE_MAX_MICRO_PER_MTOK);

function components(cost: ModelsDevCost | Partial<ModelsDevCost>): Partial<PriceComponents> {
  const out: Partial<PriceComponents> = {};
  const set = <K extends keyof PriceComponents>(key: K, value: PriceComponents[K] | undefined) => {
    if (value !== undefined) out[key] = value;
  };
  set('input', micro(cost.input));
  set('output', micro(cost.output));
  set('cacheRead', micro(cost.cache_read));
  // models.dev's `cache_write` is the 5-minute write price (Anthropic 1.25× input).
  set('cacheWrite5m', micro(cost.cache_write));
  set('audioIn', micro(cost.input_audio));
  set('audioOut', micro(cost.output_audio));
  return out;
}

/** L04 §2.5 rule from models.dev `cost` (USD/MTok → integer micro-USD/MTok); `null` = unknown. */
export function priceOf(cost: ModelsDevCost | undefined): PriceRule | null {
  if (!cost || cost.input === undefined || cost.output === undefined) return null;
  const base = components(cost) as PriceComponents;
  const tiers: NonNullable<PriceRule['tiers']> = [];
  for (const tier of cost.tiers ?? []) {
    if (tier.tier.type !== 'context' || tier.tier.size === undefined || tier.tier.size < 1)
      continue;
    tiers.push({ aboveTokens: tier.tier.size, price: components(tier) });
  }
  if (tiers.length === 0 && cost.context_over_200k) {
    tiers.push({ aboveTokens: 200_000, price: components(cost.context_over_200k) });
  }
  tiers.sort((a, b) => a.aboveTokens - b.aboveTokens);
  const unique = tiers.filter((tier, i) => tiers[i - 1]?.aboveTokens !== tier.aboveTokens);
  return { base, ...(unique.length > 0 ? { tiers: unique.slice(0, 8) } : {}), currency: 'USD' };
}

function kindOf(type: string | undefined): ModelProfile['kind'] {
  switch (type) {
    case 'embedding':
    case 'transcription':
    case 'speech':
      return type;
    default:
      return 'chat';
  }
}

/** The fields an entry states (L04 §5.3 catalogue layer). */
export function fieldsOf(provider: string, model: ModelsDevModel): Partial<ModelProfile> {
  const brand = brandOfProvider(provider);
  const fields: Partial<ModelProfile> = {
    slug: model.id,
    name: model.name,
    kind: kindOf(model.type),
    input: INPUTS.filter((m) => model.modalities.input.includes(m)),
    output: OUTPUTS.filter((m) => model.modalities.output.includes(m)),
    contextWindow: model.limit.context,
    maxOutput: model.limit.output,
    deprecated: model.status === 'deprecated',
  };
  if (model.family) fields.family = model.family;
  if (model.description) fields.description = model.description.slice(0, DESCRIPTION_MAX);
  if (model.limit.input !== undefined) fields.maxInput = model.limit.input;
  if (model.tool_call !== undefined) fields.tools = model.tool_call;
  if (model.structured_output !== undefined) fields.structuredOutput = model.structured_output;
  if (model.open_weights !== undefined) fields.openWeights = model.open_weights;
  if (model.knowledge) fields.knowledgeCutoff = model.knowledge;
  if (model.release_date) fields.releasedAt = model.release_date;
  if (model.cost?.cache_read !== undefined) {
    // A read price says the model caches; it does not say who marks the cache. OpenAI also lists
    // a write price and caches by itself, so breakpoint (explicit) caching and its TTLs come only
    // from the overrides file, per provider or family (L04 §5.3).
    fields.promptCaching = 'automatic';
    fields.cacheTtls = [];
  }
  if (model.reasoning !== undefined || model.reasoning_options !== undefined) {
    const options = model.reasoning === false ? [] : model.reasoning_options;
    const { efforts, effortMap } = effortsFromOptions(familyOf(brand), options, model.limit.output);
    fields.efforts = efforts;
    fields.effortMap = effortMap;
  }
  return fields;
}

// The direct API charges USD 10 per 1,000 server searches, separately from token rates (L21 §5.3).
const SEARCH_MICRO = 10_000;
/** Addresses of a paid plan. The catalogue lists 0 there, which is no price: the plan costs money. */
const PLAN_PROVIDERS = new Set(
  (['kimi', 'minimax'] as const).map((brand) => BRANDS[brand].catalogueProvider),
);
function cataloguePrice(provider: string, model: ModelsDevModel) {
  if (PLAN_PROVIDERS.has(provider)) return null;
  const rule = priceOf(model.cost);
  if (!rule || provider !== 'anthropic' || !model.tool_call) return rule;
  return { ...rule, toolFees: { web_search: { perCallMicro: SEARCH_MICRO } } };
}

/** Every entry of a parsed body, keyed `<provider>/<model id>` (L04 §2.3 `catalogue_key`). */
export function entriesOf(providers: readonly ParsedProvider[]): Map<string, CatalogueEntry> {
  const entries = new Map<string, CatalogueEntry>();
  for (const provider of providers) {
    for (const model of provider.models) {
      const key = `${provider.id}/${model.id}`;
      entries.set(key, {
        key,
        provider: provider.id,
        slug: model.id,
        fields: fieldsOf(provider.id, model),
        price: cataloguePrice(provider.id, model),
      });
    }
  }
  return entries;
}
