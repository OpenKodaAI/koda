import { useTranslation } from 'react-i18next';
import { useQuery } from '@/services';
import { cn } from '@/shared/lib/cn';
import { useDates } from '@/shared/preferences';
import { describeSchedule, toCron, type ScheduleSpec } from '../lib/schedule';

export interface ScheduleSentenceProps {
  spec: ScheduleSpec;
}

/** Live echo of the schedule in plain words, and the next times as the Core reads it (§3.1). */
export function ScheduleSentence({ spec }: ScheduleSentenceProps) {
  const { t } = useTranslation('automations');
  const dates = useDates();
  const sentence = describeSchedule(spec, t, dates);
  const { data } = useQuery('automations.previewSchedule', {
    cron: toCron(spec),
    tz: spec.timezone,
    count: 3,
  });
  const there = dates.in(spec.timezone);
  const noDays = spec.preset === 'custom' && spec.days.length === 0;
  // The controls already read as this sentence; only an expression needs it written out.
  const spoken = spec.preset !== 'cron' && !noDays;
  return (
    <div className="flex flex-col gap-3">
      <p aria-live="polite" className={spoken ? 'sr-only' : 'text-sm text-fg-muted'}>
        {sentence}
      </p>
      {!data || noDays ? null : !data.valid || data.next.length === 0 ? (
        <p aria-live="polite" className="text-sm text-warning">
          {t(data.valid ? 'form.cronNever' : 'form.cronInvalid')}
        </p>
      ) : (
        <ol aria-label={t('upcoming.title')} className="flex">
          {data.next.map((at, index) => (
            <li
              key={at}
              className="relative flex min-w-0 flex-1 flex-col gap-1.5 text-xs text-fg-muted tabular before:absolute before:top-[3.5px] before:right-1 before:left-4 before:h-px before:bg-line-strong"
            >
              <span
                aria-hidden
                className={cn(
                  'size-2 rounded-full border-2',
                  index === 0 ? 'border-fg bg-fg' : 'border-line-strong',
                )}
              />
              <span className={cn('pr-2', index === 0 && 'text-fg')}>
                {there.day(at, { weekday: 'short', time: true })}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
