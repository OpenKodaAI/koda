import { useReducedMotion } from '@/shared/preferences';
import { CartesianFrame } from './CartesianFrame';
import { defaultFormat, formatShare, seriesColor } from './colors';
import type { CartesianChartProps } from './types';

export interface BarChartProps extends CartesianChartProps {
  /** Stack series on top of each other instead of side by side (e.g. daily cost by provider). */
  stacked?: boolean;
}

/** Rectangle with only the top corners rounded. */
function barPath(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0 || w <= 0) return '';
  const radius = Math.min(r, w / 2, h);
  return `M${x} ${y + h}V${y + radius}Q${x} ${y} ${x + radius} ${y}H${x + w - radius}Q${x + w} ${y} ${x + w} ${y + radius}V${y + h}Z`;
}

/** Gap in px between stacked segments, so neighbouring colours never bleed together. */
const SEGMENT_GAP = 1.5;

/**
 * Grouped or stacked solid bars with small rounded tops. Bars grow from the baseline on mount;
 * hovering a column highlights it and the tooltip lists each series (top of the stack first), its
 * share and the total.
 */
export function BarChart({
  series,
  labels,
  height = 200,
  formatValue = defaultFormat,
  formatTick,
  yTicks = 4,
  monochrome,
  stacked,
  totalLabel,
  label,
  className,
}: BarChartProps) {
  const reduced = useReducedMotion();
  const colors = series.map((s, i) => seriesColor(s, i, monochrome));
  const totals = labels.map((_, i) =>
    series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0),
  );
  const max = stacked
    ? Math.max(0, ...totals)
    : Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0)));

  return (
    <CartesianFrame
      labels={labels}
      extent={[0, max]}
      height={height}
      yTicks={yTicks}
      formatValue={formatValue}
      formatTick={formatTick}
      mode="band"
      label={label}
      className={className}
      tooltipRows={(i) => {
        const rows = series.map((s, k) => ({
          name: s.name,
          value: s.values[i] === null ? '—' : formatValue(s.values[i] ?? 0),
          color: colors[k]!,
          detail: stacked ? formatShare(s.values[i] ?? 0, totals[i] ?? 0) : undefined,
        }));
        return stacked ? rows.reverse() : rows;
      }}
      tooltipTotal={
        stacked && totalLabel
          ? (i) => ({ name: totalLabel, value: formatValue(totals[i] ?? 0) })
          : undefined
      }
      renderHover={(layout, i) => (
        <rect
          x={layout.x(i) - layout.band / 2 + 1}
          y={layout.plot.top}
          width={Math.max(0, layout.band - 2)}
          height={layout.plot.bottom - layout.plot.top}
          rx={4}
          fill="var(--bg-hover)"
        />
      )}
    >
      {(layout, hovered) => {
        // Bars fill ~70% of their slot: wide enough to read as solid columns, with clear gaps.
        const inner = Math.max(
          2,
          Math.min(layout.band * 0.7, stacked ? 32 : 14 * series.length + 6),
        );
        const gap = series.length > 1 && !stacked ? 2 : 0;
        const barWidth = stacked ? inner : (inner - gap * (series.length - 1)) / series.length;
        const radius = Math.min(3, barWidth / 4);
        return labels.map((_, i) => {
          const start = layout.x(i) - inner / 2;
          let stackTop = 0;
          const top = series.findLastIndex((s) => (s.values[i] ?? 0) > 0);
          return (
            <g
              key={i}
              opacity={hovered === null || hovered === i ? 1 : 0.45}
              className={reduced ? undefined : 'kc-grow'}
              style={{
                transition: 'opacity var(--duration-fast) var(--ease-out)',
                animationDelay: reduced ? undefined : `${Math.min(i, 16) * 14}ms`,
              }}
            >
              {series.map((s, k) => {
                const value = Math.max(0, s.values[i] ?? 0);
                if (value === 0) return null;
                const y0 = stacked ? stackTop : 0;
                const y1 = y0 + value;
                if (stacked) stackTop = y1;
                const yTop = layout.y(y1);
                const yBottom = layout.y(y0);
                const x = stacked ? start : start + k * (barWidth + gap);
                const isTop = !stacked || k === top;
                const h = yBottom - yTop - (stacked && k > 0 ? SEGMENT_GAP : 0);
                return (
                  <path
                    key={s.name}
                    d={barPath(x, yTop, barWidth, Math.max(1, h), isTop ? radius : 0)}
                    fill={colors[k]}
                  />
                );
              })}
            </g>
          );
        });
      }}
    </CartesianFrame>
  );
}
