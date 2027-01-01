import { useId } from 'react';
import { useReducedMotion } from '@/shared/preferences';
import { CartesianFrame } from './CartesianFrame';
import { defaultFormat, formatShare, seriesColor } from './colors';
import { areaPath, monotonePath, type ChartPoint } from './scale';
import type { CartesianChartProps } from './types';

export interface SeriesChartProps extends CartesianChartProps {
  variant: 'line' | 'area';
  /** Line chart only: tint the area under each line faintly. */
  fill?: boolean;
  /** Area chart only: stack each series on top of the previous one. */
  stacked?: boolean;
}

/** Shared implementation of LineChart and AreaChart. */
export function SeriesChart({
  series,
  labels,
  height = 200,
  formatValue = defaultFormat,
  formatTick,
  yTicks = 4,
  monochrome,
  label,
  className,
  variant,
  fill,
  stacked = false,
  totalLabel,
}: SeriesChartProps) {
  const reduced = useReducedMotion();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  // Drawn tops: running sums when stacked, raw values otherwise. Tooltips always show raw values.
  const tops = series.map((s, k) =>
    s.values.map((v, i) =>
      stacked
        ? series.slice(0, k + 1).reduce((sum, t) => sum + Math.max(0, t.values[i] ?? 0), 0)
        : (v ?? 0),
    ),
  );
  const all = tops.flat();
  const extent = [Math.min(0, ...all), Math.max(0, ...all)] as const;
  const colors = series.map((s, i) => seriesColor(s, i, monochrome));
  const tinted = variant === 'area' || fill;
  // Stacked bands are near-opaque so each reads as a shape; overlapping areas stay see-through.
  const fillStops: [number, number] =
    variant === 'area' ? (stacked ? [0.9, 0.78] : [0.5, 0.12]) : [0.16, 0];

  return (
    <CartesianFrame
      labels={labels}
      extent={extent}
      height={height}
      yTicks={yTicks}
      formatValue={formatValue}
      formatTick={formatTick}
      mode="point"
      label={label}
      className={className}
      tooltipRows={(i) => {
        const total = tops[tops.length - 1]?.[i] ?? 0;
        const rows = series.map((s, k) => ({
          name: s.name,
          value: s.values[i] === null ? '—' : formatValue(s.values[i] ?? 0),
          color: colors[k]!,
          detail: stacked ? formatShare(s.values[i] ?? 0, total) : undefined,
        }));
        // Stacked: list the top band first, as it is drawn.
        return stacked ? rows.reverse() : rows;
      }}
      tooltipTotal={
        stacked && totalLabel
          ? (i) => ({
              name: totalLabel,
              value: formatValue(series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0)),
            })
          : undefined
      }
      // The crosshair is drawn above the (opaque) bands, inside the body below.
      renderHover={() => null}
    >
      {(layout, hovered) => (
        <>
          <defs>
            {series.map((s, k) => (
              <linearGradient key={s.name} id={`${id}-${k}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={colors[k]} stopOpacity={fillStops[0]} />
                <stop offset="1" stopColor={colors[k]} stopOpacity={fillStops[1]} />
              </linearGradient>
            ))}
          </defs>
          {series.map((s, k) => {
            const points: ChartPoint[] = tops[k]!.map((v, i) => [layout.x(i), layout.y(v)]);
            const line = monotonePath(points);
            const below: ChartPoint[] | null =
              stacked && k > 0 ? tops[k - 1]!.map((v, i) => [layout.x(i), layout.y(v)]) : null;
            return (
              <g key={s.name}>
                {tinted ? (
                  <path
                    d={
                      below
                        ? `${line}${monotonePath([...below].reverse()).replace(/^M/, 'L')}Z`
                        : areaPath(line, points, layout.baseline)
                    }
                    fill={`url(#${id}-${k})`}
                    className={reduced ? undefined : 'kc-fade'}
                  />
                ) : null}
                <path
                  d={line}
                  fill="none"
                  stroke={colors[k]}
                  strokeWidth={variant === 'area' ? 2 : 1.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  pathLength={1}
                  className={reduced ? undefined : 'kc-draw'}
                />
              </g>
            );
          })}
          {hovered !== null ? (
            <g>
              <line
                x1={layout.x(hovered)}
                x2={layout.x(hovered)}
                y1={layout.plot.top}
                y2={layout.plot.bottom}
                stroke="var(--fg-muted)"
                strokeOpacity={0.5}
                shapeRendering="crispEdges"
              />
              {series.map((s, k) =>
                tops[k]![hovered] !== undefined ? (
                  <circle
                    key={s.name}
                    cx={layout.x(hovered)}
                    cy={layout.y(tops[k]![hovered]!)}
                    r={4}
                    fill={colors[k]}
                    stroke="var(--bg-surface)"
                    strokeWidth={1.5}
                  />
                ) : null,
              )}
            </g>
          ) : null}
        </>
      )}
    </CartesianFrame>
  );
}
