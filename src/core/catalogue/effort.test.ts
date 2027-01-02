import { describe, expect, it } from 'vitest';
import type { EffortLevel, ModelProfile } from '@koda/contracts/entities/model';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import { nativeEffort, providerOptionsOf, resolveEffort } from './effort';
import { brandOfProvider, entriesOf } from './map-entry';
import { mergeProfile } from './merge';
import type { ModelsDevModel, ReasoningOption } from './models-dev';
import type { ReportedProfile } from './ports';

/** A models.dev entry with the given reasoning options (L04 §5.6 family rows). */
function model(
  id: string,
  options: ReasoningOption[] | undefined,
  maxOutput = 64_000,
): ModelsDevModel {
  return {
    id,
    name: id,
    reasoning: options !== undefined,
    ...(options ? { reasoning_options: options } : {}),
    tool_call: true,
    modalities: { input: ['text'], output: ['text'] },
    limit: { context: 200_000, output: maxOutput },
    cost: { input: 1, output: 5 },
  };
}

function profile(provider: string, m: ModelsDevModel): ModelProfile {
  const entry = entriesOf([{ id: provider, models: [m] }]).get(`${provider}/${m.id}`);
  const outcome = mergeProfile({
    brand: brandOfProvider(provider),
    slug: m.id,
    local: false,
    bundled: entry,
    outputPriceMicro: 5_000_000,
  });
  if (!outcome.ok) throw new Error(outcome.detail);
  return outcome.profile;
}

function reportedProfile(brand: ProviderBrand, efforts: EffortLevel[]): ModelProfile {
  const reported: ReportedProfile = { source: 'local-server', fields: { efforts } };
  const outcome = mergeProfile({
    brand,
    slug: 'm',
    local: brand === 'ollama',
    reported,
    outputPriceMicro: null,
  });
  if (!outcome.ok) throw new Error(outcome.detail);
  return outcome.profile;
}

/** Every listed level's exact `providerOptions` (L04 AC 9, the unit half; D sends them). */
function payloads(p: ModelProfile) {
  return Object.fromEntries(
    p.efforts.map((level) => [level, nativeEffort(p, level).providerOptions]),
  );
}

const toggle: ReasoningOption = { type: 'toggle' };
const effort = (...values: string[]): ReasoningOption => ({ type: 'effort', values });

describe('resolveEffort (L04 §5.6)', () => {
  it('L04 AC 6: rounds to the nearest listed level, ties lower, never down to none', () => {
    expect(resolveEffort('max', ['low', 'medium', 'high'])).toEqual({
      effective: 'high',
      adjusted: true,
    });
    expect(resolveEffort('minimal', ['none', 'low'])).toEqual({ effective: 'low', adjusted: true });
    expect(resolveEffort('medium', [])).toEqual({ effective: null, adjusted: false });
    expect(resolveEffort('xhigh', ['high', 'max'])).toEqual({ effective: 'high', adjusted: true });
  });

  it('never turns another level into ultra, and ultra becomes the top of any other model', () => {
    expect(resolveEffort('max', ['low', 'ultra'])).toEqual({ effective: 'low', adjusted: true });
    expect(resolveEffort('ultra', ['low', 'max'])).toEqual({ effective: 'max', adjusted: true });
    expect(resolveEffort('ultra', ['max', 'ultra'])).toEqual({
      effective: 'ultra',
      adjusted: false,
    });
  });

  it('keeps a listed level, and rounds none only among levels when none is absent', () => {
    expect(resolveEffort('high', ['low', 'high'])).toEqual({ effective: 'high', adjusted: false });
    expect(resolveEffort('none', ['low', 'high'])).toEqual({ effective: 'low', adjusted: true });
    expect(resolveEffort('max', ['none'])).toEqual({ effective: 'none', adjusted: true });
  });
});

