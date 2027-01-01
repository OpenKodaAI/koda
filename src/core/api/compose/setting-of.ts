import { SETTINGS_REGISTRY, type SettingKey, type SettingValue } from '@koda/contracts/settings';
import { KodaError } from '../../kernel';
import type { Kernel } from './types';

/**
 * A setting as a module needs it at once: the stored value, or the default of the registry. The
 * table has a row only for what somebody changed (L26 §5.1), so a plain read of it is not enough.
 */
export function settingOf<K extends SettingKey>(
  k: Pick<Kernel, 'settings'>,
  key: K,
): SettingValue<K> {
  const { schema, default: preset } = SETTINGS_REGISTRY[key];
  const stored = schema.safeParse(k.settings.get(key));
  if (stored.success) return stored.data as SettingValue<K>;
  if ('value' in preset) return preset.value as SettingValue<K>;
  throw new KodaError('core.internal', { detail: `default ${key}` });
}
