import type { AppPreferences } from './preferences-store';
import { defined, pickValue } from './values';

/** `localStorage['koda.boot']` (L26 §2.4, L30 §2.3): the first-paint values, version 1. */
export const BOOT_KEY = 'koda.boot';

export type BootValues = Pick<
  AppPreferences,
  'theme' | 'locale' | 'density' | 'fontSize' | 'reduceMotion' | 'translucentFrame'
>;

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The stored first-paint values; a missing or foreign value reads as nothing (system defaults). */
export function readBoot(): Partial<BootValues> {
  const raw = storage()?.getItem(BOOT_KEY);
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const value = parsed as Record<string, unknown>;
  if (value['v'] !== 1) return {};
  const { oneOf, num, bool } = pickValue;
  return defined<BootValues>({
    theme: oneOf(value['theme'], ['dark', 'light', 'system'] as const),
    locale: oneOf(value['locale'], ['en', 'pt-BR'] as const),
    density: oneOf(value['density'], ['compact', 'comfortable'] as const),
    fontSize: num(value['fontSize']),
    reduceMotion: bool(value['reduceMotion']),
    translucentFrame: bool(value['translucentFrame']),
  });
}

let last = '';

/** Rewrites `koda.boot` when one of its six values changed. */
export function writeBoot(values: BootValues): void {
  const next = JSON.stringify({
    theme: values.theme,
    locale: values.locale,
    density: values.density,
    fontSize: values.fontSize,
    reduceMotion: values.reduceMotion,
    translucentFrame: values.translucentFrame,
    v: 1,
  });
  if (next === last) return;
  last = next;
  try {
    storage()?.setItem(BOOT_KEY, next);
  } catch {
    // A full or disabled storage only costs the first-paint hint.
  }
}
