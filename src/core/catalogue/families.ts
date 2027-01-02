import {
  EFFORT_LEVELS,
  type EffortLevel,
  type ModelRuntime,
  type NativeEffort,
} from '@koda/contracts/entities/model';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import type { ReasoningOption } from './models-dev';

/**
 * The native effort families of L04 §5.6. Each family names the `providerOptions` path of its
 * effort value, the values the AI SDK 7 provider accepts there (read from the installed packages'
 * option schemas, `docs/testing/verify-log.md` item 3), and its toggle and budget parameters.
 * A level a family cannot express is dropped from a model's list, so every listed level has an
 * exact mapping (L04 AC 9).
 */

type EffortMap = Partial<Record<EffortLevel, NativeEffort>>;
type Mode = 'effort' | 'budget' | 'toggle' | 'cli';

interface BudgetTable {
  param: string;
  /** The budget of each level; `none` is the "off" value when the family has no toggle. */
  tokens(level: EffortLevel, maxOutput: number): number | undefined;
  /** Levels a budget-only model lists, `none` excluded (added when it can be turned off). */
  levels: readonly EffortLevel[];
}

export interface Family {
  name: string;
  effort?: { param: string; kind: 'effort' | 'level'; accepts: readonly EffortLevel[] };
  /** On/off parameter: `none` turns it off; a toggle-only model's `high` turns it on. */
  toggle?: string;
  budget?: BudgetTable;
  cli?: boolean;
  /** An on/off list (`none`, `high`) means the toggle, not the effort value (Ollama `think`). */
  preferToggle?: boolean;
}

const ALL = EFFORT_LEVELS;
/** `ultra` is a way of working of Codex, and no vendor API takes it (L04 §5.6, ADR 0210). */
const API = ALL.filter((level) => level !== 'ultra');

/** L04 §5.6 Anthropic budget-only: low 4,096 · medium 10,000 · high 24,000 · max min(64,000, maxOutput − 4,096). */
const ANTHROPIC_BUDGET: BudgetTable = {
  param: 'anthropic.thinking.budgetTokens',
  levels: ['low', 'medium', 'high', 'max'],
  tokens(level, maxOutput) {
    const table: Partial<Record<EffortLevel, number>> = {
      low: 4_096,
      medium: 10_000,
      high: 24_000,
    };
    if (level === 'max') return Math.max(1_024, Math.min(64_000, maxOutput - 4_096));
    return table[level];
  },
};

/** L04 §5.6 Gemini 2.5: `thinkingBudget` 0 · 2,048 · 8,192 · 24,576. */
const GEMINI_BUDGET: BudgetTable = {
  param: 'google.thinkingConfig.thinkingBudget',
  levels: ['low', 'medium', 'high'],
  tokens(level) {
    const table: Partial<Record<EffortLevel, number>> = {
      none: 0,
      low: 2_048,
      medium: 8_192,
      high: 24_576,
    };
    return table[level];
  },
};

const FAMILIES: Record<string, Family> = {
  anthropic: {
    name: 'anthropic',
    effort: {
      param: 'anthropic.effort',
      kind: 'effort',
      accepts: ['low', 'medium', 'high', 'xhigh', 'max'],
    },
    toggle: 'anthropic.thinking',
    budget: ANTHROPIC_BUDGET,
  },
  openai: {
    name: 'openai',
    effort: { param: 'openai.reasoningEffort', kind: 'effort', accepts: API },
  },
  google: {
    name: 'google',
    effort: {
      param: 'google.thinkingConfig.thinkingLevel',
      kind: 'level',
      accepts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    },
    budget: GEMINI_BUDGET,
  },
  xai: {
    name: 'xai',
    effort: {
      param: 'xai.reasoningEffort',
      kind: 'effort',
      accepts: ['none', 'low', 'medium', 'high', 'xhigh'],
    },
  },
  deepseek: {
    name: 'deepseek',
    effort: { param: 'deepseek.reasoningEffort', kind: 'effort', accepts: ['low', 'high', 'max'] },
    toggle: 'deepseek.thinking',
  },
  mistral: {
    name: 'mistral',
    effort: {
      param: 'mistral.reasoningEffort',
      kind: 'effort',
      accepts: ['none', 'low', 'medium', 'high', 'max'],
    },
  },
  openrouter: {
    name: 'openrouter',
    effort: {
      param: 'openrouter.reasoning.effort',
      kind: 'effort',
      accepts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    },
    toggle: 'openrouter.reasoning.enabled',
  },
  /** Ollama `think`: false/true, or a level for gpt-oss (L04 §5.6; adapter `m2-verify` item 7). */
  ollama: {
    name: 'ollama',
    effort: { param: 'ollama.think', kind: 'effort', accepts: ['low', 'medium', 'high'] },
    toggle: 'ollama.think',
    preferToggle: true,
  },
  /** `@ai-sdk/openai-compatible` reads `providerOptions.openaiCompatible.reasoningEffort`. */
  custom: {
    name: 'custom',
    effort: { param: 'openaiCompatible.reasoningEffort', kind: 'effort', accepts: API },
  },
  cli: { name: 'cli', cli: true },
};

/** The family of a connection's brand (L04 §5.6 rows; CLI-only brands pass the level to L05). */
export function familyOf(brand: ProviderBrand | 'fake'): Family {
  switch (brand) {
    case 'copilot':
    case 'qwen':
    case 'opencode':
    case 'acp':
      return FAMILIES['cli'] as Family;
    case 'fake':
      return FAMILIES['custom'] as Family;
    default:
      return FAMILIES[brand] ?? (FAMILIES['custom'] as Family);
  }
}

