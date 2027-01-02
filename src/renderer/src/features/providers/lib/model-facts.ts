import { EFFORT_LADDER } from '@/design-system/primitives';
import type { ReasoningEffort } from '@/domain';
import type { InputOf, OutputOf } from '@/services';
import { formatAmount, parseAmount } from '@/shared/lib/format';

export type ModelFacts = OutputOf<'providers.profile'>;
export type FactField = Exclude<
  keyof ModelFacts,
  'price' | 'priceSource' | 'sources' | 'catalogueKey' | 'slug'
>;
type Patch = InputOf<'providers.setModelOverride'>['patch'];
type Rule = NonNullable<InputOf<'providers.setPriceOverride'>['rule']>;

export const READS = ['image', 'pdf', 'audio'] as const;
export type Read = (typeof READS)[number];
/** The levels that a person can state for a model. Only a model of Codex has `ultra` (L04 §5.6). */
export const levelsOf = (facts: ModelFacts): ReasoningEffort[] =>
  EFFORT_LADDER.filter((level) => level !== 'ultra' || facts.runtime === 'codex');
export const PRICES = ['input', 'output', 'cacheRead'] as const;
export type PriceField = (typeof PRICES)[number];

const TOKENS_MAX = 100_000_000;
const USD_MAX = 10_000;
const NOT_FACTS = ['price', 'priceSource', 'sources', 'catalogueKey', 'slug'];

/** What the form shows of a profile, numbers as a person types them in their language. */
export interface FactsDraft {
  context: string;
  reply: string;
  reads: Read[];
  tools: boolean;
  structured: boolean;
  efforts: ReasoningEffort[];
  prices: Record<PriceField, string>;
}

const usd = (micro: number | undefined, locale: string) =>
  micro === undefined ? '' : formatAmount(micro / 1_000_000, locale);

export function draftOf(facts: ModelFacts, locale: string): FactsDraft {
  const base = facts.price?.base;
  return {
    context: formatAmount(facts.contextWindow, locale),
    reply: formatAmount(facts.maxOutput, locale),
    reads: READS.filter((kind) => facts.input.includes(kind)),
    tools: facts.tools,
    structured: facts.structuredOutput,
    efforts: [...facts.efforts],
    prices: {
      input: usd(base?.input, locale),
      output: usd(base?.output, locale),
      cacheRead: usd(base?.cacheRead, locale),
    },
  };
}

export type FactsProblem = 'context' | 'reply' | PriceField;

/** The fields whose text is not a number that the Core takes (L04 §7). */
export function problemsOf(
  facts: ModelFacts,
  draft: FactsDraft,
  locale: string,
  priced: boolean,
): FactsProblem[] {
  const tokens = (text: string) => {
    const value = parseAmount(text, locale);
    return Number.isInteger(value) && value >= 1 && value <= TOKENS_MAX;
  };
  const money = (text: string) => {
    const value = parseAmount(text, locale);
    return value >= 0 && value <= USD_MAX;
  };
  const { input, output, cacheRead } = draft.prices;
  // An unknown price may stay unknown. Half a price is not one.
  const any = facts.price !== null || [input, output, cacheRead].some((text) => text.trim() !== '');
  return [
    ...(tokens(draft.context) ? [] : (['context'] as const)),
    ...(tokens(draft.reply) ? [] : (['reply'] as const)),
    ...(priced && any && !money(input) ? (['input'] as const) : []),
    ...(priced && any && !money(output) ? (['output'] as const) : []),
    ...(priced && cacheRead.trim() !== '' && !money(cacheRead) ? (['cacheRead'] as const) : []),
  ];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The whole override to store, or null when the form changes no fact. The Core replaces the stored
 * one, so what the person had changed before goes along.
 */
export function patchOf(facts: ModelFacts, draft: FactsDraft, locale: string): Patch | null {
  const reads = facts.input.filter((kind) => !READS.some((read) => read === kind));
  const wanted: Patch = {
    contextWindow: parseAmount(draft.context, locale),
    maxOutput: parseAmount(draft.reply, locale),
    input: [...reads, ...READS.filter((kind) => draft.reads.includes(kind))],
    tools: draft.tools,
    structuredOutput: draft.structured,
    efforts: EFFORT_LADDER.filter((level) => draft.efforts.includes(level)),
  };
  const sorted = (value: unknown) => (Array.isArray(value) ? [...value].map(String).sort() : value);
  const changed = Object.entries(wanted).filter(
    ([field, value]) => !same(sorted(facts[field as FactField]), sorted(value)),
  );
  if (changed.length === 0) return null;
  const own = Object.entries(facts).filter(
    ([field]) =>
      !NOT_FACTS.includes(field) && facts.sources[field as keyof ModelFacts['sources']] === 'user',
  );
  const patch = Object.fromEntries([...own, ...changed]) as Patch;
  const efforts = patch.efforts ?? facts.efforts;
  if (patch.defaultEffort && !efforts.includes(patch.defaultEffort)) delete patch.defaultEffort;
  return patch;
}

/** The price to store, or null when the form changes none. */
export function ruleOf(facts: ModelFacts, draft: FactsDraft, locale: string): Rule | null {
  const before = draftOf(facts, locale).prices;
  if (same(before, draft.prices)) return null;
  const micro = (text: string) => Math.round(parseAmount(text, locale) * 1_000_000);
  const { input, output, cacheRead } = draft.prices;
  if (input.trim() === '' && output.trim() === '') return null;
  const { cacheRead: _before, ...base } = facts.price?.base ?? { input: 0, output: 0 };
  return {
    ...(facts.price ?? { currency: 'USD' as const }),
    base: {
      ...base,
      input: micro(input),
      output: micro(output),
      ...(cacheRead.trim() === '' ? {} : { cacheRead: micro(cacheRead) }),
    },
  };
}

/** Whether the person changed one of the facts. */
export const isEdited = (facts: ModelFacts) => Object.values(facts.sources).includes('user');
