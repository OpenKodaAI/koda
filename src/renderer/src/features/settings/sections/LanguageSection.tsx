import { useTranslation } from 'react-i18next';
import type { Locale } from '@/domain';
import { SegmentedControl, Select } from '@/design-system/primitives';
import { createDates, zoneOfThisComputer } from '@/shared/lib/dates';
import { usePreferences, type AppPreferences } from '@/shared/preferences';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useSave } from '../lib/use-save';

const DATE_FORMATS: AppPreferences['dateFormat'][] = ['auto', 'dmy', 'mdy', 'ymd'];
const ZONES = [
  'auto',
  'America/Sao_Paulo',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/Lisbon',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
];
/** A fixed sample keeps the examples stable. */
const SAMPLE = '2026-12-24T15:30:00Z';

export function LanguageSection() {
  const { t, i18n } = useTranslation('settings');
  const save = useSave();
  const s = usePreferences();
  const sample = { locale: i18n.language, timezone: 'UTC' };

  return (
    <>
      <SettingGroup untitled id="language">
        <SettingRow id="language">
          <Select<Locale>
            className="w-52"
            value={s.locale}
            onValueChange={(value) => save.preferences('language', { locale: value })}
            options={[
              { value: 'en', label: 'English' },
              { value: 'pt-BR', label: 'Português (Brasil)' },
            ]}
            aria-label={t('rows.language.label')}
          />
        </SettingRow>
        <SettingRow id="dateFormat">
          <Select<AppPreferences['dateFormat']>
            className="w-52"
            value={s.dateFormat}
            onValueChange={(dateFormat) => save.preferences('dateFormat', { dateFormat })}
            options={DATE_FORMATS.map((value) => ({
              value,
              label: createDates({ ...sample, dateFormat: value }).date(SAMPLE),
              description: t(`options.dateFormat.${value}`),
            }))}
            aria-label={t('rows.dateFormat.label')}
          />
        </SettingRow>
        <SettingRow id="timeFormat">
          <SegmentedControl<AppPreferences['timeFormat']>
            value={s.timeFormat}
            onValueChange={(timeFormat) => save.preferences('timeFormat', { timeFormat })}
            options={(['12h', '24h'] as const).map((value) => ({
              value,
              label: createDates({ ...sample, timeFormat: value }).time(SAMPLE),
            }))}
            aria-label={t('rows.timeFormat.label')}
          />
        </SettingRow>
        <SettingRow id="timezone">
          <Select
            className="w-52"
            value={s.timezone}
            onValueChange={(timezone) => save.preferences('timezone', { timezone })}
            options={ZONES.map((zone) => ({
              value: zone,
              label:
                zone === 'auto'
                  ? t('options.timezoneAuto', {
                      zone: zoneOfThisComputer(),
                    })
                  : zone.replace('_', ' ').split('/')[1]!,
              description: zone === 'auto' ? undefined : zone,
            }))}
            aria-label={t('rows.timezone.label')}
          />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
