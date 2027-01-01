import {
  EFFORT_LEVELS,
  UNSAFE_PATH_KEYS,
  type EffortLevel,
  type ModelProfile,
  type NativeEffort,
} from '@koda/contracts/entities/model';
import type { JsonValue } from '../db';
import type { Effort, NativeEffortCall, ProviderOptions } from './ports';

/**
 * Effort levels (L04 §5.6): the rounding rule and the native `providerOptions` of one level. The
 * per-family table lives in `families.ts`; the profile's `effortMap` already holds the exact
 * `NativeEffort` of each level, so `native` only turns it into AI SDK 7 `providerOptions`.
 */

const rank = (level: EffortLevel) => EFFORT_LEVELS.indexOf(level);

/**
 * `resolveEffort(saved, efforts)` (L04 §5.6): `[]` → null; a listed level → itself; else the level
 * with the smallest ladder distance, ties to the lower one, and never `none` for a non-`none`
 * value while another level exists.
 */
export function resolveEffort(
  saved: EffortLevel,
  efforts: readonly EffortLevel[],
): { effective: EffortLevel | null; adjusted: boolean } {
  if (efforts.length === 0) return { effective: null, adjusted: false };
  if (efforts.includes(saved)) return { effective: saved, adjusted: false };
  const candidates =
    saved !== 'none' && efforts.some((level) => level !== 'none')
      ? efforts.filter((level) => level !== 'none')
      : efforts;
  let best: EffortLevel | undefined;
  for (const level of candidates) {
    if (best === undefined) {
      best = level;
      continue;
    }
    const distance = Math.abs(rank(level) - rank(saved));
    const bestDistance = Math.abs(rank(best) - rank(saved));
    if (distance < bestDistance || (distance === bestDistance && rank(level) < rank(best))) {
      best = level;
    }
  }
  return { effective: best ?? null, adjusted: true };
}

/**
 * Writes `value` at the dotted `path` of `target`, creating objects on the way. A path with a key
 * that would reach the prototype writes nothing (the schema already refuses it; L04 §7).
 */
function setPath(target: Record<string, JsonValue>, path: readonly string[], value: JsonValue) {
  if (path.length === 0 || path.some((key) => UNSAFE_PATH_KEYS.has(key))) return;
  let node = target;
  for (const key of path.slice(0, -1)) {
    const next = Object.hasOwn(node, key) ? node[key] : undefined;
    if (typeof next === 'object' && next !== null && !Array.isArray(next)) node = next;
    else {
      const created: Record<string, JsonValue> = {};
      node[key] = created;
      node = created;
    }
  }
  const last = path[path.length - 1];
  if (last !== undefined) node[last] = value;
}

/**
 * The AI SDK 7 `providerOptions` of one `NativeEffort` (L04 §5.6; keys checked against the
 * installed `@ai-sdk/*` option schemas, `docs/testing/verify-log.md` item 3). `param` is the
 * dotted path under `providerOptions`; three shapes are not a plain value:
 * - Anthropic `effort` also turns on adaptive thinking; its `budgetTokens` needs `type: 'enabled'`;
 * - a toggle on a `.thinking` path is `{ type: 'enabled' | 'disabled' }` (Anthropic adaptive when on);
 * - any other toggle is a boolean (`openrouter.reasoning.enabled`, `ollama.think`).
 */
export function providerOptionsOf(native: NativeEffort): ProviderOptions {
  const out: Record<string, JsonValue> = {};
  if (native.kind === 'cli') return {};
  const path = native.param.split('.');
  switch (native.kind) {
    case 'effort':
    case 'level':
      setPath(out, path, native.value);
      if (native.param === 'anthropic.effort')
        setPath(out, ['anthropic', 'thinking'], { type: 'adaptive' });
      break;
    case 'budget':
      if (native.param === 'anthropic.thinking.budgetTokens') {
        setPath(out, ['anthropic', 'thinking'], { type: 'enabled', budgetTokens: native.tokens });
      } else setPath(out, path, native.tokens);
      break;
    case 'toggle':
      if (path[path.length - 1] === 'thinking') {
        const on = path[0] === 'anthropic' ? 'adaptive' : 'enabled';
        setPath(out, path, { type: native.on ? on : 'disabled' });
      } else setPath(out, path, native.on);
      break;
  }
  return out as ProviderOptions;
}

/** `Effort.native`: rounds `level` for the profile, then maps it through `effortMap`. */
export function nativeEffort(profile: ModelProfile, level: EffortLevel): NativeEffortCall {
  const { effective, adjusted } = resolveEffort(level, profile.efforts);
  if (effective === null) return { effective, adjusted, providerOptions: {} };
  const native = profile.effortMap[effective];
  if (!native) return { effective, adjusted, providerOptions: {} };
  if (native.kind === 'cli') return { effective, adjusted, providerOptions: {}, cli: native.value };
  return { effective, adjusted, providerOptions: providerOptionsOf(native) };
}

export function createEffort(): Effort {
  return { resolve: resolveEffort, native: nativeEffort };
}
