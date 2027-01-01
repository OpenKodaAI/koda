import type * as z from 'zod';
import type { Locale, SettingScope } from './entities/settings';
import type { DefaultSpec, DerivedDefault, SettingDef } from './settings/def';
import { ENGINE_SETTINGS } from './settings/engine';
import { GENERAL_SETTINGS } from './settings/general';

/**
 * The registry of every setting key (L26 §5.1, R26: the only place a key is declared). Scope
 * `workspace` = `settings` table, `device` = `device_settings` per principal. Policy `L` =
 * local-only, `R` = remote-allowed, `S` = written only by `writtenBy`, never by `settings.set`
 * (`settings.forbidden`). A key without a row reads as its default; a write equal to the default
 * deletes the row.
 */

export type {
  DefaultSpec,
  DerivedDefault,
  NarrowerDirection,
  SettingDef,
  SettingEffect,
  SettingPolicy,
} from './settings/def';

/** The groups live in `settings/general.ts` and `settings/engine.ts`; keys are unique across them. */
export const SETTINGS_REGISTRY = { ...GENERAL_SETTINGS, ...ENGINE_SETTINGS } as const;

export type SettingsRegistry = typeof SETTINGS_REGISTRY;
export type SettingKey = keyof SettingsRegistry;
export type SettingValue<K extends SettingKey> = z.infer<SettingsRegistry[K]['schema']>;
export type WorkspaceSettingKey = {
  [K in SettingKey]: SettingsRegistry[K]['scope'] extends 'workspace' ? K : never;
}[SettingKey];
export type DeviceSettingKey = Exclude<SettingKey, WorkspaceSettingKey>;

/** Bumped whenever a key is added, removed or changes schema; `settings.all` returns it. */
export const SETTINGS_REGISTRY_VERSION = 1;

export const SETTING_KEYS = Object.keys(SETTINGS_REGISTRY) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS_REGISTRY, key);
}

export function settingDef(key: string): SettingDef<SettingScope, z.ZodType> | undefined {
  return isSettingKey(key) ? SETTINGS_REGISTRY[key] : undefined;
}

/** What the Core knows about this machine when it resolves a derived default. */
export interface DefaultEnv {
  homeDir: string;
  pathSeparator: '/' | '\\';
  /** `app.getPreferredSystemLanguages()` (main, through the host bridge). */
  systemLanguages: readonly string[];
  osReducedMotion: boolean;
  /** The desktop's first-run `locale` (for `agentLocale`). */
  firstRunLocale: Locale;
  /** The caller's effective `locale` (for `timeFormat`). */
  locale: Locale;
}

function systemLocale(languages: readonly string[]): Locale {
  return languages[0]?.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en';
}

function derive(kind: DerivedDefault, env: DefaultEnv): unknown {
  switch (kind) {
    case 'system-locale':
      return systemLocale(env.systemLanguages);
    case 'first-run-locale':
      return env.firstRunLocale;
    case 'os-reduced-motion':
      return env.osReducedMotion;
    case 'locale-time-format':
      return env.locale === 'en' ? '12h' : '24h';
  }
}

/** The registry default of `key` on this machine. */
export function resolveDefault<K extends SettingKey>(key: K, env: DefaultEnv): SettingValue<K> {
  const spec: DefaultSpec<unknown> = SETTINGS_REGISTRY[key].default;
  if ('value' in spec) return spec.value as SettingValue<K>;
  if ('derive' in spec) return derive(spec.derive, env) as SettingValue<K>;
  const home = env.homeDir.replace(/[\\/]+$/, '');
  return [home, ...spec.home].join(env.pathSeparator) as SettingValue<K>;
}

/** Keys that no longer exist (§5.1 "Removed keys"); `settings.set` answers `settings.unknown_key`. */
export const REMOVED_SETTING_KEYS = {
  storeLocally: 'every conversation is stored locally; the row became Data folder',
  telemetry: 'no usage data is collected; crash upload is diagnostics.crashUpload.enabled',
  doNotDisturb: 'notifications.doNotDisturb',
  dndFrom: 'notifications.doNotDisturb',
  dndTo: 'notifications.doNotDisturb',
  badge: 'notifications.badge',
  'remote.escalateAfterMinutes': 'notifications.escalateAfterMinutes',
  'remote.idleSeconds': 'notifications.idleSeconds',
  'computer.stopHotkey': 'the shortcut stop-computer-use',
  'profile.timeZone': 'timezone',
  'remote.bind': 'remote.reach',
  'remote.tls': 'remote.reach',
  'remote.relay.enabled': 'remote.reach',
  'guardrails.limits.stepsPerRun': 'per agent (L10 max_steps_per_run)',
  'guardrails.limits.attendedWallMinutes': 'per agent (L10 max_run_minutes)',
} as const satisfies Record<string, string>;

/**
 * UI rows stored outside the registry (§5.1 "Stored elsewhere"): settings-index row id → owner.
 * Ids already used by `settings-index.ts` are kept (`gitProfiles`, `providersList`,
 * `integrationsList`); the others name the rows of the new sections (§5.2).
 */
export const SETTINGS_STORED_ELSEWHERE = {
  gitProfiles: 'L20 git_profiles',
  providersList: 'L04 (read-only view)',
  integrationsList: 'L16 (read-only view)',
  embeddingModel: 'L11 embedding spaces (memory.setEmbeddingModel)',
  allowUnsandboxed: 'L09 unsandboxed_targets (guardrails.setAllowUnsandboxed)',
  budgets: 'L09 budgets',
  guardrailRules: 'L09 rules',
  egressHosts: 'L09 egress hosts',
  runtimeDisclosures: 'L05 runtime_disclosures',
  vault: 'L03 vault',
  imageHosts: 'L03 image hosts',
  auditLog: 'L03 audit log',
  remoteDevices: 'L24 devices',
  hosts: 'L24b hosts',
  archivedAgents: 'L10 agents',
} as const satisfies Record<string, string>;
