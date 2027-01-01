import type { LegacySkipReason, SettingEntry } from '@koda/contracts/entities/settings';
import { LEGACY_SETTINGS_DEFAULTS } from '@koda/contracts/legacy-settings';
import { KodaError, isKodaError } from '../kernel';
import { shortcutPlatform, bindShortcut } from './shortcuts';
import { canonical, deviceOwner } from './store';
import type { SettingsContext } from './context';
import { readValue, type EnvBase } from './values';
import { planWrite, type PlannedWrite } from './writes';

/** Field-level steps of `settings.importLegacy` (L30 §5.10.1). */

export interface ImportState {
  ctx: SettingsContext;
  base: EnvBase;
  plans: PlannedWrite[];
  skipped: { key: string; reason: LegacySkipReason }[];
  review: SettingEntry[];
}

/** Plans `value` for `target`; `invalid` when it fails, `default` when it is no real choice. */
export function offer(
  state: ImportState,
  field: string,
  target: string,
  value: unknown,
  legacyDefault: unknown,
): void {
  if (legacyDefault !== undefined && canonical(value) === canonical(legacyDefault)) {
    state.skipped.push({ key: field, reason: 'default' });
    return;
  }
  try {
    const plan = planWrite(state.ctx, state.base, target, value, 'local-desktop');
    if (canonical(plan.value) === canonical(plan.previous)) {
      state.skipped.push({ key: field, reason: 'default' });
    } else state.plans.push(plan);
  } catch (error) {
    if (!isKodaError(error)) throw error;
    state.skipped.push({ key: field, reason: 'invalid' });
  }
}

const DND_FIELDS = ['doNotDisturb', 'dndFrom', 'dndTo'] as const;

/** `'22:30'` → `'22:00'`; anything else is not a time. */
function flooredHour(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^([01]\d|2[0-3]):[0-5]\d$/.exec(value);
  return match ? `${match[1] ?? '00'}:00` : undefined;
}

/** `doNotDisturb`, `dndFrom`, `dndTo` → one `notifications.doNotDisturb` (hours floored). */
export function legacyDnd(state: ImportState, settings: Record<string, unknown>): void {
  const present = DND_FIELDS.filter((f) => Object.hasOwn(settings, f));
  if (present.length === 0) return;
  const enabled = settings['doNotDisturb'] ?? LEGACY_SETTINGS_DEFAULTS.doNotDisturb;
  const from = flooredHour(settings['dndFrom'] ?? LEGACY_SETTINGS_DEFAULTS.dndFrom);
  const to = flooredHour(settings['dndTo'] ?? LEGACY_SETTINGS_DEFAULTS.dndTo);
  if (typeof enabled !== 'boolean' || from === undefined || to === undefined) {
    for (const field of present) state.skipped.push({ key: field, reason: 'invalid' });
    return;
  }
  const legacyDefault = {
    enabled: LEGACY_SETTINGS_DEFAULTS.doNotDisturb,
    from: LEGACY_SETTINGS_DEFAULTS.dndFrom,
    to: LEGACY_SETTINGS_DEFAULTS.dndTo,
  };
  const before = state.skipped.length;
  offer(
    state,
    present.join('+'),
    'notifications.doNotDisturb',
    { enabled, from, to },
    legacyDefault,
  );
  const outcome = state.skipped.slice(before);
  if (outcome[0]) {
    // Report the outcome under each legacy field that was present.
    state.skipped.splice(before, outcome.length);
    for (const field of present) state.skipped.push({ key: field, reason: outcome[0].reason });
  }
}

/**
 * `shortcutOverrides` → `shortcuts.overrides`, each entry through `settings.setShortcut`'s checks
 * against the local desktop's bindings; a refused entry (`shortcut.*`) is `invalid` on its own.
 */
export function legacyShortcuts(state: ImportState, settings: Record<string, unknown>): void {
  if (!Object.hasOwn(settings, 'shortcutOverrides')) return;
  const raw = settings['shortcutOverrides'];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    state.skipped.push({ key: 'shortcutOverrides', reason: 'invalid' });
    return;
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) {
    state.skipped.push({ key: 'shortcutOverrides', reason: 'default' });
    return;
  }
  const owner = deviceOwner('local-desktop');
  const before = readValue(state.ctx.store, state.base, 'shortcuts.overrides', owner);
  const platform = shortcutPlatform(state.ctx.platform);
  const sendWith = readValue(state.ctx.store, state.base, 'sendWith', owner);
  let overrides: Record<string, string[]> = { ...before };
  for (const [id, keys] of entries) {
    const key = `shortcutOverrides.${id}`.slice(0, 128);
    try {
      if (!Array.isArray(keys) || !keys.every((k): k is string => typeof k === 'string')) {
        throw new KodaError('shortcut.invalid');
      }
      overrides = bindShortcut(overrides, { id, keys }, platform, sendWith).overrides;
    } catch (error) {
      if (!isKodaError(error)) throw error;
      state.skipped.push({ key, reason: 'invalid' });
    }
  }
  if (canonical(overrides) === canonical(before)) {
    state.skipped.push({ key: 'shortcutOverrides', reason: 'default' });
    return;
  }
  offer(state, 'shortcutOverrides', 'shortcuts.overrides', overrides, undefined);
}
