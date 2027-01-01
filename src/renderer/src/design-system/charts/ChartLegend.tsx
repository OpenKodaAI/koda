import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { seriesColor } from './colors';

export interface ChartLegendItem {
  name: string;
  color?: string;
  /** Optional trailing value, e.g. a total. */
  value?: string;
  /** Share of the whole, already formatted (e.g. "36%"). */
  share?: string;
  /** Second line in the `list` layout, e.g. "1.76M tokens". */
  detail?: string;
  /** Leading mark after the swatch, e.g. a provider logo. */
  icon?: ReactNode;
}

export interface ChartLegendProps {
  items: ChartLegendItem[];
  /** Match a chart drawn with `monochrome`. */
  monochrome?: boolean;
  /**
   * `inline` (default): one wrapping row of swatch + name (+ value).
   * `list`: one row per series with the value right-aligned and share/detail underneath.
   */
  layout?: 'inline' | 'list';
  className?: string;
}

/** Key for a chart: a swatch and name per series, optionally with its value and share. */
export function ChartLegend({ items, monochrome, layout = 'inline', className }: ChartLegendProps) {
  const swatch = (item: ChartLegendItem, index: number) => (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-xs"
      style={{ background: seriesColor({ ...item, values: [] }, index, monochrome) }}
    />
  );

  if (layout === 'list') {
    return (
      <ul className={cn('flex flex-col gap-3 text-sm', className)}>
        {items.map((item, index) => (
          <li key={item.name} className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              {swatch(item, index)}
              {item.icon ? (
                <span className="flex shrink-0 items-center [&_svg]:size-4">{item.icon}</span>
              ) : null}
              <span className="min-w-0 flex-1 truncate text-fg">{item.name}</span>
              {item.value ? (
                <span className="font-medium text-fg tabular">{item.value}</span>
              ) : null}
            </div>
            {item.share || item.detail ? (
              <p className="truncate pl-4 text-xs text-fg-muted tabular">
                {[item.share, item.detail].filter(Boolean).join(' · ')}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <ul className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs', className)}>
      {items.map((item, index) => (
        <li key={item.name} className="flex items-center gap-1.5">
          {swatch(item, index)}
          {item.icon ? (
            <span className="flex shrink-0 items-center [&_svg]:size-3.5">{item.icon}</span>
          ) : null}
          <span className="text-fg-secondary">{item.name}</span>
          {item.value ? <span className="font-medium text-fg tabular">{item.value}</span> : null}
          {item.share ? <span className="text-fg-muted tabular">{item.share}</span> : null}
        </li>
      ))}
    </ul>
  );
}
