import { useTranslation } from 'react-i18next';
import { BarChart, ChartLegend, seriesColor } from '@/design-system/charts';

export interface ChartViewProps {
  name: string;
  labels: string[];
  series: { name: string; values: number[] }[];
}

/** A filled stacked bar chart with its legend. */
export function ChartView({ name, labels, series }: ChartViewProps) {
  const { i18n } = useTranslation();
  const format = (value: number) => new Intl.NumberFormat(i18n.language).format(value);
  const totals = series.map((item) => item.values.reduce((sum, value) => sum + value, 0));
  const grand = totals.reduce((sum, value) => sum + value, 0);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-inset p-8">
      <div className="flex w-full max-w-4xl flex-col gap-6 rounded-lg border border-line bg-surface p-6 md:flex-row">
        <div className="min-w-0 flex-1">
          <BarChart
            stacked
            series={series}
            labels={labels}
            height={320}
            label={name}
            formatValue={format}
          />
        </div>
        <ChartLegend
          layout="list"
          className="md:w-56"
          items={series.map((item, i) => ({
            name: item.name,
            color: seriesColor(item, i),
            value: format(totals[i] ?? 0),
            share: grand ? `${Math.round(((totals[i] ?? 0) / grand) * 100)}%` : undefined,
          }))}
        />
      </div>
    </div>
  );
}
