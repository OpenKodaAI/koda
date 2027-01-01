import { useTranslation } from 'react-i18next';
import { Select } from '@/design-system/primitives';
import { useSettingsStore } from '../lib/settings-store';
import { useSave } from '../lib/use-save';

const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);
const MARKS = [0, 6, 12, 18, 24];

/** Whether an hour is inside the quiet ones; they may cross midnight, and equal ends are all day. */
export function isQuiet(hour: number, start: number, end: number): boolean {
  if (start === end) return true;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** The hours without notifications, on a line of the day. */
export function QuietHours() {
  const { t } = useTranslation('settings');
  const save = useSave();
  const from = useSettingsStore((s) => s.dndFrom);
  const to = useSettingsStore((s) => s.dndTo);
  const start = Number.parseInt(from, 10);
  const end = Number.parseInt(to, 10);
  const options = HOURS.map((value) => ({ value, label: value }));
  return (
    <div className="flex flex-col gap-3">
      <div aria-hidden className="flex flex-col gap-1">
        <div className="flex h-2 gap-px overflow-hidden rounded-full">
          {HOURS.map((hour, index) => (
            <span
              key={hour}
              className={isQuiet(index, start, end) ? 'flex-1 bg-accent' : 'flex-1 bg-inset'}
            />
          ))}
        </div>
        <div className="flex justify-between text-2xs text-fg-muted tabular">
          {MARKS.map((hour) => (
            <span key={hour}>{t('options.hour', { hour })}</span>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span>{t('options.dndFrom')}</span>
        <Select
          size="md"
          className="w-24"
          value={from}
          onValueChange={(dndFrom) => save.settings('doNotDisturb', { dndFrom })}
          options={options}
          aria-label={t('options.dndFrom')}
        />
        <span>{t('options.dndTo')}</span>
        <Select
          size="md"
          className="w-24"
          value={to}
          onValueChange={(dndTo) => save.settings('doNotDisturb', { dndTo })}
          options={options}
          aria-label={t('options.dndTo')}
        />
        <span className="ml-1">{t(from === to ? 'options.dndAllDay' : 'options.dndHint')}</span>
      </div>
    </div>
  );
}
