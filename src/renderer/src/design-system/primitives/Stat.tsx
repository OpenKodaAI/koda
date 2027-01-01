import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { formatPercent } from '@/shared/lib/format';

export interface StatProps {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  /** Relative change, e.g. 0.12 for +12%. */
  trend?: number;
  /** Treat a rise as bad (cost, errors, latency). */
  invertTrend?: boolean;
  size?: 'md' | 'lg';
  className?: string;
}

/** A headline number with label, optional hint and a quiet coloured trend (arrow + percent). */
export function Stat({
  label,
  value,
  hint,
  trend,
  invertTrend = false,
  size = 'md',
  className,
}: StatProps) {
  const rounded = trend === undefined ? 0 : Math.round(trend * 100);
  const good = invertTrend ? rounded < 0 : rounded > 0;
  const Arrow = rounded >= 0 ? ArrowUpRight : ArrowDownRight;

  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className="text-xs text-fg-muted">{label}</span>
      <div className="flex items-baseline gap-2">
        <span
          className={cn(
            'font-semibold tracking-tight text-fg tabular',
            size === 'lg' ? 'text-3xl' : 'text-2xl',
          )}
        >
          {value}
        </span>
        {trend !== undefined ? (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 text-xs font-medium tabular',
              rounded === 0 ? 'text-fg-muted' : good ? 'text-success' : 'text-danger',
            )}
          >
            {rounded !== 0 ? <Arrow aria-hidden strokeWidth={2} className="size-3" /> : null}
            {rounded > 0 ? '+' : rounded < 0 ? '−' : ''}
            {formatPercent(Math.abs(trend ?? 0))}
          </span>
        ) : null}
      </div>
      {hint ? <span className="text-xs text-fg-muted">{hint}</span> : null}
    </div>
  );
}
