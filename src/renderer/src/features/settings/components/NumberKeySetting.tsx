import { useTranslation } from 'react-i18next';
import { type useSettingValues } from '../lib/use-setting-values';
import { NumberSetting } from './NumberSetting';

export interface NumberKey {
  /** Row id. */
  id: string;
  /** Key of the settings registry (L26 §5.1). */
  key: string;
  min: number;
  max: number;
  /** Suffix of `units.<unit>`. */
  unit: 'retries' | 'seconds' | 'hours' | 'days';
}

/** The row of one whole number of the registry. */
export function NumberKeySetting({
  row,
  settings,
  disabled = false,
}: {
  row: NumberKey;
  settings: ReturnType<typeof useSettingValues>;
  disabled?: boolean;
}) {
  const { t } = useTranslation('settings');
  const value = settings.number(row.key);
  return (
    <NumberSetting
      id={row.id}
      value={value}
      min={row.min}
      max={row.max}
      unit={t(`units.${row.unit}`, { count: value ?? 0 })}
      disabled={disabled}
      onSave={(next) => settings.write(row.id, row.key, next)}
    />
  );
}
