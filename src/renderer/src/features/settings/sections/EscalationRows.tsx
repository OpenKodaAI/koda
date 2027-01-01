import { useTranslation } from 'react-i18next';
import { Select } from '@/design-system/primitives';
import { NumberSetting } from '../components/NumberSetting';
import { QueryNotice } from '../components/QueryNotice';
import { SettingRow } from '../components/SettingRow';
import { useSettingValues } from '../lib/use-setting-values';

const KEY = 'notifications.escalateAfterMinutes';
const NEVER = 'never';
const MINUTES = [0, 1, 3, 5, 10, 15, 30, 60];

/** When a paired device hears of what needs you (L25 §5.11). `null` is "never" (R41). */
export function EscalationRows() {
  const { t } = useTranslation('settings');
  const { query, values, number, write } = useSettingValues();
  if (query.status !== 'ready' || !values) return <QueryNotice query={query} />;
  const value = values[KEY];
  const known = value === null || typeof value === 'number';
  const minutes =
    typeof value === 'number' && !MINUTES.includes(value)
      ? [...MINUTES, value].sort((a, b) => a - b)
      : MINUTES;
  return (
    <>
      <SettingRow id="escalateAfterMinutes">
        {known ? (
          <Select
            size="md"
            className="w-44"
            value={value === null ? NEVER : String(value)}
            onValueChange={(next) =>
              void write('escalateAfterMinutes', KEY, next === NEVER ? null : Number(next))
            }
            options={[
              { value: NEVER, label: t('options.escalateNever') },
              ...minutes.map((count) => ({
                value: String(count),
                label:
                  count === 0 ? t('options.escalateNow') : t('options.escalateAfter', { count }),
              })),
            ]}
            aria-label={t('rows.escalateAfterMinutes.label')}
          />
        ) : (
          <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>
        )}
      </SettingRow>
      <NumberSetting
        id="idleSeconds"
        value={number('notifications.idleSeconds')}
        min={15}
        max={600}
        unit={t('units.seconds', { count: number('notifications.idleSeconds') ?? 0 })}
        onSave={(next) => write('idleSeconds', 'notifications.idleSeconds', next)}
      />
    </>
  );
}
