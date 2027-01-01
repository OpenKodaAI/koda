import * as z from 'zod';
import { isShortcutId, isValidKeyGrammar, MAX_SHORTCUT_TOKENS } from '../shortcuts';
import { AgentIdSchema } from './agent-parts';
import { PermissionModeSchema } from './common';
import { AbsolutePathSchema } from './vault';

/** Shared with other entities; re-exported for the settings registry's imports. */
export { AbsolutePathSchema, AgentIdSchema, PermissionModeSchema };

/**
 * Value schemas shared by the settings registry (settings.ts) and the settings RPC views (L26 §3,
 * §5.1). Rules that need state (workspace folder location §5.8, `remote.publicOrigin` required for
 * `tunnel`) are the Core's, not these schemas'.
 */

export const SettingScopeSchema = z.enum(['workspace', 'device']);
export type SettingScope = z.infer<typeof SettingScopeSchema>;

/** Dotted key name (`<area>.<name>`, or a flat legacy name such as `theme`). */
export const SettingKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/);

export const ThemeSchema = z.enum(['dark', 'light', 'system']);
export const DensitySchema = z.enum(['comfortable', 'compact']);
export const LocaleSchema = z.enum(['en', 'pt-BR']);
export type Locale = z.infer<typeof LocaleSchema>;
export const LandingPageSchema = z.enum(['last', 'inbox', 'chat', 'tasks', 'agents']);

export function intRange(min: number, max: number) {
  return z.number().int().min(min).max(max);
}

/** An in-app route (`nav.lastRoute`, onboarding landing). */
export const RouteSchema = z
  .string()
  .max(512)
  .regex(/^\/[^\s]*$/);

/** `https://host[:port]` with nothing after it (webhook base, `remote.publicOrigin`). */
export const HttpsOriginSchema = z
  .string()
  .max(300)
  .regex(/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/)
  .refine((value) => {
    const port = /:(\d+)$/.exec(value.slice('https://'.length))?.[1];
    return port === undefined || (Number(port) >= 1 && Number(port) <= 65535);
  }, 'port out of range');

/** An `https://` base URL (`remote.relay.url`). */
export const HttpsUrlSchema = z.url({ protocol: /^https$/ }).max(2048);

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Crash-upload endpoint: `''` (the build's default DSN), an `https:` DSN, or loopback `http:`. */
export const CrashEndpointSchema = z.union([
  z.literal(''),
  z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === 'https:' || LOOPBACK_HOSTS.has(url.hostname);
    }, 'http is allowed for loopback only'),
]);

/** An HTTP header name (RFC 9110 token, letters, digits and hyphens here). */
export const HeaderNameSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);

/** A glob pattern for the path denylist. */
export const GlobSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\0]+$/);

function knownTimezone(value: string): boolean {
  if (value === 'UTC') return true;
  return Intl.supportedValuesOf('timeZone').includes(value);
}

/** `auto` or an IANA zone known to `Intl.supportedValuesOf('timeZone')` (plus `UTC`). */
export const TimezoneSchema = z.union([
  z.literal('auto'),
  z.string().max(64).refine(knownTimezone, 'unknown time zone'),
]);

/** `HH:00`: Do-not-disturb bounds are whole hours. */
export const WholeHourSchema = z.string().regex(/^([01]\d|2[0-3]):00$/);

/** `from = to` means all day; the window may cross midnight (L25 §5.8). */
export const DoNotDisturbSchema = z.strictObject({
  enabled: z.boolean(),
  from: WholeHourSchema,
  to: WholeHourSchema,
});

/** One binding: modifiers then one key, or `[]` (unassigned). Grammar only (shortcuts.ts). */
export const ShortcutKeysSchema = z
  .array(z.string().max(16))
  .max(MAX_SHORTCUT_TOKENS)
  .refine(isValidKeyGrammar, 'invalid key grammar');

/** `shortcuts.overrides`: catalogue id → binding. Reserved and conflict checks are setShortcut's. */
export const ShortcutOverridesSchema = z
  .record(z.string().max(64).refine(isShortcutId, 'unknown shortcut'), ShortcutKeysSchema)
  .refine((value) => Object.keys(value).length <= 256, 'too many overrides');

/** `{ key, value }` as `settings.set` returns it and `settings.legacyReview` lists it. */
export const SettingEntrySchema = z.object({ key: SettingKeySchema, value: z.unknown() });
export type SettingEntry = z.infer<typeof SettingEntrySchema>;

/** Why `settings.importLegacy` did not apply a field (L30 §5.10.1). */
export const LegacySkipReasonSchema = z.enum(['default', 'invalid', 'review', 'unknown']);
export type LegacySkipReason = z.infer<typeof LegacySkipReasonSchema>;

/** Keys in the skipped list may be legacy field names (`storeLocally`) as well as registry keys. */
export const LegacyImportResultSchema = z.object({
  applied: z.array(SettingEntrySchema).max(256),
  skipped: z.array(z.object({ key: z.string().max(128), reason: LegacySkipReasonSchema })).max(256),
  alreadyImported: z.boolean(),
});
export type LegacyImportResult = z.infer<typeof LegacyImportResultSchema>;
