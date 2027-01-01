import type { BlockOf } from '../types';
import { formatCost, formatCostTick, formatTokens } from '@/shared/lib/format';

type Chart = Pick<BlockOf<'chart'>, 'format' | 'unit'>;

/** Formats a chart value by the block's `format` and `unit`. */
export function chartValueFormatter(chart: Chart, locale = 'en'): (value: number) => string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const unit = chart.unit ?? '';
  switch (chart.format) {
    case 'percent':
      return (value) => `${number.format(value)}%`;
    case 'currency':
      return (value) => formatCost(value, locale);
    case 'tokens':
      return (value) => formatTokens(value, locale);
    default:
      return (value) => `${number.format(value)}${unit}`;
  }
}

/** Shorter y-axis labels for money charts; other formats reuse the value formatter. */
export function chartTickFormatter(
  chart: Chart,
  locale = 'en',
): ((value: number) => string) | undefined {
  return chart.format === 'currency' ? (value) => formatCostTick(value, locale) : undefined;
}

/** Sum of each series (for legends) and of everything (for shares). */
export function seriesTotals(series: { values: number[] }[]): { totals: number[]; total: number } {
  const totals = series.map((s) => s.values.reduce((sum, value) => sum + value, 0));
  return { totals, total: totals.reduce((sum, value) => sum + value, 0) };
}
