import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Combobox, Input, Select } from '@/design-system/primitives';
import {
  activeDays,
  formatClock,
  schedulePresets,
  timeSlots,
  timezoneCity,
  timezones,
  toCron,
  type SchedulePreset,
} from '../lib/schedule';
import type { AutomationDraft } from '../lib/draft';
import { DayChips } from './DayChips';
import { ScheduleSentence } from './ScheduleSentence';

export interface ScheduleFieldsProps {
  value: AutomationDraft['schedule'];
  onChange: (schedule: AutomationDraft['schedule']) => void;
}

const minuteSlots = (current: number) =>
  [...new Set([0, 5, 10, 15, 20, 30, 45, current])].sort((a, b) => a - b);
const pad = (n: number) => String(n).padStart(2, '0');

/** One line that reads as a sentence (how often, at what time, where), then the next times. */
export function ScheduleFields({ value, onChange }: ScheduleFieldsProps) {
  const { t } = useTranslation('automations');
  const dates = useDates();
  const id = useId();
  const set = (patch: Partial<AutomationDraft['schedule']>) => onChange({ ...value, ...patch });

  const setPreset = (preset: SchedulePreset) => {
    if (preset === 'weekly') set({ preset, days: [value.days[0] ?? 1] });
    else if (preset === 'custom') set({ preset, days: activeDays(value) });
    else if (preset === 'cron') set({ preset, cron: toCron(value) });
    else set({ preset });
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={t('form.preset')}
          value={value.preset}
          onValueChange={(preset) => setPreset(preset as SchedulePreset)}
          options={schedulePresets.map((preset) => ({
            value: preset,
            label: t(`presets.${preset}`),
          }))}
          className="w-auto"
        />
        {value.preset === 'cron' ? (
          <Input
            aria-label={t('form.cron')}
            value={value.cron}
            onChange={(event) => set({ cron: event.target.value })}
            containerClassName="w-36"
            className="font-mono"
            spellCheck={false}
          />
        ) : value.preset === 'hourly' ? (
          <Select
            aria-label={t('form.minute')}
            value={String(value.minute)}
            onValueChange={(minute) => set({ minute: Number(minute) })}
            options={minuteSlots(value.minute).map((minute) => ({
              value: String(minute),
              label: `:${pad(minute)}`,
            }))}
            className="w-auto tabular"
          />
        ) : (
          <Select
            aria-label={t('form.time')}
            value={String(value.hour * 60 + value.minute)}
            onValueChange={(minutes) =>
              set({ hour: Math.floor(Number(minutes) / 60), minute: Number(minutes) % 60 })
            }
            options={timeSlots(value.hour * 60 + value.minute).map((minutes) => ({
              value: String(minutes),
              label: formatClock(Math.floor(minutes / 60), minutes % 60, dates),
            }))}
            className="w-auto tabular"
          />
        )}
        <Combobox
          variant="plain"
          aria-label={t('form.timezone')}
          value={value.timezone}
          onValueChange={(timezone) => set({ timezone })}
          searchPlaceholder={t('form.search')}
          emptyText={t('form.noMatch')}
          options={timezones(value.timezone).map((zone) => ({
            value: zone,
            label: timezoneCity(zone),
            description: zone,
          }))}
          className="text-fg-muted"
        />
      </div>
      {value.preset === 'weekly' || value.preset === 'custom' ? (
        <DayChips
          id={`${id}-days`}
          label={t('form.days')}
          value={activeDays(value)}
          single={value.preset === 'weekly'}
          onChange={(days) => set({ days })}
        />
      ) : null}
      <ScheduleSentence spec={value} />
    </>
  );
}
