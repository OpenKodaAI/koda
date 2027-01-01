import { SeriesChart } from './SeriesChart';
import type { CartesianChartProps } from './types';

export interface AreaChartProps extends CartesianChartProps {
  /** Stack each series on top of the previous one (the tooltip still shows each value). */
  stacked?: boolean;
}

/** Lines with gradient-filled areas, for volumes over time. */
export function AreaChart(props: AreaChartProps) {
  return <SeriesChart {...props} variant="area" />;
}
