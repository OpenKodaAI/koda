import { create } from 'zustand';
import type { Locale, Preferences, ThemePreference } from '@/domain';
import type { DateChoice } from '@/shared/lib/dates';
import { startupParam } from '@/shared/lib/platform';
import type { ActivityDetail } from './activity-detail';
import { readBoot, writeBoot } from './boot-cache';
import { preferencesFromSettings, preferencesToSettings } from './preferences-map';
import { localOnlyWriter, type SettingsWriter, type SettingValues } from './values';

export type ChatWidth = 'narrow' | 'comfortable' | 'wide';

/**
 * Domain preferences plus the presentation values owned by the shell: the frame of the window, the
 * interface font size (root scale), the chat column width, and how dates and times are written
 * (L26 §5.5).
 */
export interface AppPreferences extends Preferences, Required<Omit<DateChoice, 'locale'>> {
  /** The frame lets through what is behind the window, where the system can draw that. */
  translucentFrame: boolean;
  /** Interface font size in px, 12–15. 13 is the design baseline. */
  fontSize: number;
  chatWidth: ChatWidth;
  activityDetail: ActivityDetail;
}

export const fontSizeRange = { min: 12, max: 15, base: 13 } as const;

/** The registry defaults (L26 §5.1) the window shows until `koda.boot` or the Core says more. */
export const preferenceDefaults: AppPreferences = {
  theme: 'system',
  translucentFrame: true,
  density: 'comfortable',
  locale: 'en',
  reduceMotion: false,
  animateMascots: true,
  usageDisplay: 'used',
  statusBarDetail: 'detailed',
  sendWith: 'enter',
  notifications: { needsYou: true, finished: true, failed: true, mentions: true, sounds: false },
  telemetry: false,
  fontSize: fontSizeRange.base,
  chatWidth: 'comfortable',
  activityDetail: 'normal',
  dateFormat: 'auto',
  timeFormat: 'auto',
  timezone: 'auto',
};

interface PreferencesState extends AppPreferences {
  /**
   * Shows `patch` at once and writes it through `settings.set`; a failed write snaps back.
   * `onSaved` runs once it is stored.
   */
  set: (patch: Partial<AppPreferences>, onSaved?: () => void) => void;
  /** Back to the registry defaults (`settings.reset` of every key this store projects). */
  reset: () => void;
}

function startupOverrides(): Partial<AppPreferences> {
  const overrides: Partial<AppPreferences> = {};
  const theme = startupParam('theme');
  if (theme === 'dark' || theme === 'light' || theme === 'system') overrides.theme = theme;
  const lang = startupParam('lang');
  if (lang === 'en' || lang === 'pt-BR') overrides.locale = lang;
  return overrides;
}

let writer: SettingsWriter = localOnlyWriter;

/** The fields of `patch` as they were in `before`. */
function previousOf(
  before: AppPreferences,
  patch: Partial<AppPreferences>,
): Partial<AppPreferences> {
  return Object.fromEntries(
    Object.keys(patch).map((field) => [field, before[field as keyof AppPreferences]]),
  ) as Partial<AppPreferences>;
}

/**
 * User preferences that drive presentation (L30 §5.9 row 32): a projection of `settings.all`
 * (device keys plus the workspace notification keys). Nothing is persisted here; `koda.boot`
 * mirrors the six first-paint values (L26 §2.4).
 */
export const usePreferences = create<PreferencesState>()((set, get) => ({
  ...preferenceDefaults,
  ...readBoot(),
  ...startupOverrides(),
  set: (patch, onSaved) => {
    const before = get();
    const changes = preferencesToSettings(patch, before);
    set(patch);
    if (Object.keys(changes).length === 0) return onSaved?.();
    writer.write(changes).then(onSaved, () => {
      // The data layer rolled `settings.all` back (and the projection with it) when the entry was
      // loaded; otherwise put back the fields this call changed, unless something newer did.
      const now = get();
      const revert = previousOf(before, patch);
      const untouched = Object.fromEntries(
        Object.entries(revert).filter(
          ([field]) => now[field as keyof AppPreferences] === patch[field as keyof AppPreferences],
        ),
      );
      set(untouched);
    });
  },
  reset: () => {
    void writer.reset(Object.keys(preferencesToSettings(preferenceDefaults, null))).catch(() => {});
  },
}));

usePreferences.subscribe((state) => writeBoot(state));

/** Connects the store to `settings.set` / `settings.reset` (the app does it at start-up). */
export function connectPreferences(next: SettingsWriter | undefined): void {
  writer = next ?? localOnlyWriter;
}

/** Projects a `settings.all` value into the store (the Core wins over `koda.boot`, L30 §5.8). */
export function applyPreferenceSettings(values: SettingValues): void {
  const next = preferencesFromSettings(values, usePreferences.getState());
  if (Object.keys(next).length > 0) usePreferences.setState(next);
}

export function resolveTheme(theme: ThemePreference): 'dark' | 'light' {
  if (theme !== 'system') return theme;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export type { Locale };
