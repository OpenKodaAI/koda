import type { EffortLevel, ModelProfile } from '@koda/contracts/entities/model';
import { nativeEffort, resolveEffort } from './effort';
import { familyFor, mapLevels } from './families';
import type { Effort, StatedEffort } from './ports';

/** Levels of the lines of Claude, by the version that gained them (L04 §5.6, read 2027-01-02). */
const WITH_MAX: readonly EffortLevel[] = ['low', 'medium', 'high', 'max'];
const ALL_FIVE: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The levels of a Claude model that no list describes, from its name alone. The vendor's rule is
 * by version: 4.7 and later take all five, 4.6 has no `xhigh`, and what is older has no control
 * that Koda can name. A bare line name (`opus`) always means its newest model.
 */
export function claudeLevels(slug: string): readonly EffortLevel[] {
  if (/^(opus|sonnet|haiku|fable)$/.test(slug)) return ALL_FIVE;
  // `claude-<line>-<major>[-<minor>]`, before a date, a snapshot or an end.
  const version = /^claude-[a-z]+-(\d{1,2})(?:[.-](\d{1,2}))?(?![\d.])/.exec(slug);
  if (!version) return [];
  const release = Number(version[1]) * 100 + Number(version[2] ?? 0);
  if (release >= 407) return ALL_FIVE;
  return release === 406 ? WITH_MAX : [];
}

/**
 * The effort fields of a model from the levels that its program or its vendor's list states (L04
 * §5.4, §5.6), each with its native call. A level that cannot be sent this way is left out. Without
 * a statement only the rule for Claude is left; any other model has no control.
 */
export function statedEffort(
  input: StatedEffort,
): Pick<ModelProfile, 'efforts' | 'defaultEffort' | 'effortMap'> {
  const { brand, runtime, slug, levels, preferred, maxOutput } = input;
  const isClaude = runtime === 'claude-cli' || (runtime === 'native' && brand === 'anthropic');
  const offered = levels ?? (isClaude ? claudeLevels(slug) : []);
  const { efforts, effortMap } = mapLevels(familyFor(brand, runtime), offered, maxOutput);
  const defaultEffort =
    preferred && efforts.includes(preferred)
      ? preferred
      : resolveEffort('medium', efforts).effective;
  return { efforts, effortMap, defaultEffort };
}

export function createEffort(): Effort {
  return { resolve: resolveEffort, native: nativeEffort, stated: statedEffort };
}
