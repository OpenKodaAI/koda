import * as z from 'zod';
import { intRange as int, type SettingScope } from '../entities/settings';

/**
 * The shape of one registry entry (L26 §5.1) and the shorthands the registry groups use.
 * `settings.ts` re-exports the types.
 */

export type SettingPolicy = 'L' | 'R' | 'S';
/** Who applies the change: main subscribes to `settings` and applies the keys naming `main`. */
export type SettingEffect = 'renderer' | 'main' | 'core';

/** Defaults computed at read time from the machine (§5.1 "first-run default"). */
export type DerivedDefault =
  'system-locale' | 'first-run-locale' | 'os-reduced-motion' | 'locale-time-format';

export type DefaultSpec<T> =
  | { value: T }
  | { derive: DerivedDefault; fallback: T }
  /** An absolute path under the OS home directory, e.g. `['Koda', 'worktrees']`. */
  | { home: readonly string[] };

/** For `guardrails.*` (L09 §2.5, L03 §5.14): which direction is narrower. */
export type NarrowerDirection = 'lower' | 'higher' | 'longer-list' | 'shorter-list';

export interface SettingDef<Sc extends SettingScope, S extends z.ZodType> {
  scope: Sc;
  policy: SettingPolicy;
  schema: S;
  default: DefaultSpec<z.infer<S>>;
  /** L-doc that owns what the key does. */
  owner: string;
  effect: readonly SettingEffect[];
  /** Policy `S` only: the command that writes the key. */
  writtenBy?: string;
  /** `guardrails.*` rows carry a row MAC (L26 §2.1). */
  covered?: { narrower: NarrowerDirection };
}

type Extra = Pick<SettingDef<SettingScope, z.ZodType>, 'writtenBy' | 'covered'>;

export function def<Sc extends SettingScope, S extends z.ZodType>(
  scope: Sc,
  policy: SettingPolicy,
  schema: S,
  dflt: DefaultSpec<z.infer<S>>,
  owner: string,
  effect: readonly SettingEffect[],
  extra: Extra = {},
): SettingDef<Sc, S> {
  return { scope, policy, schema, default: dflt, owner, effect, ...extra };
}

export const W = 'workspace';
export const D = 'device';
export const v = <T>(value: T) => ({ value });
export const bool = z.boolean();
export const R_ = ['renderer'] as const;
export const C_ = ['core'] as const;
export const M_ = ['main'] as const;
export const flag = (by: string) => ({ writtenBy: by });
export const limits = {
  writtenBy: 'guardrails.setLimits',
  covered: { narrower: 'lower' },
} as const;
export const lower = { covered: { narrower: 'lower' } } as const;
export const nullableInt = (min: number, max: number) => int(min, max).nullable();
