import type { ModelProfile } from '@koda/contracts/entities/model';
import type { PromptMessage, ProviderOptions } from './prompt';

/**
 * Prompt-cache placement (L07 §5.9) per provider family (X2). `explicit`: breakpoints BP1–BP4 as
 * message-level cache markers in the namespace the brand's SDK adapter reads (the adapter applies
 * a message-level marker to the message's last part), BP1 with TTL `1h` when the profile lists it,
 * at most 4 in all (the provider's maximum). `automatic` (OpenAI, DeepSeek, Google implicit):
 * stable order only; OpenAI gets `promptCacheKey = {agentId}:{sha256(sections 1–9)[0..16]}`.
 * `none`, or a brand whose adapter has no marker: nothing (an honest 0 breakpoints).
 *
 * m3-verify (settled, docs/testing/verify-log.md): `@ai-sdk/anthropic` 4.0.119 reads
 * `cacheControl: { type: 'ephemeral', ttl?: '5m' | '1h' }` from system messages and from the
 * message-level options of a message's last part, and drops breakpoints past 4
 * (`MAX_CACHE_BREAKPOINTS`); `@openrouter/ai-sdk-provider` 3.1.0 reads
 * `providerOptions.openrouter.cacheControl` the same way (system, user, assistant and tool
 * messages) and passes it on as `cache_control`; `@ai-sdk/openai` 4.0.133 takes `promptCacheKey`
 * in its provider options.
 */

/** How a brand's adapter is told about the cache (L07 §5.9 by provider family). */
export type CacheFamily =
  | { kind: 'markers'; namespace: 'anthropic' | 'openrouter' }
  | { kind: 'cache-key'; namespace: 'openai' }
  | { kind: 'none' };

/**
 * The cache family of a brand for a profile's `promptCaching`. Markers only where the adapter
 * reads them: Anthropic (and the test brand `fake`, which stands in for it, L28 §5.2) and
 * OpenRouter (whose Anthropic and Gemini routes honour them). Any other brand with an `explicit`
 * profile gets none: its SDK would ignore the options and the breakpoint count would lie.
 */
export function cacheFamilyOf(
  brand: string,
  promptCaching: ModelProfile['promptCaching'],
): CacheFamily {
  if (promptCaching === 'explicit') {
    if (brand === 'anthropic' || brand === 'fake')
      return { kind: 'markers', namespace: 'anthropic' };
    if (brand === 'openrouter') return { kind: 'markers', namespace: 'openrouter' };
    return { kind: 'none' };
  }
  if (promptCaching === 'automatic' && brand === 'openai') {
    return { kind: 'cache-key', namespace: 'openai' };
  }
  return { kind: 'none' };
}

export const MAX_BREAKPOINTS = 4;

export interface Placement {
  /** Index of the last message of sections 3–9 (BP1), -1 when there is none. */
  bp1: number;
  /** Index of the section 11 message (BP2), -1 when the session has no preamble. */
  bp2: number;
  /** Index of the last message before the current turn's message (BP3), -1 when none. */
  bp3: number;
}

export interface CacheResult {
  messages: PromptMessage[];
  providerOptions: ProviderOptions;
  breakpoints: number;
}

export function placeCache(input: {
  messages: readonly PromptMessage[];
  placement: Placement;
  profile: Pick<ModelProfile, 'promptCaching' | 'cacheTtls'>;
  providerBrand: string;
  agentId: string;
  prefixHash: string;
}): CacheResult {
  const messages = input.messages.map((m) => ({ ...m }) as PromptMessage);
  const family = cacheFamilyOf(input.providerBrand, input.profile.promptCaching);
  if (family.kind === 'cache-key') {
    const providerOptions: ProviderOptions = {
      [family.namespace]: { promptCacheKey: `${input.agentId}:${input.prefixHash.slice(0, 16)}` },
    };
    return { messages, providerOptions, breakpoints: 0 };
  }
  if (family.kind === 'none') return { messages, providerOptions: {}, breakpoints: 0 };

  const long = input.profile.cacheTtls.includes('1h');
  const marks: { index: number; ttl: '5m' | '1h' }[] = [];
  const { bp1, bp2, bp3 } = input.placement;
  if (bp1 >= 0) marks.push({ index: bp1, ttl: long ? '1h' : '5m' });
  if (bp2 >= 0) marks.push({ index: bp2, ttl: '5m' });
  if (bp3 >= 0) marks.push({ index: bp3, ttl: '5m' });
  marks.push({ index: messages.length - 1, ttl: '5m' });
  const unique = marks.filter(
    (m, i) => m.index >= 0 && marks.findIndex((o) => o.index === m.index) === i,
  );
  const placed = unique.slice(0, MAX_BREAKPOINTS);
  for (const mark of placed) {
    const target = messages[mark.index];
    if (!target) continue;
    messages[mark.index] = {
      ...target,
      providerOptions: {
        ...target.providerOptions,
        [family.namespace]: { cacheControl: { type: 'ephemeral', ttl: mark.ttl } },
      },
    } as PromptMessage;
  }
  return { messages, providerOptions: {}, breakpoints: placed.length };
}
