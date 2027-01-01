import { useId } from 'react';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { chartSeries } from '@/design-system/tokens';
import { areaPath, linearScale, monotonePath, type ChartPoint } from './scale';
import './charts.css';

export interface SparklineProps {
  values: number[];
  width?: number;
  height?: number;
  /** Any CSS color. Defaults to the first chart color. */
  color?: string;
  /** Fill the area under the line (on by default; pass `false` for a bare line). */
  area?: boolean;
  label?: string;
  className?: string;
}

/** Tiny filled trend with no axes, for stats and table cells. */
export function Sparkline({
  values,
  width = 80,
  height = 24,
  color = chartSeries[0],
  area = true,
  label,
  className,
}: SparklineProps) {
  const reduced = useReducedMotion();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const pad = 2;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const x = linearScale([0, Math.max(1, values.length - 1)], [pad, width - pad]);
  const y = linearScale(min === max ? [min - 1, max + 1] : [min, max], [height - pad, pad]);
  const points: ChartPoint[] = values.map((v, i) => [x(i), y(v)]);
  const line = monotonePath(points);
  const last = points[points.length - 1];

  return (
    <svg
      width={width}
      height={height}
      className={cn('block shrink-0 overflow-visible', className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {area ? (
        <>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity={0.4} />
              <stop offset="1" stopColor={color} stopOpacity={0.06} />
            </linearGradient>
          </defs>
          <path
            d={areaPath(line, points, height)}
            fill={`url(#${id})`}
            className={reduced ? undefined : 'kc-fade'}
          />
        </>
      ) : null}
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        className={reduced ? undefined : 'kc-draw'}
      />
      {last ? <circle cx={last[0]} cy={last[1]} r={2} fill={color} /> : null}
    </svg>
  );
}
