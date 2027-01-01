/**
 * Frozen UI-phase defaults and field mapping for `settings.importLegacy` (L30 §5.10.1, R65).
 * Before the logic phase the renderer kept choices in two zustand `persist` keys,
 * `koda.preferences` and `koda.settings`. A field is applied only when it differs from the
 * UI-phase default below and from the target key's current value; otherwise it is skipped as
 * `default`. These values never change: they describe builds that already shipped. Zod-free.
 */

/** The `defaults` of `shared/preferences/preferences-store.ts` at the end of the UI phase. */
export const LEGACY_PREFERENCES_DEFAULTS = {
  theme: 'dark',
  density: 'comfortable',
  locale: 'en',
  reduceMotion: false,
  animateMascots: true,
  usageDisplay: 'used',
  statusBarDetail: 'detailed',
  sendWith: 'enter',
  notifications: { needsYou: true, finished: true, failed: true, mentions: true, sounds: false },
  telemetry: false,
  fontSize: 13,
  chatWidth: 'comfortable',
} as const;

/** `settingsDefaults` of `features/settings/lib/settings-store.ts` at the end of the UI phase. */
export const LEGACY_SETTINGS_DEFAULTS = {
  launchAtLogin: true,
  landingPage: 'last',
  confirmClose: true,
  permissionMode: 'ask',
  workspaceFolder: '~/Koda',
  dateFormat: 'auto',
  timeFormat: '24h',
  timezone: 'auto',
  doNotDisturb: false,
  dndFrom: '22:00',
  dndTo: '08:00',
  badge: true,
  branchPrefix: 'koda/',
  autoFetch: '15m',
  worktreePath: '~/Koda/worktrees',
  draftPrs: true,
  coAuthor: true,
  storeLocally: true,
  shortcutOverrides: {},
} as const;

/**
 * How one legacy field is carried over:
 * - `same`: to `target`, validated with its registry schema (`invalid` on failure);
 * - `review`: like `same`, but a value other than the legacy default (for `permissionMode`, other
 *   than `ask`/`plan`) is not applied and listed in `settings.legacyReview`;
 * - `dnd`: `doNotDisturb`, `dndFrom`, `dndTo` become one `notifications.doNotDisturb` value,
 *   `from`/`to` floored to the hour;
 * - `shortcuts`: each entry through `settings.setShortcut`'s checks (conflicts → `invalid`);
 * - `never`: not imported, reported as `default` (`launchAtLogin`: `true` was the UI-phase default
 *   and had no effect, settings#6);
 * - `unknown`: no target (`storeLocally`; `telemetry`, which is never carried over, R65).
 */
export type LegacyRule = 'same' | 'review' | 'dnd' | 'shortcuts' | 'never' | 'unknown';

export interface LegacyField {
  rule: LegacyRule;
  /** Registry key (settings.ts); absent for `never` and `unknown`. */
  target?: string;
}

const same = (target: string): LegacyField => ({ rule: 'same', target });

/** `koda.preferences` fields. Dotted names address the nested `notifications` object. */
export const LEGACY_PREFERENCES_MAP: Readonly<Record<string, LegacyField>> = {
  theme: same('theme'),
  density: same('density'),
  locale: same('locale'),
  reduceMotion: same('reduceMotion'),
  animateMascots: same('animateMascots'),
  usageDisplay: same('usageDisplay'),
  statusBarDetail: same('statusBarDetail'),
  sendWith: same('sendWith'),
  fontSize: same('fontSize'),
  chatWidth: same('chatWidth'),
  'notifications.needsYou': same('notifications.needsYou'),
  'notifications.finished': same('notifications.finished'),
  'notifications.failed': same('notifications.failed'),
  'notifications.mentions': same('notifications.mentions'),
  'notifications.sounds': same('notifications.sounds'),
  telemetry: { rule: 'unknown' },
};

/** `koda.settings` fields. */
export const LEGACY_SETTINGS_MAP: Readonly<Record<string, LegacyField>> = {
  landingPage: same('landingPage'),
  confirmClose: same('confirmClose'),
  dateFormat: same('dateFormat'),
  timeFormat: same('timeFormat'),
  timezone: same('timezone'),
  launchAtLogin: { rule: 'never' },
  permissionMode: { rule: 'review', target: 'permissionMode' },
  workspaceFolder: { rule: 'review', target: 'workspaceFolder' },
  doNotDisturb: { rule: 'dnd', target: 'notifications.doNotDisturb' },
  dndFrom: { rule: 'dnd', target: 'notifications.doNotDisturb' },
  dndTo: { rule: 'dnd', target: 'notifications.doNotDisturb' },
  badge: same('notifications.badge'),
  branchPrefix: same('git.branchPrefix'),
  autoFetch: same('git.autoFetch'),
  draftPrs: same('git.draftPrs'),
  coAuthor: same('git.coAuthor'),
  worktreePath: { rule: 'review', target: 'git.worktreePath' },
  shortcutOverrides: { rule: 'shortcuts', target: 'shortcuts.overrides' },
  storeLocally: { rule: 'unknown' },
};

/** `permissionMode` values that are not wider than the default and import silently. */
export const LEGACY_PERMISSION_MODES_SILENT: readonly string[] = ['ask', 'plan'];
