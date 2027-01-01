import { useTranslation } from 'react-i18next';
import { Meter } from '@/design-system/primitives';
import { useUsageLabel } from '@/features/providers';
import { cn } from '@/shared/lib/cn';
import { formatPercent } from '@/shared/lib/format';
import { usePreferences } from '@/shared/preferences';
import { CRITICAL_AT, displayRatio, usageTone, WARN_AT, type KnownLimit } from '../lib/usage';
import { resetText } from './UsageChip';

export interface UsageWindowRowProps {
  window: KnownLimit;
  now: number;
}

/** One limit in the usage popover: what is used, when it starts again, and its meter. */
export function UsageWindowRow({ window, now }: UsageWindowRowProps) {
  const { t } = useTranslation('statusbar');
  const usageLabel = useUsageLabel();
  const mode = usePreferences((state) => state.usageDisplay);
  const tone = usageTone(window.used);
  const reset = resetText(window, now);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-medium text-fg">{usageLabel(window)}</span>
        <span
          className={cn(
            'tabular',
            tone === 'danger' && 'text-danger',
            tone === 'warning' && 'font-medium text-warning light:text-fg',
            tone === 'neutral' && 'text-fg-secondary',
          )}
        >
          {t(mode === 'used' ? 'usage.used' : 'usage.left', {
            percent: formatPercent(displayRatio(window.used, mode)),
          })}
        </span>
        {reset ? (
          <span className="ml-auto text-fg-muted tabular">
            {t('usage.resetsIn', { time: reset })}
          </span>
        ) : null}
      </div>
      <Meter
        value={window.used}
        warnAt={WARN_AT}
        criticalAt={CRITICAL_AT}
        size="md"
        aria-label={usageLabel(window)}
        valueText={formatPercent(window.used)}
      />
    </div>
  );
}
