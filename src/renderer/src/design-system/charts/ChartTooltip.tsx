import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ChartTooltipRow {
  name: string;
  value: string;
  color: string;
  /** Optional share or secondary figure, shown muted after the value (e.g. "36%"). */
  detail?: string;
}

export interface ChartTooltipProps {
  title?: ReactNode;
  rows: ChartTooltipRow[];
  /** Summary row under a hairline, e.g. the stacked total. */
  total?: { name: string; value: string };
  className?: string;
  style?: CSSProperties;
}

/** Floating card listing series values at the hovered point. Rows read top-down like the stack. */
export function ChartTooltip({ title, rows, total, className, style }: ChartTooltipProps) {
  return (
    <div
      className={cn(
        'pointer-events-none min-w-40 rounded-lg bg-overlay px-3 py-2.5 text-xs shadow-md',
        className,
      )}
      style={style}
    >
      {title ? <div className="mb-1.5 text-2xs font-medium text-fg-muted">{title}</div> : null}
      <div className="flex flex-col gap-1">
        {rows.map((row) => (
          <div key={row.name} className="flex items-center gap-2">
            <span className="size-2 shrink-0 rounded-xs" style={{ background: row.color }} />
            <span className="flex-1 truncate text-fg-secondary">{row.name}</span>
            <span className="font-medium text-fg tabular">{row.value}</span>
            {row.detail ? (
              <span className="w-9 text-right text-fg-muted tabular">{row.detail}</span>
            ) : null}
          </div>
        ))}
      </div>
      {total ? (
        <div className="mt-1.5 flex items-center gap-2 border-t border-line pt-1.5">
          <span className="flex-1 text-fg-secondary">{total.name}</span>
          <span className="font-medium text-fg tabular">{total.value}</span>
        </div>
      ) : null}
    </div>
  );
}
