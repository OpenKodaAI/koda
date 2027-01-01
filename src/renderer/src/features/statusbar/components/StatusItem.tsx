import { use, useId, type ReactNode } from 'react';
import { Popover } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { StatusLayoutContext } from './status-layout';
import { StatusRow } from './StatusRow';

export type StatusTone = 'neutral' | 'warning' | 'danger';

export interface StatusItemProps {
  /**
   * Accessible name, only for items whose contents show no text (a lone glyph). Items with text
   * are named by their contents, with any context in visually hidden spans (`<Hidden>`), so the
   * name always contains exactly what is on screen (WCAG 2.5.3 Label in Name), even while
   * numbers tween.
   */
  iconLabel?: string;
  /** Extra spoken detail, exposed through aria-describedby. */
  description?: string;
  /** The same detail for the pointer, when what is on screen does not explain itself. */
  tooltip?: string;
  /** Contents of the popover opened above the item. */
  popover?: ReactNode;
  tone?: StatusTone;
  /** Render a static copy for width measurement (no button, no popover). */
  measure?: boolean;
  popoverClassName?: string;
  align?: 'start' | 'center' | 'end';
  className?: string;
  children: ReactNode;
}

const base =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs whitespace-nowrap [&_svg]:size-3.5 [&_svg]:shrink-0';

// Calm by design: no tinted blocks. Tones only change the text weight and colour; the glyph,
// dot or meter inside the item carries the signal colour.
const hover = 'hover:bg-hover hover:text-fg data-[state=open]:bg-hover data-[state=open]:text-fg';
const tones: Record<StatusTone, string> = {
  neutral: `text-fg-muted ${hover}`,
  warning: `text-fg-secondary ${hover}`,
  danger: `text-danger ${hover}`,
};

/**
 * Part of an item's accessible name that the bar has no room for; a row shows it. `space` puts a
 * plain space next to it, outside the span, so every name computation keeps the words apart.
 */
export function Hidden({ children, space }: { children: ReactNode; space: 'before' | 'after' }) {
  const rows = use(StatusLayoutContext) === 'rows';
  return (
    <>
      {space === 'before' ? ' ' : null}
      <span className={rows ? undefined : 'sr-only'}>{children}</span>
      {space === 'after' ? ' ' : null}
    </>
  );
}

/** One status bar entry: a quiet button that opens a popover above it, or a row that unfolds. */
export function StatusItem({
  iconLabel,
  description,
  tooltip,
  popover,
  tone = 'neutral',
  measure,
  popoverClassName,
  align = 'start',
  className,
  children,
}: StatusItemProps) {
  const descriptionId = useId();
  const layout = use(StatusLayoutContext);
  if (measure) return <span className={cn(base, className)}>{children}</span>;
  if (layout === 'rows')
    return (
      <StatusRow label={iconLabel} description={description} tooltip={tooltip} details={popover}>
        {children}
      </StatusRow>
    );

  const button = (
    <button
      type="button"
      title={tooltip}
      aria-label={iconLabel}
      aria-describedby={description ? descriptionId : undefined}
      className={cn(
        base,
        'transition-[background-color,color,box-shadow] duration-(--duration-fast) ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring',
        tones[tone],
        className,
      )}
    >
      {children}
      {description ? (
        <span id={descriptionId} hidden>
          {description}
        </span>
      ) : null}
    </button>
  );

  if (!popover) return button;
  return (
    <Popover
      trigger={button}
      side="top"
      align={align}
      sideOffset={12}
      focusPanel
      className={cn('w-84 p-0', popoverClassName)}
    >
      {popover}
    </Popover>
  );
}
