import type { LegacyImportResult } from '@koda/contracts/entities/settings';
import {
  LEGACY_PERMISSION_MODES_SILENT,
  LEGACY_PREFERENCES_DEFAULTS,
  LEGACY_PREFERENCES_MAP,
  LEGACY_SETTINGS_DEFAULTS,
  LEGACY_SETTINGS_MAP,
  type LegacyField,
} from '@koda/contracts/legacy-settings';
import { isKodaError } from '../kernel';
import type { SettingsContext } from './context';
import { legacyDnd, legacyShortcuts, offer, type ImportState } from './legacy-fields';
import { LEGACY_IMPORTED_META, readReview, writeReview } from './review-store';
import { canonical } from './store';
import type { EnvBase } from './values';
import { commitWrites, planWrite } from './writes';

/**
 * `settings.importLegacy` (L26 §3, L30 §5.10.1): the UI-phase `koda.preferences` and
 * `koda.settings` blobs, validated field by field, applied only when a field is a real choice
 * (differs from the frozen UI-phase default and from the current value). Values that widen power
 * or decide where agents write are left for review. Device keys go to `local-desktop` on every
 * path. Idempotent through `kernel_meta` `settings.legacyImportedAt`.
 */

type Blob = Record<string, unknown>;

function asBlob(value: unknown): Blob | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Blob)
    : undefined;
}

/** `notifications: { needsYou }` → `notifications.needsYou`. */
function flatten(blob: Blob): Blob {
  const flat: Blob = {};
  for (const [field, value] of Object.entries(blob)) {
    const nested = field === 'notifications' ? asBlob(value) : undefined;
    if (nested) for (const [k, v] of Object.entries(nested)) flat[`${field}.${k}`] = v;
    else flat[field] = value;
  }
  return flat;
}

const flatPreferenceDefaults = flatten(LEGACY_PREFERENCES_DEFAULTS as unknown as Blob);
const settingsDefaults = LEGACY_SETTINGS_DEFAULTS as unknown as Blob;

/** `~` and `~/x` as the UI phase wrote them, made absolute for the review card. */
function expandHome(path: string, base: EnvBase): string {
  if (path !== '~' && !path.startsWith('~/')) return path;
  return [base.homeDir.replace(/[\\/]+$/, ''), ...path.slice(2).split('/').filter(Boolean)].join(
    base.pathSeparator,
  );
}

function reviewField(state: ImportState, field: string, rule: LegacyField, value: unknown) {
  const target = rule.target ?? field;
  const legacyDefault = settingsDefaults[field];
  if (target === 'permissionMode' && LEGACY_PERMISSION_MODES_SILENT.includes(String(value))) {
    offer(state, field, target, value, legacyDefault);
    return;
  }
  if (canonical(value) === canonical(legacyDefault)) {
    state.skipped.push({ key: field, reason: 'default' });
    return;
  }
  const shaped =
    target === 'permissionMode'
      ? planShape(state, target, value)
      : typeof value === 'string' && value.length > 0 && value.length <= 4096
        ? expandHome(value, state.base)
        : undefined;
  if (shaped === undefined) {
    state.skipped.push({ key: field, reason: 'invalid' });
    return;
  }
  state.skipped.push({ key: field, reason: 'review' });
  state.review.push({ key: target, value: shaped });
}

/** The value when it passes the key's schema, else `undefined`. */
function planShape(state: ImportState, target: string, value: unknown): unknown {
  try {
    return planWrite(state.ctx, state.base, target, value, 'local-desktop').value;
  } catch (error) {
    if (!isKodaError(error)) throw error;
    return undefined;
  }
}

function importBlob(
  state: ImportState,
  blob: Blob,
  map: Readonly<Record<string, LegacyField>>,
  defaults: Blob,
): void {
  for (const [field, value] of Object.entries(blob)) {
    const rule = Object.hasOwn(map, field) ? map[field] : undefined;
    const key = field.slice(0, 128);
    if (!rule || rule.rule === 'unknown') state.skipped.push({ key, reason: 'unknown' });
    else if (rule.rule === 'never') state.skipped.push({ key, reason: 'default' });
    else if (rule.rule === 'same')
      offer(state, field, rule.target ?? field, value, defaults[field]);
    else if (rule.rule === 'review') reviewField(state, field, rule, value);
    // `dnd` and `shortcuts` fields are combined below.
  }
}

export async function importLegacy(
  ctx: SettingsContext,
  input: { preferences?: unknown; settings?: unknown },
): Promise<{ value: LegacyImportResult; changeSeq: number }> {
  if (ctx.meta.get(LEGACY_IMPORTED_META) !== undefined) {
    return {
      value: { applied: [], skipped: [], alreadyImported: true },
      changeSeq: ctx.feed.head(),
    };
  }
  const state: ImportState = { ctx, base: await ctx.base(), plans: [], skipped: [], review: [] };
  for (const [name, raw] of [
    ['preferences', input.preferences],
    ['settings', input.settings],
  ] as const) {
    if (raw !== undefined && !asBlob(raw)) state.skipped.push({ key: name, reason: 'invalid' });
  }
  const preferences = asBlob(input.preferences);
  const settings = asBlob(input.settings);
  if (preferences) {
    importBlob(state, flatten(preferences), LEGACY_PREFERENCES_MAP, flatPreferenceDefaults);
  }
  if (settings) {
    importBlob(state, settings, LEGACY_SETTINGS_MAP, settingsDefaults);
    legacyDnd(state, settings);
    legacyShortcuts(state, settings);
  }
  const review = [...readReview(ctx.meta), ...state.review].slice(0, 256);
  const changeSeq = commitWrites(ctx, state.plans, 'local-desktop', (tx) => {
    ctx.meta.set(tx, LEGACY_IMPORTED_META, ctx.clock.now());
    writeReview(tx, ctx.meta, review);
  });
  return {
    value: {
      applied: state.plans.map((p) => ({ key: p.key, value: p.value })).slice(0, 256),
      skipped: state.skipped.slice(0, 256),
      alreadyImported: false,
    },
    changeSeq,
  };
}
