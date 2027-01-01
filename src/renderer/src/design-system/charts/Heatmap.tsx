import { cn } from '@/shared/lib/cn';
import { hueColor } from '@/design-system/mascots/color';

export interface HeatmapProps {
  /** Intensities in 0..1, one array per row. */
  rows: number[][];
  rowLabels?: string[];
  columnLabels?: string[];
  /** Cell edge in px. */
  cellSize?: number;
  /** OKLCH hue of the ramp. Defaults to green. */
  hue?: number;
  /** Any CSS colour for the ramp; overrides `hue`. */
  color?: string;
  /** Text for each cell's native tooltip. */
  formatValue?: (value: number, row: number, column: number) => string;
  label?: string;
  className?: string;
}

/** Opaque ramp steps (share of the full colour mixed into the empty-cell colour). */
const STEPS = [28, 48, 70, 100];

/** Solid colour for a 0..1 intensity: empty, then four opaque steps of the hue. */
export function heatmapFill(value: number, color: string): string {
  const v = Math.min(1, Math.max(0, value));
  if (v === 0) return 'var(--bg-active)';
  const step = STEPS[Math.min(STEPS.length - 1, Math.floor(v * STEPS.length))]!;
  return `color-mix(in oklab, ${color} ${step}%, var(--bg-raised))`;
}

/** Grid of solid rounded cells stepped by value (activity by day/hour). */
export function Heatmap({
  rows,
  rowLabels,
  columnLabels,
  cellSize = 12,
  hue = 155,
  color: colorProp,
  formatValue = (value) => `${Math.round(value * 100)}%`,
  label,
  className,
}: HeatmapProps) {
  const gap = Math.max(2, Math.round(cellSize / 6));
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const labelWidth = rowLabels ? Math.max(...rowLabels.map((l) => l.length)) * 6.4 + 8 : 0;
  const top = columnLabels ? 16 : 0;
  const width = labelWidth + columns * (cellSize + gap) - gap;
  const height = top + rows.length * (cellSize + gap) - gap;
  const color = colorProp ?? hueColor(hue, { l: 0.7, c: 0.15 });
  const every = Math.max(1, Math.ceil(28 / (cellSize + gap)));

  return (
    <svg
      width={width}
      height={height}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('block', className)}
    >
      {columnLabels?.map((text, c) =>
        c % every === 0 ? (
          <text
            key={c}
            x={labelWidth + c * (cellSize + gap)}
            y={10}
            className="fill-fg-muted text-2xs"
          >
            {text}
          </text>
        ) : null,
      )}
      {rows.map((row, r) => (
        <g key={r}>
          {rowLabels?.[r] ? (
            <text
              x={0}
              y={top + r * (cellSize + gap) + cellSize / 2}
              dy="0.32em"
              className="fill-fg-muted text-2xs"
            >
              {rowLabels[r]}
            </text>
          ) : null}
          {row.map((value, c) => {
            return (
              <rect
                key={c}
                x={labelWidth + c * (cellSize + gap)}
                y={top + r * (cellSize + gap)}
                width={cellSize}
                height={cellSize}
                rx={Math.max(2, cellSize / 5)}
                fill={heatmapFill(value, color)}
              >
                <title>
                  {[rowLabels?.[r], columnLabels?.[c], formatValue(value, r, c)]
                    .filter(Boolean)
                    .join(' · ')}
                </title>
              </rect>
            );
          })}
        </g>
      ))}
    </svg>
  );
}
