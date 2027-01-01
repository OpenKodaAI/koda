import { useTranslation } from 'react-i18next';
import { Sparkline } from '@/design-system/charts';
import { Meter } from '@/design-system/primitives';
import type { ProviderLimits } from '@/services';
import { formatDuration } from '@/shared/lib/format';
import { usePreferences, useDates } from '@/shared/preferences';
import { useFormatters } from '../lib/use-formatters';

export interface LimitWindowProps {
  window: ProviderLimits['windows'][number];
  /** How much of each past period was used, oldest first. */
  history: number[];
}

/** One limit: how full it is, when it starts again, and its last periods. */
export function LimitWindow({ window, history }: LimitWindowProps) {
  const { t } = useTranslation('reports');
  const dates = useDates();
  const f = useFormatters();
  const display = usePreferences((s) => s.usageDisplay);
  const { used } = window;
  const notes = [
    window.resetsInSeconds === null
      ? undefined
      : t('limits.resets', { time: formatDuration(window.resetsInSeconds) }),
    window.stale && window.observedAt
      ? t('limits.asOf', { time: dates.relative(window.observedAt, new Date()) })
      : undefined,
  ].filter(Boolean);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-fg">{window.label}</span>
        <span className="text-sm text-fg-muted tabular">
          {used === null
            ? t('limits.notReported')
            : t(`limits.${display}`, { value: f.percent(display === 'used' ? used : 1 - used) })}
        </span>
      </div>
      {history.length > 1 ? (
        <Sparkline
          values={history}
          width={64}
          height={20}
          className="row-span-2"
          label={t('limits.history', { count: history.length })}
        />
      ) : (
        <span aria-hidden className="row-span-2 w-16" />
      )}
      {used === null ? null : (
        <Meter
          value={used}
          size="md"
          aria-label={window.label}
          valueText={t('limits.used', { value: f.percent(used) })}
        />
      )}
      {notes.length > 0 ? (
        <span className="col-start-1 text-xs text-fg-muted tabular">{notes.join(' · ')}</span>
      ) : null}
    </div>
  );
}
