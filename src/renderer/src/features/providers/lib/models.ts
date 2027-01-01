import type { Model, Provider } from '@/domain';
import { formatTokens } from '@/shared/lib/format';

export type Capability = Model['capabilities'][number];
export type Tier = Model['tier'];

export const capabilities: Capability[] = ['vision', 'tools', 'reasoning', 'audio', 'code', 'fast'];
export const tiers: Tier[] = ['flagship', 'balanced', 'fast', 'local'];

export interface ModelFilter {
  query: string;
  providerId: string | 'all';
  capability: Capability | 'all';
  tier: Tier | 'all';
}

export type ModelSortKey = 'name' | 'input' | 'output' | 'context';
export interface ModelSort {
  key: ModelSortKey;
  direction: 'asc' | 'desc';
}

export const emptyFilter: ModelFilter = {
  query: '',
  providerId: 'all',
  capability: 'all',
  tier: 'all',
};

/** Search (name, slug, provider) and the three dropdown filters, combined. */
export function filterModels(
  models: Model[],
  filter: ModelFilter,
  providerNames: Record<string, string> = {},
): Model[] {
  const q = filter.query.trim().toLowerCase();
  return models.filter(
    (model) =>
      (filter.providerId === 'all' || model.providerId === filter.providerId) &&
      (filter.capability === 'all' || model.capabilities.includes(filter.capability)) &&
      (filter.tier === 'all' || model.tier === filter.tier) &&
      (!q ||
        model.name.toLowerCase().includes(q) ||
        model.slug.toLowerCase().includes(q) ||
        (providerNames[model.providerId] ?? model.providerId).toLowerCase().includes(q)),
  );
}

const sortValue: Record<ModelSortKey, (model: Model) => number | string> = {
  name: (model) => model.name.toLowerCase(),
  input: (model) => model.inputPricePerMTok ?? Number.POSITIVE_INFINITY,
  output: (model) => model.outputPricePerMTok ?? Number.POSITIVE_INFINITY,
  context: (model) => model.contextWindow,
};

/** Stable sort; ties fall back to name. */
export function sortModels(models: Model[], sort: ModelSort): Model[] {
  const get = sortValue[sort.key];
  const factor = sort.direction === 'asc' ? 1 : -1;
  return [...models].sort((a, b) => {
    const left = get(a);
    const right = get(b);
    const order =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right));
    return order * factor || a.name.localeCompare(b.name);
  });
}

/** "$3", "$0.40", "$0.014". `null` for free (local) models so callers can say "Free". */
export function formatPrice(perMTok: number, locale = 'en'): string | null {
  if (perMTok <= 0) return null;
  if (Number.isInteger(perMTok)) {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    }).format(perMTok);
  }
  // Prices keep a third decimal below a dollar ("$0.014"), unlike spend, which rounds to cents.
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: perMTok < 1 ? 3 : 2,
  }).format(perMTok);
}

/** "1M", "200k", "2M". */
export function formatContext(tokens: number, locale = 'en'): string {
  return formatTokens(tokens, locale);
}

/**
 * Rough blended price per 1M tokens for a typical agent workload
 * (3 input tokens for every output token); null when either price is unknown.
 */
export function blendedPrice(
  model: Pick<Model, 'inputPricePerMTok' | 'outputPricePerMTok'>,
): number | null {
  const { inputPricePerMTok: input, outputPricePerMTok: output } = model;
  if (input === null || output === null) return null;
  return (input * 3 + output) / 4;
}

export function enabledCount(provider: Provider): number {
  return provider.models.filter((model) => model.enabled).length;
}

/** Models that can be picked as a default: enabled, on a usable provider. */
export function selectableModels(providers: Provider[]): Model[] {
  return providers
    .filter((provider) => provider.status === 'connected')
    .flatMap((provider) => provider.models.filter((model) => model.enabled));
}