/** A model that an external program runs gets its level through that program (L05 §5.6). */
export function familyFor(brand: ProviderBrand | 'fake', runtime: ModelRuntime): Family {
  return runtime === 'native' ? familyOf(brand) : (FAMILIES['cli'] as Family);
}

const rank = (level: EffortLevel) => ALL.indexOf(level);
const ascending = (levels: Iterable<EffortLevel>) =>
  [...new Set(levels)].sort((a, b) => rank(a) - rank(b));
const isLevel = (value: string): value is EffortLevel => (ALL as readonly string[]).includes(value);

/** The `NativeEffort` of one level in a mode, or `undefined` when the family cannot express it. */
export function mapLevel(
  family: Family,
  level: EffortLevel,
  mode: Mode,
  maxOutput: number,
): NativeEffort | undefined {
  if (family.cli) return { kind: 'cli', value: level };
  if (mode === 'toggle' && family.toggle) {
    return { kind: 'toggle', param: family.toggle, on: level !== 'none' };
  }
  if (mode === 'budget' && family.budget) {
    if (level === 'none' && family.toggle)
      return { kind: 'toggle', param: family.toggle, on: false };
    const tokens = family.budget.tokens(level, maxOutput);
    return tokens === undefined
      ? undefined
      : { kind: 'budget', param: family.budget.param, tokens };
  }
  const effort = family.effort;
  if (!effort) return undefined;
  if (effort.accepts.includes(level)) {
    return effort.kind === 'level'
      ? { kind: 'level', param: effort.param, value: level }
      : { kind: 'effort', param: effort.param, value: level };
  }
  if (level === 'none' && family.toggle) return { kind: 'toggle', param: family.toggle, on: false };
  return undefined;
}

/** Maps `levels` in `mode`, dropping those the family cannot express. */
function build(family: Family, levels: Iterable<EffortLevel>, mode: Mode, maxOutput: number) {
  const efforts: EffortLevel[] = [];
  const effortMap: EffortMap = {};
  for (const level of ascending(levels)) {
    const native = mapLevel(family, level, mode, maxOutput);
    if (!native) continue;
    efforts.push(level);
    effortMap[level] = native;
  }
  return { efforts, effortMap };
}

/** The levels of a list that states them by name, with the native call of each. */
export function mapLevels(family: Family, levels: Iterable<EffortLevel>, maxOutput: number) {
  return build(family, levels, family.cli ? 'cli' : 'effort', maxOutput);
}

/** L04 §5.6 per-model list from models.dev `reasoning_options`, with its exact mapping. */
export function effortsFromOptions(
  family: Family,
  options: readonly ReasoningOption[] | undefined,
  maxOutput: number,
): { efforts: EffortLevel[]; effortMap: EffortMap } {
  const list = options ?? [];
  const values = list.find((o) => o.type === 'effort')?.values?.filter(isLevel) ?? [];
  const toggle = list.some((o) => o.type === 'toggle');
  const budget = list.find((o) => o.type === 'budget_tokens');
  if (family.cli) return build(family, values, 'cli', maxOutput);
  if (values.length > 0 && family.effort) {
    const withOff = toggle && family.toggle ? [...values, 'none' as const] : values;
    return build(family, withOff, 'effort', maxOutput);
  }
  if (budget && family.budget) {
    const off = toggle || budget.min === 0 ? ['none' as const] : [];
    const result = build(family, [...off, ...family.budget.levels], 'budget', maxOutput);
    // The vendor's range bounds each budget (Gemini 2.5 Pro cannot go below 128).
    for (const level of result.efforts) {
      const native = result.effortMap[level];
      if (native?.kind !== 'budget' || native.tokens === 0) continue;
      const low = budget.min ?? 0;
      const high = budget.max ?? native.tokens;
      native.tokens = Math.min(Math.max(native.tokens, low), high);
    }
    return result;
  }
  if (toggle && family.toggle) return build(family, ['none', 'high'], 'toggle', maxOutput);
  return { efforts: [], effortMap: {} };
}

/** The mode an existing map was built in; a family's default when it is empty. */
function modeOf(family: Family, map: EffortMap, efforts: readonly EffortLevel[]): Mode {
  const kinds = Object.values(map).map((native) => native.kind);
  const onOff = efforts.every((level) => level === 'none' || level === 'high');
  if (kinds.length === 0 && family.preferToggle && family.toggle && onOff) return 'toggle';
  if (family.cli || kinds.includes('cli')) return 'cli';
  if (kinds.includes('budget')) return 'budget';
  if (kinds.includes('effort') || kinds.includes('level')) return 'effort';
  if (kinds.includes('toggle')) return family.effort ? 'effort' : 'toggle';
  if (family.effort) return 'effort';
  if (family.budget) return 'budget';
  return 'toggle';
}

/**
 * Fills the map entries a merged `efforts` list lacks, in the mode of the entries it has (L04
 * §5.3: a later layer may list levels the catalogue did not map). `unmapped` lists the levels the
 * family cannot express.
 */
export function completeEffortMap(
  family: Family,
  efforts: readonly EffortLevel[],
  map: EffortMap,
  maxOutput: number,
): { effortMap: EffortMap; unmapped: EffortLevel[] } {
  const mode = modeOf(family, map, efforts);
  const effortMap: EffortMap = {};
  const unmapped: EffortLevel[] = [];
  for (const level of efforts) {
    // The entries of the catalogue are those of the vendor's API, which a program does not take.
    const known = family.cli ? undefined : map[level];
    const native = known ?? mapLevel(family, level, mode, maxOutput);
    if (native) effortMap[level] = native;
    else unmapped.push(level);
  }
  return { effortMap, unmapped };
}
