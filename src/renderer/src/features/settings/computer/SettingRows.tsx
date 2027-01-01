import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NumberSetting } from '../components/NumberSetting';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import type { useSettingValues } from '../lib/use-setting-values';

export type ComputerSettings = ReturnType<typeof useSettingValues>;

/** An on or off value of the registry. */
export function BooleanRow({
  id,
  name,
  settings,
  badge,
  below,
}: {
  id: string;
  name: string;
  settings: ComputerSettings;
  badge?: ReactNode;
  below?: ReactNode;
}) {
  const { t } = useTranslation('settings');
  const value = settings.values?.[name];
  return (
    <SettingRow id={id} below={below}>
      {badge}
      {typeof value === 'boolean' ? (
        <SettingSwitch
          rowId={id}
          checked={value}
          onCheckedChange={(next) => void settings.write(id, name, next)}
        />
      ) : (
        <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>
      )}
    </SettingRow>
  );
}

/** A number of the registry with its limits (L26 §5.1). */
export function NumberRow({
  id,
  name,
  min,
  max,
  unit,
  settings,
}: {
  id: string;
  name: string;
  min: number;
  max: number;
  unit: 'minutes' | 'days' | 'actions' | 'milliseconds';
  settings: ComputerSettings;
}) {
  const { t } = useTranslation('settings');
  const value = settings.number(name);
  return (
    <NumberSetting
      id={id}
      value={value}
      min={min}
      max={max}
      unit={t(`units.${unit}`, { count: value ?? 0 })}
      onSave={(next) => settings.write(id, name, next)}
    />
  );
}
