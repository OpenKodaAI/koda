import { useState, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { defaultFormat, formatShare, seriesColor } from './colors';
import { arcPath } from './scale';
import './charts.css';

export interface DonutSegment {
  label: string;
  value: number;
  color?: string;
}

export interface DonutChartProps {
  segments: DonutSegment[];
  /** Diameter in px. */
  size?: number;
  /** Ring thickness in px. Defaults to a thick ring (about a fifth of the diameter). */
  thickness?: number;
  /** Content in the hole; replaced by the hovered segment while hovering. */
  center?: ReactNode;
  formatValue?: (value: number) => string;
  label?: string;
  className?: string;
}

/** Hairline gap between segments, in px along the ring. */
const GAP = 2;

/**
 * Share of a whole as a full, thick ring of solid segments separated by hairline gaps. Hovering a
 * segment dims the others and shows its value and share in the middle.
 */
export function DonutChart({
  segments,
  size = 160,
  thickness = Math.max(8, Math.round(size * 0.2)),
  center,
  formatValue = defaultFormat,
  label,
  className,
}: DonutChartProps) {
  const reduced = useReducedMotion();
  const [hovered, setHovered] = useState<number | null>(null);
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.value), 0);
  const radius = (size - thickness) / 2;
  const c = size / 2;
  const visible = segments.filter((s) => s.value > 0).length;
  const gap = visible > 1 ? GAP / radius : 0;

  const sweeps = segments.map((s) =>
    total > 0 ? (Math.max(0, s.value) / total) * Math.PI * 2 : 0,
  );
  const arcs = segments.map((segment, index) => {
    const sweep = sweeps[index]!;
    const start = sweeps.slice(0, index).reduce((sum, value) => sum + value, 0);
    const color = seriesColor({ name: segment.label, values: [], color: segment.color }, index);
    // Keep tiny segments visible as a sliver instead of letting the gap swallow them.
    const room = Math.max(sweep > 0 ? 0.01 : 0, sweep - gap);
    return { start: start + (sweep - room) / 2, end: start + (sweep + room) / 2, color, index };
  });

  const active = hovered === null ? null : segments[hovered];

  return (
    <div
      className={cn('relative inline-flex shrink-0', className)}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        className="block"
      >
        <circle
          cx={c}
          cy={c}
          r={radius}
          fill="none"
          stroke="var(--bg-active)"
          strokeWidth={thickness}
        />
        {arcs.map((arc) =>
          arc.end > arc.start ? (
            <path
              key={arc.index}
              d={
                arc.end - arc.start >= Math.PI * 2 - 0.001
                  ? `M${c} ${c - radius}a${radius} ${radius} 0 1 1 0 ${radius * 2}a${radius} ${radius} 0 1 1 0 ${-radius * 2}`
                  : arcPath(c, c, radius, arc.start, arc.end)
              }
              fill="none"
              stroke={arc.color}
              strokeWidth={thickness}
              strokeLinecap="butt"
              pathLength={1}
              className={reduced ? undefined : 'kc-draw'}
              style={{
                animationDelay: reduced ? undefined : `${arc.index * 50}ms`,
                opacity: hovered === null || hovered === arc.index ? 1 : 0.35,
                transition: 'opacity var(--duration-fast) var(--ease-out)',
              }}
              onPointerEnter={() => setHovered(arc.index)}
              onPointerLeave={() => setHovered(null)}
            >
              <title>{`${segments[arc.index]!.label}: ${formatValue(segments[arc.index]!.value)} (${formatShare(segments[arc.index]!.value, total)})`}</title>
            </path>
          ) : null,
        )}
      </svg>
      <div
        className="pointer-events-none absolute flex flex-col items-center justify-center text-center"
        style={{ inset: thickness }}
      >
        {active ? (
          <>
            <span
              className={cn('font-semibold text-fg tabular', size >= 120 ? 'text-lg' : 'text-sm')}
            >
              {formatValue(active.value)}
            </span>
            <span className="max-w-full truncate text-xs text-fg-muted">
              {active.label} · {formatShare(active.value, total)}
            </span>
          </>
        ) : (
          center
        )}
      </div>
    </div>
  );
}