describe('native effort mapping (L04 §5.6, AC 9 unit half)', () => {
  it('L04 AC 9: Anthropic effort-capable models send effort with adaptive thinking, none disables', () => {
    const p = profile(
      'anthropic',
      model('claude-x', [toggle, effort('low', 'medium', 'high', 'xhigh', 'max')]),
    );
    expect(p.efforts).toEqual(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
    const adaptive = (level: string) => ({
      anthropic: { effort: level, thinking: { type: 'adaptive' } },
    });
    expect(payloads(p)).toEqual({
      none: { anthropic: { thinking: { type: 'disabled' } } },
      low: adaptive('low'),
      medium: adaptive('medium'),
      high: adaptive('high'),
      xhigh: adaptive('xhigh'),
      max: adaptive('max'),
    });
  });

  it('L04 AC 9: Anthropic budget-only models send budget_tokens by the §5.6 table', () => {
    const p = profile(
      'anthropic',
      model('claude-b', [toggle, { type: 'budget_tokens', min: 1_024 }], 32_000),
    );
    expect(p.efforts).toEqual(['none', 'low', 'medium', 'high', 'max']);
    const budget = (tokens: number) => ({
      anthropic: { thinking: { type: 'enabled', budgetTokens: tokens } },
    });
    expect(payloads(p)).toEqual({
      none: { anthropic: { thinking: { type: 'disabled' } } },
      low: budget(4_096),
      medium: budget(10_000),
      high: budget(24_000),
      max: budget(32_000 - 4_096),
    });
  });

  it('L04 AC 9: OpenAI reasoning models send reasoningEffort for each listed level', () => {
    const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
    const p = profile('openai', model('gpt-r', [effort(...levels)]));
    expect(p.efforts).toEqual(levels);
    expect(payloads(p)).toEqual(
      Object.fromEntries(levels.map((l) => [l, { openai: { reasoningEffort: l } }])),
    );
  });

  it('L04 AC 9: Gemini 3 sends thinkingLevel; Gemini 2.5 sends thinkingBudget 0 · 2,048 · 8,192 · 24,576', () => {
    const g3 = profile('google', model('gemini-3', [effort('low', 'high')]));
    expect(payloads(g3)).toEqual({
      low: { google: { thinkingConfig: { thinkingLevel: 'low' } } },
      high: { google: { thinkingConfig: { thinkingLevel: 'high' } } },
    });
    const g25 = profile(
      'google',
      model('gemini-2.5', [toggle, { type: 'budget_tokens', min: 0, max: 24_576 }]),
    );
    const budget = (n: number) => ({ google: { thinkingConfig: { thinkingBudget: n } } });
    expect(payloads(g25)).toEqual({
      none: budget(0),
      low: budget(2_048),
      medium: budget(8_192),
      high: budget(24_576),
    });
  });

  it('L04 AC 9: xAI sends reasoningEffort; DeepSeek toggles thinking and sends its effort', () => {
    const x = profile('xai', model('grok', [effort('low', 'high')]));
    expect(payloads(x)).toEqual({
      low: { xai: { reasoningEffort: 'low' } },
      high: { xai: { reasoningEffort: 'high' } },
    });
    const ds = profile('deepseek', model('ds-toggle', [toggle]));
    expect(payloads(ds)).toEqual({
      none: { deepseek: { thinking: { type: 'disabled' } } },
      high: { deepseek: { thinking: { type: 'enabled' } } },
    });
    const ds4 = profile('deepseek', model('ds-v4', [toggle, effort('low', 'high', 'max')]));
    expect(payloads(ds4)).toEqual({
      none: { deepseek: { thinking: { type: 'disabled' } } },
      low: { deepseek: { reasoningEffort: 'low' } },
      high: { deepseek: { reasoningEffort: 'high' } },
      max: { deepseek: { reasoningEffort: 'max' } },
    });
  });

  it('L04 AC 9: Mistral sends reasoningEffort', () => {
    const m = profile('mistral', model('magistral', [effort('none', 'low', 'high')]));
    expect(payloads(m)).toEqual({
      none: { mistral: { reasoningEffort: 'none' } },
      low: { mistral: { reasoningEffort: 'low' } },
      high: { mistral: { reasoningEffort: 'high' } },
    });
  });

  it('L04 AC 9: OpenRouter sends reasoning.effort, or reasoning.enabled for on/off models', () => {
    const r = profile('openrouter', model('vendor/model', [effort('none', 'low', 'high')]));
    expect(payloads(r)).toEqual({
      none: { openrouter: { reasoning: { effort: 'none' } } },
      low: { openrouter: { reasoning: { effort: 'low' } } },
      high: { openrouter: { reasoning: { effort: 'high' } } },
    });
    const t = profile('openrouter', model('vendor/onoff', [toggle]));
    expect(payloads(t)).toEqual({
      none: { openrouter: { reasoning: { enabled: false } } },
      high: { openrouter: { reasoning: { enabled: true } } },
    });
  });

  it('L04 AC 9: Ollama sends think false/true, or the level for gpt-oss', () => {
    expect(payloads(reportedProfile('ollama', ['none', 'high']))).toEqual({
      none: { ollama: { think: false } },
      high: { ollama: { think: true } },
    });
    expect(payloads(reportedProfile('ollama', ['low', 'medium', 'high']))).toEqual({
      low: { ollama: { think: 'low' } },
      medium: { ollama: { think: 'medium' } },
      high: { ollama: { think: 'high' } },
    });
  });

  it('L04 AC 9: a custom endpoint sends reasoning_effort only for the levels set in overrides', () => {
    expect(reportedProfile('custom', []).efforts).toEqual([]);
    expect(payloads(reportedProfile('custom', ['low', 'high']))).toEqual({
      low: { openaiCompatible: { reasoningEffort: 'low' } },
      high: { openaiCompatible: { reasoningEffort: 'high' } },
    });
  });

  it('drops levels a family cannot express, so every listed level has a mapping', () => {
    // No vendor API takes `ultra`, also when a list says so.
    for (const provider of ['openai', 'anthropic', 'openrouter'])
      expect(profile(provider, model('u', [effort('high', 'ultra')])).efforts).toEqual(['high']);
    // Anthropic's effort parameter has no `minimal`; xAI's has no `max`.
    expect(profile('anthropic', model('c', [effort('minimal', 'low', 'high')])).efforts).toEqual([
      'low',
      'high',
    ]);
    expect(profile('xai', model('g', [effort('high', 'max')])).efforts).toEqual(['high']);
  });

  it('passes CLI runtimes the level, and sends nothing for a model without control', () => {
    const copilot = profile('github-copilot', model('gpt-c', [effort('low', 'high')]));
    expect(nativeEffort(copilot, 'high')).toEqual({
      effective: 'high',
      adjusted: false,
      providerOptions: {},
      cli: 'high',
    });
    const plain = profile('openai', model('gpt-4o', undefined));
    expect(plain.efforts).toEqual([]);
    expect(nativeEffort(plain, 'max')).toEqual({
      effective: null,
      adjusted: false,
      providerOptions: {},
    });
  });

  it('rounds before mapping (a saved max on a model topping out at high sends high)', () => {
    const p = profile('openai', model('gpt-r', [effort('low', 'medium', 'high')]));
    expect(nativeEffort(p, 'max')).toEqual({
      effective: 'high',
      adjusted: true,
      providerOptions: { openai: { reasoningEffort: 'high' } },
    });
  });

  it('builds nested paths without sharing objects between calls', () => {
    const a = providerOptionsOf({
      kind: 'level',
      param: 'google.thinkingConfig.thinkingLevel',
      value: 'low',
    });
    const b = providerOptionsOf({
      kind: 'level',
      param: 'google.thinkingConfig.thinkingLevel',
      value: 'high',
    });
    expect(a).not.toBe(b);
    expect(a).toEqual({ google: { thinkingConfig: { thinkingLevel: 'low' } } });
  });
});

describe('providerOptionsOf never writes through the prototype (L04 §7)', () => {
  it('drops a param with a __proto__, constructor or prototype segment', () => {
    for (const param of ['__proto__.polluted', 'openai.constructor.prototype.x', 'prototype']) {
      const native = { kind: 'effort', param, value: 'yes' } as const;
      expect(providerOptionsOf(native), param).toEqual({});
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
  });
});
