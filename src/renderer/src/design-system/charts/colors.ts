import { chartSeries } from '@/design-system/tokens';
import type { ChartSeries } from './types';

/** Color for the series at `index`: its own, neutral for the first when monochrome, else the palette. */
export function seriesColor(series: ChartSeries, index: number, monochrome = false): string {
  if (series.color) return series.color;
  if (monochrome && index === 0) return 'var(--fg)';
  return chartSeries[(monochrome ? index - 1 : index) % chartSeries.length]!;
}

export const defaultFormat = (value: number): string =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 });

/** `part` as a share of `total`, e.g. "36%"; empty when the total is zero. */
export function formatShare(part: number, total: number): string {
  return total > 0 ? percent.format(Math.max(0, part) / total) : '';
}
