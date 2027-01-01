import type { Locale } from '@koda/contracts/entities/settings';
import type { SettingsAll } from '@koda/contracts/rpc/settings';
import {
  SETTINGS_REGISTRY,
  SETTINGS_REGISTRY_VERSION,
  SETTING_KEYS,
  resolveDefault,
  type DefaultEnv,
  type SettingKey,
  type SettingValue,
} from '@koda/contracts/settings';
import type { SettingsStore } from './store';

/**
 * Reading values (L26 §5.1): a row validated by the key's schema, else the registry default on
 * this machine. A row that no longer passes its schema (edited by hand, older build) reads as the
 * default; it is replaced at the next write.
 */

/** What the Core knows about the machine, once per boot (`DefaultEnv` without the caller's locale). */
export type EnvBase = Omit<DefaultEnv, 'locale'>;

/** The parsed row value, or `undefined` when there is no valid row. */
export function storedValue(key: SettingKey, raw: unknown): unknown {
  if (raw === undefined) return undefined;
  const parsed = SETTINGS_REGISTRY[key].schema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function rawRow(store: SettingsStore, key: SettingKey, owner: string): unknown {
  return SETTINGS_REGISTRY[key].scope === 'workspace'
    ? store.workspace(key)
    : store.device(owner, key);
}

/** The effective `locale` of a device owner (for the `timeFormat` default). */
export function ownerLocale(store: SettingsStore, base: EnvBase, owner: string): Locale {
  const stored = storedValue('locale', store.device(owner, 'locale'));
  return (stored as Locale | undefined) ?? resolveDefault('locale', { ...base, locale: 'en' });
}

export function defaultOf<K extends SettingKey>(
  store: SettingsStore,
  base: EnvBase,
  key: K,
  owner: string,
): SettingValue<K> {
  return resolveDefault(key, { ...base, locale: ownerLocale(store, base, owner) });
}

export function readValue<K extends SettingKey>(
  store: SettingsStore,
  base: EnvBase,
  key: K,
  owner: string,
): SettingValue<K> {
  const stored = storedValue(key, rawRow(store, key, owner));
  return stored === undefined ? defaultOf(store, base, key, owner) : (stored as SettingValue<K>);
}

/** `settings.all` for a device owner: every workspace key and the owner's device keys. */
export function allSettings(store: SettingsStore, base: EnvBase, owner: string): SettingsAll {
  const env: DefaultEnv = { ...base, locale: ownerLocale(store, base, owner) };
  const workspaceRows = store.workspaceAll();
  const deviceRows = store.deviceAll(owner);
  const workspace: Record<string, unknown> = {};
  const device: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const isWorkspace = SETTINGS_REGISTRY[key].scope === 'workspace';
    const raw = isWorkspace ? workspaceRows.get(key) : deviceRows.get(key);
    const value = storedValue(key, raw) ?? resolveDefault(key, env);
    (isWorkspace ? workspace : device)[key] = value;
  }
  // The registry decides both records' shapes; the router's output schema checks them.
  return {
    workspace: workspace as SettingsAll['workspace'],
    device: device as SettingsAll['device'],
    registryVersion: SETTINGS_REGISTRY_VERSION,
  };
}
