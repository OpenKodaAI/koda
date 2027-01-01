import { useTranslation } from 'react-i18next';
import { knownWindows } from '@/shared/models';
import type { Provider } from '@/domain';
import { InfoTip, Meter } from '@/design-system/primitives';
import { formatDuration, formatPercent } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { useUsageLabel } from '../lib/use-usage-label';
import { SectionTitle } from './SectionTitle';

export interface UsageSectionProps {
  provider: Provider;
}

/** Each reported usage window as a meter with its reset time. */
export function UsageSection({ provider }: UsageSectionProps) {
  const { t } = useTranslation('providers');
  const dates = useDates();
  const usageLabel = useUsageLabel();
  const windows = knownWindows(provider.usage);
  if (windows.length === 0)
    return provider.auth === 'subscription' && provider.usageState === 'unknown' ? (
      <p className="text-sm text-fg-muted">{t('runtime.usageUnknown')}</p>
    ) : null;

  return (
    <section aria-labelledby="provider-usage" className="flex flex-col gap-3" data-tip-host>
      <SectionTitle id="provider-usage">
        <span className="group/tip flex items-center gap-1.5">
          {t('usage.title')}
          <InfoTip>{t('usage.reportedBy', { name: provider.name })}</InfoTip>
        </span>
      </SectionTitle>
      <div className="flex flex-col gap-5">
        {windows.map((window) => (
          <div key={window.id} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-base text-fg">{usageLabel(window)}</span>
              <span className="text-sm text-fg-muted tabular">
                {t('usage.used', { percent: formatPercent(window.used) })}
                <span className="mx-1.5 text-fg-faint">·</span>
                {t('usage.resetsIn', { time: formatDuration(window.resetsInSeconds) })}
              </span>
            </div>
            {window.stale && (
              <p className="text-xs text-fg-muted">
                {window.observedAt
                  ? t('runtime.staleAt', {
                      time: dates.dateTime(window.observedAt),
                    })
                  : t('runtime.stale')}
              </p>
            )}
            <Meter
              size="md"
              value={window.used}
              aria-label={usageLabel(window)}
              valueText={formatPercent(window.used)}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
