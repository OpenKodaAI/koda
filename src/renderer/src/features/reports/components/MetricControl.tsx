import { useTranslation } from 'react-i18next';
import { SegmentedControl } from '@/design-system/primitives';
import { USAGE_METRICS, type UsageMetric } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';

/** Tokens, billed money, the API price of subscription work, or requests. */
export function MetricControl() {
  const { t } = useTranslation('reports');
  const metric = useReportsStore((s) => s.metric);
  const setMetric = useReportsStore((s) => s.setMetric);
  return (
    <SegmentedControl<UsageMetric>
      size="sm"
      value={metric}
      onValueChange={setMetric}
      options={USAGE_METRICS.map((value) => ({ value, label: t(`usage.metric.${value}`) }))}
      aria-label={t('usage.metric.label')}
    />
  );
}
