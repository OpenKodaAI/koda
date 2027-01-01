import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Combobox, Field, Input, SegmentedControl, Select } from '@/design-system/primitives';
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
import { MissedFields } from './MissedFields';
import { ScheduleSentence } from './ScheduleSentence';

export interface ScheduleFieldsProps {
  value: AutomationDraft['schedule'];
  onChange: (schedule: AutomationDraft['schedule']) => void;
}

const minuteSlots = (current: number) =>
  [...new Set([0, 5, 10, 15, 20, 30, 45, current])].sort((a, b) => a - b);
const pad = (n: number) => String(n).padStart(2, '0');

/** Preset, time, days and time zone, the sentence echo with the Core's next times, missed runs. */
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

  const cron = value.preset === 'cron';
  const hourly = value.preset === 'hourly';
  const editableDays = value.preset === 'weekly' || value.preset === 'custom';

  return (
    <>
      <SegmentedControl<SchedulePreset>
        aria-label={t('form.preset')}
        size="sm"
        value={value.preset}
        onValueChange={setPreset}
        options={schedulePresets.map((preset) => ({
          value: preset,
          label: t(`presets.${preset}`),
        }))}
        className="self-start"
      />
      <div className="grid grid-cols-[minmax(0,120px)_minmax(0,1fr)] gap-3">
        {cron ? (
          <Field label={t('form.cron')} htmlFor={`${id}-cron`}>
            <Input
              id={`${id}-cron`}
              value={value.cron}
              onChange={(event) => set({ cron: event.target.value })}
              className="font-mono"
              spellCheck={false}
            />
          </Field>
        ) : hourly ? (
          <Field label={t('form.minute')} htmlFor={`${id}-minute`}>
            <Select
              id={`${id}-minute`}
              value={String(value.minute)}
              onValueChange={(minute) => set({ minute: Number(minute) })}
              options={minuteSlots(value.minute).map((minute) => ({
                value: String(minute),
                label: `:${pad(minute)}`,
              }))}
            />
          </Field>
        ) : (
          <Field label={t('form.time')} htmlFor={`${id}-time`}>
            <Select
              id={`${id}-time`}
              value={String(value.hour * 60 + value.minute)}
              onValueChange={(minutes) =>
                set({ hour: Math.floor(Number(minutes) / 60), minute: Number(minutes) % 60 })
              }
              options={timeSlots(value.hour * 60 + value.minute).map((minutes) => ({
                value: String(minutes),
                label: formatClock(Math.floor(minutes / 60), minutes % 60, dates),
              }))}
            />
          </Field>
        )}
        <Field label={t('form.timezone')} htmlFor={`${id}-zone`}>
          <Combobox
            id={`${id}-zone`}
            value={value.timezone}
            onValueChange={(timezone) => set({ timezone })}
            searchPlaceholder={t('form.search')}
            emptyText={t('form.noMatch')}
            options={timezones(value.timezone).map((zone) => ({
              value: zone,
              label: timezoneCity(zone),
              description: zone,
            }))}
          />
        </Field>
      </div>
      {editableDays ? (
        <Field label={t('form.days')} htmlFor={`${id}-days`}>
          <DayChips
            id={`${id}-days`}
            value={activeDays(value)}
            single={value.preset === 'weekly'}
            onChange={(days) => set({ days })}
          />
        </Field>
      ) : null}
      <ScheduleSentence spec={value} />
      <MissedFields value={value} onChange={(patch) => set(patch)} />
    </>
  );
}
