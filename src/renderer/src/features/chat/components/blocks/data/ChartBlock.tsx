import { ChartArea, ChartColumn, ChartLine, ChartPie } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { brandColor } from '@/design-system/brands';
import {
  AreaChart,
  BarChart,
  ChartLegend,
  DonutChart,
  LineChart,
  formatShare,
  seriesColor,
  type ChartLegendItem,
  type ChartSeries,
} from '@/design-system/charts';
import { BlockCard, BlockCardHeader } from '../BlockCard';
import { BrandMark } from '../shared/BrandMark';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { chartTickFormatter, chartValueFormatter, seriesTotals } from './chart-format';

const icons = { line: ChartLine, bar: ChartColumn, area: ChartArea, donut: ChartPie } as const;

export interface ChartBlockProps {
  block: BlockOf<'chart'>;
}

/**
 * A filled design-system chart under the block header. Stacked charts and donuts put a list
 * legend beside the chart with each series' total and share; other charts use an inline legend.
 */
export function ChartBlock({ block }: ChartBlockProps) {
  const { t } = useBlocksT();
  const { i18n } = useTranslation();
  const Icon = icons[block.chart];
  const format = chartValueFormatter(block, i18n.language);
  const donut = block.chart === 'donut';

  // Donuts draw the first series against the labels; the rest draw each series over the labels.
  const series: (ChartSeries & { values: number[] })[] = donut
    ? (block.series[0]?.values ?? []).map((value, index) => ({
        name: block.labels[index] ?? '',
        values: [value],
      }))
    : block.series.map((item) => ({
        name: item.name,
        values: item.values,
        color: item.brand ? brandColor(item.brand) : undefined,
      }));
  const colored = series.map((item, index) => ({ ...item, color: seriesColor(item, index) }));
  const { totals, total } = seriesTotals(colored);
  const brands = block.series.map((item) => item.brand);

  const legend: ChartLegendItem[] = colored.map((item, index) => ({
    name: item.name,
    color: item.color,
    value: format(totals[index] ?? 0),
    share: formatShare(totals[index] ?? 0, total),
    icon: !donut && brands[index] ? <BrandMark brand={brands[index]} size={16} color /> : undefined,
  }));
  const side = donut || block.stacked;
  const shared = {
    series: colored,
    labels: block.labels,
    formatValue: format,
    formatTick: chartTickFormatter(block, i18n.language),
    label: block.title,
    totalLabel: t('chart.total'),
    height: 200,
  };

  return (
    <BlockCard>
      <BlockCardHeader icon={<Icon />} title={block.title} />
      {block.description ? (
        <p className="truncate px-4 pl-10 text-xs text-fg-muted">{block.description}</p>
      ) : null}
      <div className="@container p-4 pt-3">
        {side ? (
          // The legend goes under the chart where there is no room for both.
          <div className="flex flex-col items-center gap-4 @md:flex-row @md:gap-6">
            <div className="flex w-full min-w-0 justify-center @md:flex-1">
              {donut ? (
                <DonutChart
                  size={168}
                  label={block.title}
                  formatValue={format}
                  segments={colored.map((item) => ({
                    label: item.name,
                    value: item.values[0] ?? 0,
                    color: item.color,
                  }))}
                  center={
                    <span className="flex flex-col items-center">
                      <span className="text-base font-semibold text-fg tabular">
                        {format(total)}
                      </span>
                      <span className="text-2xs text-fg-muted">{t('chart.total')}</span>
                    </span>
                  }
                />
              ) : block.chart === 'area' ? (
                <AreaChart {...shared} stacked className="w-full" />
              ) : (
                <BarChart {...shared} stacked className="w-full" />
              )}
            </div>
            <ChartLegend layout="list" items={legend} className="w-full shrink-0 @md:w-44" />
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <ChartLegend items={legend.map(({ value: _v, share: _s, ...item }) => item)} />
            {block.chart === 'line' ? <LineChart {...shared} /> : null}
            {block.chart === 'bar' ? <BarChart {...shared} /> : null}
            {block.chart === 'area' ? <AreaChart {...shared} /> : null}
          </div>
        )}
      </div>
    </BlockCard>
  );
}
