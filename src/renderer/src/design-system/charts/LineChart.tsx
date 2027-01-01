import { SeriesChart } from './SeriesChart';
import type { CartesianChartProps } from './types';

export interface LineChartProps extends CartesianChartProps {
  /** Tint the area under each line faintly. */
  fill?: boolean;
}

/** Smooth lines over time. Draws in on mount; hover shows a crosshair and every series' value. */
export function LineChart(props: LineChartProps) {
  return <SeriesChart {...props} variant="line" />;
}
