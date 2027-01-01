import { useState, type PointerEvent, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { ChartTooltip, type ChartTooltipRow } from './ChartTooltip';
import { linearScale, niceTicks } from './scale';
import { useElementSize } from './use-element-size';
import './charts.css';

/** Plot geometry handed to the chart body. */
export interface CartesianLayout {
  width: number;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  /** Centre x of index `i`. */
  x: (index: number) => number;
  /** Width of one slot (band) along x. */
  band: number;
  y: (value: number) => number;
  /** Pixel y of the zero line (or the domain floor). */
  baseline: number;
}

export interface CartesianFrameProps {
  labels: string[];
  /** Smallest and largest value to fit. */
  extent: readonly [number, number];
  height: number;
  yTicks: number;
  formatValue: (value: number) => string;
  /** Y-axis labels; defaults to `formatValue`. */
  formatTick?: (value: number) => string;
  /** `point`: first and last index touch the edges (lines). `band`: slots (bars). */
  mode: 'point' | 'band';
  tooltipRows: (index: number) => ChartTooltipRow[];
  /** Optional summary row under the series rows (stacked totals). */
  tooltipTotal?: (index: number) => { name: string; value: string };
  label?: string;
  className?: string;
  children: (layout: CartesianLayout, hovered: number | null) => ReactNode;
  /** Drawn under the series for the hovered index (crosshair or band highlight). */
  renderHover: (layout: CartesianLayout, index: number) => ReactNode;
}

const PAD_TOP = 8;
const PAD_RIGHT = 8;
const AXIS_BOTTOM = 22;
const CHAR = 6.4;

/** Shared chrome for line, area and bar charts: sizing, grid, axes, hover and tooltip. */
export function CartesianFrame({
  labels,
  extent,
  height,
  yTicks,
  formatValue,
  formatTick = formatValue,
  mode,
  tooltipRows,
  tooltipTotal,
  label,
  className,
  children,
  renderHover,
}: CartesianFrameProps) {
  const [ref, { width }] = useElementSize<HTMLDivElement>();
  const [hovered, setHovered] = useState<number | null>(null);

  const ticks = niceTicks(extent[0], extent[1], yTicks);
  const domain = [ticks[0]!, ticks[ticks.length - 1]!] as const;
  const tickLabels = ticks.map(formatTick);
  const left = Math.ceil(Math.max(...tickLabels.map((t) => t.length)) * CHAR) + 10;
  const plot = {
    left,
    right: Math.max(left + 1, width - PAD_RIGHT),
    top: PAD_TOP,
    bottom: height - AXIS_BOTTOM,
  };
  const count = Math.max(1, labels.length);
  const plotWidth = plot.right - plot.left;
  const band = mode === 'band' ? plotWidth / count : plotWidth / Math.max(1, count - 1);
  const x = (index: number) =>
    mode === 'band'
      ? plot.left + band * (index + 0.5)
      : plot.left + (count === 1 ? plotWidth / 2 : band * index);
  const y = linearScale(domain, [plot.bottom, plot.top]);
  const layout: CartesianLayout = {
    width,
    height,
    plot,
    x,
    band,
    y,
    baseline: y(Math.max(domain[0], Math.min(0, domain[1]))),
  };

  // Show at most one x label per ~56px.
  const every = Math.max(1, Math.ceil((count * 56) / Math.max(1, plotWidth)));

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const raw = mode === 'band' ? (px - plot.left) / band - 0.5 : (px - plot.left) / band;
    const index = Math.min(count - 1, Math.max(0, Math.round(raw)));
    setHovered(index);
  };

  const tooltipLeft = hovered === null ? 0 : x(hovered);
  const flip = tooltipLeft > width - 170;

  return (
    <div ref={ref} className={cn('relative w-full', className)} style={{ height }}>
      {width > 0 ? (
        <svg
          width={width}
          height={height}
          className="block overflow-visible"
          role={label ? 'img' : undefined}
          aria-label={label}
          aria-hidden={label ? undefined : true}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHovered(null)}
        >
          <g>
            {ticks.map((tick, i) => (
              <g key={tick}>
                <line
                  x1={plot.left}
                  x2={plot.right}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke={i === 0 ? 'var(--line-strong)' : 'var(--line)'}
                  strokeDasharray={i === 0 ? undefined : '2 4'}
                  shapeRendering="crispEdges"
                />
                <text
                  x={plot.left - 8}
                  y={y(tick)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-fg-muted text-2xs tabular"
                >
                  {tickLabels[i]}
                </text>
              </g>
            ))}
            {labels.map((text, i) =>
              i % every === 0 ? (
                <text
                  key={`${text}-${i}`}
                  x={x(i)}
                  y={height - 6}
                  textAnchor={
                    mode === 'point' && i === 0
                      ? 'start'
                      : mode === 'point' && i === count - 1
                        ? 'end'
                        : 'middle'
                  }
                  className="fill-fg-muted text-2xs tabular"
                >
                  {text}
                </text>
              ) : null,
            )}
          </g>
          {hovered !== null ? renderHover(layout, hovered) : null}
          {children(layout, hovered)}
        </svg>
      ) : null}
      {hovered !== null && width > 0 ? (
        <ChartTooltip
          title={labels[hovered]}
          rows={tooltipRows(hovered)}
          total={tooltipTotal?.(hovered)}
          className="absolute top-1 z-10"
          style={flip ? { right: width - tooltipLeft + 12 } : { left: tooltipLeft + 12 }}
        />
      ) : null}
    </div>
  );
}
