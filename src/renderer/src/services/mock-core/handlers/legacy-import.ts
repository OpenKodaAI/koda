import {
  LEGACY_PERMISSION_MODES_SILENT,
  LEGACY_PREFERENCES_DEFAULTS,
  LEGACY_PREFERENCES_MAP,
  LEGACY_SETTINGS_DEFAULTS,
  LEGACY_SETTINGS_MAP,
  type LegacyField,
} from '@koda/contracts/legacy-settings';
import { record, result } from '../kernel';
import { MOCK_SETTING_DEFAULTS } from '../settings-defaults';
import type { MockContext } from './types';

type SkipReason = 'default' | 'invalid' | 'review' | 'unknown';

/** Same JS type as the default (`null` defaults take strings and numbers too). */
export function sameType(value: unknown, fallback: unknown): boolean {
  if (fallback === null)
    return value === null || typeof value === 'string' || typeof value === 'number';
  if (Array.isArray(fallback)) return Array.isArray(value);
  if (typeof fallback === 'object')
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  return typeof value === typeof fallback;
}

const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `{ notifications: { needsYou } }` → `{ 'notifications.needsYou' }`. */
function flatten(blob: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(blob)) {
    if (key === 'notifications' && typeof value === 'object' && value !== null) {
      for (const [sub, inner] of Object.entries(value)) out[`notifications.${sub}`] = inner;
    } else out[key] = value;
  }
  return out;
}

function legacyDefault(field: string, defaults: Record<string, unknown>): unknown {
  return field.startsWith('notifications.')
    ? (defaults['notifications'] as Record<string, unknown> | undefined)?.[field.slice(14)]
    : defaults[field];
}

interface Outcome {
  applied: { key: string; value: unknown }[];
  skipped: { key: string; reason: SkipReason }[];
}

function importField(
  ctx: MockContext,
  out: Outcome,
  field: string,
  value: unknown,
  rule: LegacyField | undefined,
  defaults: Record<string, unknown>,
): void {
  const target = rule?.target;
  if (rule?.rule === 'never' || rule?.rule === 'dnd') {
    // `launchAtLogin` is never imported; the mock leaves Do Not Disturb at its default too.
    out.skipped.push({ key: field, reason: 'default' });
    return;
  }
  if (!rule || !target || rule.rule === 'unknown' || rule.rule === 'shortcuts') {
    out.skipped.push({ key: field, reason: 'unknown' });
    return;
  }
  const current = ctx.state.setting(target);
  if (!sameType(value, MOCK_SETTING_DEFAULTS[target]?.default)) {
    out.skipped.push({ key: target, reason: 'invalid' });
  } else if (equal(value, legacyDefault(field, defaults)) || equal(value, current)) {
    out.skipped.push({ key: target, reason: 'default' });
  } else if (
    rule.rule === 'review' &&
    !(field === 'permissionMode' && LEGACY_PERMISSION_MODES_SILENT.includes(String(value)))
  ) {
    ctx.state.legacyReview.set(target, value);
    out.skipped.push({ key: target, reason: 'review' });
  } else {
    ctx.state.settings.set(target, structuredClone(value));
    ctx.kernel.change('settings', target);
    out.applied.push({ key: target, value });
  }
}

/**
 * The mock's `settings.importLegacy` (L30 §5.10.1) on the shared mapping tables of
 * `legacy-settings.ts`, with type checks instead of the registry's Zod schemas. Idempotent: a
 * second call applies nothing and answers `alreadyImported`.
 */
export function importLegacy(ctx: MockContext, input: Record<string, unknown>) {
  const { state, kernel } = ctx;
  if (state.legacyImportedAt !== null) {
    return result({ applied: [], skipped: [], alreadyImported: true }, kernel.head);
  }
  const out: Outcome = { applied: [], skipped: [] };
  const sources: [Record<string, unknown>, Readonly<Record<string, LegacyField>>, object][] = [
    [flatten(record(input.preferences)), LEGACY_PREFERENCES_MAP, LEGACY_PREFERENCES_DEFAULTS],
    [record(input.settings), LEGACY_SETTINGS_MAP, LEGACY_SETTINGS_DEFAULTS],
  ];
  for (const [fields, map, defaults] of sources) {
    for (const [field, value] of Object.entries(fields)) {
      importField(ctx, out, field, value, map[field], defaults as Record<string, unknown>);
    }
  }
  state.legacyImportedAt = kernel.iso();
  return result({ ...out, alreadyImported: false }, kernel.change('settings', null, 'invalidate'));
}
