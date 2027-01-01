import { seriesColor } from '@/design-system/charts';

export interface ChartThumbProps {
  title: string;
  labels: string[];
  series: { name: string; values: number[] }[];
}

/** The real stacked bars of the chart with its title and legend, on a card. */
export function ChartThumb({ title, labels, series }: ChartThumbProps) {
  const totals = labels.map((_, i) => series.reduce((sum, item) => sum + (item.values[i] ?? 0), 0));
  const max = Math.max(1, ...totals);
  return (
    <div
      className="absolute flex flex-col gap-4 overflow-hidden rounded-xl bg-surface p-6 shadow-md"
      style={{ left: 44, top: 40, width: 424, height: 320 }}
    >
      <span className="truncate text-lg font-semibold tracking-tight text-fg">{title}</span>
      <span className="flex gap-4 text-sm text-fg-muted">
        {series.map((item, i) => (
          <span key={item.name} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={{ background: seriesColor(item, i) }} />
            {item.name}
          </span>
        ))}
      </span>
      <div className="flex min-h-0 flex-1 items-end gap-2.5 border-b border-line-strong pt-2">
        {labels.map((label, i) => (
          <div
            key={label}
            className="flex flex-1 flex-col-reverse gap-0.5"
            style={{ height: `${((totals[i] ?? 0) / max) * 100}%` }}
          >
            {series.map((item, j) => (
              <span
                key={item.name}
                className="w-full last:rounded-t-sm"
                style={{
                  flexGrow: item.values[i] ?? 0,
                  background: seriesColor(item, j),
                }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
