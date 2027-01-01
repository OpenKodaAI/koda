import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { AreaChart, ChartLegend } from '@/design-system/charts';
import { ReportSection } from '../components/ReportSection';
import type { UsageReport } from '@/services';
import { MetricControl } from '../components/MetricControl';
import { usageSeries } from '../lib/chart-series';
import { moneyOf, pointLabel } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { useFormatters } from '../lib/use-formatters';

export interface UsageChartCardProps {
  report: UsageReport;
  animationKey: string;
}

/** The main chart: stacked token kinds, one kind of money, or requests, over the range. */
export function UsageChartCard({ report, animationKey }: UsageChartCardProps) {
  const { t } = useTranslation('reports');
  const dates = useDates();
  const f = useFormatters();
  const metric = useReportsStore((s) => s.metric);
  const series = usageSeries(report.series, metric, t);
  const { totals } = report;
  const total =
    metric === 'tokens' || metric === 'requests'
      ? f.count(totals[metric])
      : f.money(moneyOf(totals, metric), totals);

  return (
    <ReportSection
      title={t('usage.title')}
      detail={t(`usage.total.${metric}`, { value: total })}
      actions={
        <div className="flex max-w-full min-w-0 items-center gap-4">
          <ChartLegend
            items={series.map((s) => ({ name: s.name, color: s.color }))}
            className="hidden lg:flex"
          />
          <MetricControl />
        </div>
      }
    >
      <AreaChart
        key={`${animationKey}-${metric}`}
        series={series}
        labels={report.series.map((p) => pointLabel(p.date, report.range, dates))}
        height={280}
        stacked
        formatValue={f.metric(metric)}
        formatTick={metric === 'billed' || metric === 'equivalent' ? f.costTick : undefined}
        label={t('usage.title')}
      />
    </ReportSection>
  );
}
