/** One named series of values, aligned with the chart's labels. */
export interface ChartSeries {
  name: string;
  /** `null` is an unknown amount: it draws nothing and the tooltip says "—", never zero. */
  values: (number | null)[];
  /** Any CSS color, e.g. a provider's brand colour; defaults to the categorical palette. */
  color?: string;
}

/** Props shared by the cartesian charts (line, area, bar). */
export interface CartesianChartProps {
  series: ChartSeries[];
  /** X-axis labels, one per value index. */
  labels: string[];
  /** Total height in px including axes. Width follows the container. */
  height?: number;
  formatValue?: (value: number) => string;
  /** Y-axis labels only, when they should be shorter than tooltip values ("$50", not "$50.00"). */
  formatTick?: (value: number) => string;
  /** Approximate number of horizontal grid lines. */
  yTicks?: number;
  /** Draw the first series in the neutral foreground color. */
  monochrome?: boolean;
  /** Stacked charts: adds a total row with this name to the tooltip (pass a translated word). */
  totalLabel?: string;
  /** Accessible summary of what the chart shows. */
  label?: string;
  className?: string;
}
