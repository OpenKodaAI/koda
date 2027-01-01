import { ChevronRight } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

/** Shared grid so every row's tokens and percent columns line up exactly. */
export const legendGrid = 'grid grid-cols-[minmax(0,1fr)_3.5rem_3rem] items-center gap-x-2';

export interface ContextLegendRowProps {
  name: string;
  tokens: string;
  percent: string;
  /** Swatch: a colour, or classes/style for the reserve and free-space swatches. */
  swatch: { color?: string; className?: string; style?: CSSProperties };
  muted?: boolean;
  active?: boolean;
  onHoverChange?: (hovered: boolean) => void;
  /** Makes the row a disclosure button. */
  expanded?: boolean;
  onToggle?: () => void;
  /** Revealed under the row when expanded. */
  children?: ReactNode;
}

/** One line of the breakdown: swatch, name, tokens, share. */
export function ContextLegendRow({
  name,
  tokens,
  percent,
  swatch,
  muted,
  active,
  onHoverChange,
  expanded,
  onToggle,
  children,
}: ContextLegendRowProps) {
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={cn('size-2.5 shrink-0 rounded-xs', swatch.className)}
          style={{ backgroundColor: swatch.color, ...swatch.style }}
        />
        <span
          title={name}
          className={cn('truncate', muted ? 'text-fg-muted' : 'text-fg-secondary')}
        >
          {name}
        </span>
        {onToggle ? (
          <ChevronRight
            aria-hidden
            strokeWidth={1.75}
            className={cn(
              'size-3 shrink-0 text-fg-muted transition-transform duration-(--duration-fast)',
              expanded && 'rotate-90',
            )}
          />
        ) : null}
      </span>
      <span className="text-right font-mono text-xs text-fg-muted tabular">{tokens}</span>
      <span
        className={cn(
          'text-right font-mono text-xs tabular',
          muted ? 'text-fg-muted' : 'text-fg-secondary',
        )}
      >
        {percent}
      </span>
    </>
  );
  const rowClass = cn(
    legendGrid,
    '-mx-2 h-7 rounded-md px-2 text-sm transition-colors duration-(--duration-fast)',
    active && 'bg-hover',
  );
  const hover = onHoverChange
    ? {
        onMouseEnter: () => onHoverChange(true),
        onMouseLeave: () => onHoverChange(false),
        onFocus: () => onHoverChange(true),
        onBlur: () => onHoverChange(false),
      }
    : {};

  return (
    <li>
      {onToggle ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className={cn(rowClass, 'w-[calc(100%+1rem)] text-left hover:bg-hover')}
          {...hover}
        >
          {content}
        </button>
      ) : (
        <div className={rowClass} {...hover}>
          {content}
        </div>
      )}
      {expanded ? children : null}
    </li>
  );
}
