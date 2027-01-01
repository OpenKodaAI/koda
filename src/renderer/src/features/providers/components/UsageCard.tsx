import { useTranslation } from 'react-i18next';
import { knownWindows } from '@/shared/models';
import type { Provider } from '@/domain';
import {
  Card,
  CardBody,
  CardDescription,
  CardHeader,
  CardTitle,
  Meter,
} from '@/design-system/primitives';
import { formatDuration, formatPercent } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { useUsageLabel } from '../lib/use-usage-label';

export interface UsageCardProps {
  provider: Provider;
}

/** Each reported usage window as a meter with its reset time. */
export function UsageCard({ provider }: UsageCardProps) {
  const { t } = useTranslation('providers');
  const dates = useDates();
  const usageLabel = useUsageLabel();
  const windows = knownWindows(provider.usage);
  if (windows.length === 0)
    return provider.auth === 'subscription' && provider.usageState === 'unknown' ? (
      <p className="text-sm text-fg-muted">{t('runtime.usageUnknown')}</p>
    ) : null;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-0.5">
          <CardTitle>{t('usage.title')}</CardTitle>
          <CardDescription>{t('usage.reportedBy', { name: provider.name })}</CardDescription>
        </div>
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        {windows.map((window) => (
          <div key={window.id} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium">{usageLabel(window)}</span>
              <span className="text-xs text-fg-muted tabular">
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
      </CardBody>
    </Card>
  );
}
