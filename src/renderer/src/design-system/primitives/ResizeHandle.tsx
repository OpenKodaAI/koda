import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ResizeHandleProps {
  /** Which edge of the resizable panel the handle sits on. */
  side: 'left' | 'right';
  /** Called with the change in panel size (px); positive grows the panel. */
  onResize: (deltaPx: number) => void;
  /** Called once when a drag (or key press) finishes. */
  onResizeEnd?: () => void;
  /** Usually resets the panel to its default size. */
  onDoubleClick?: () => void;
  /** Accessible name, e.g. "Resize sidebar". */
  label: string;
  /** Current size, min and max — exposed to assistive tech. */
  value?: number;
  min?: number;
  max?: number;
  /** Pixels per arrow key press (Shift multiplies by 4). Default 8. */
  step?: number;
  className?: string;
}

/**
 * Vertical drag handle on a panel edge: a 1px hairline that widens and highlights on hover or drag.
 * Position it inside a `relative` panel; it hugs the given edge.
 */
export function ResizeHandle({
  side,
  onResize,
  onResizeEnd,
  onDoubleClick,
  label,
  value,
  min,
  max,
  step = 8,
  className,
}: ResizeHandleProps) {
  const lastX = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const sign = side === 'right' ? 1 : -1;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    lastX.current = event.clientX;
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (lastX.current === null) return;
    const delta = event.clientX - lastX.current;
    if (delta === 0) return;
    lastX.current = event.clientX;
    onResize(delta * sign);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (lastX.current === null) return;
    lastX.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
    onResizeEnd?.();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const amount = event.shiftKey ? step * 4 : step;
    let delta = 0;
    if (event.key === 'ArrowRight') delta = amount;
    else if (event.key === 'ArrowLeft') delta = -amount;
    if (delta === 0) return;
    event.preventDefault();
    onResize(delta * sign);
    onResizeEnd?.();
  };

  return (
    // A focusable separator is an interactive widget in ARIA; jsx-a11y treats the role as static.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={onDoubleClick}
      className={cn(
        'group absolute inset-y-0 z-20 flex w-2 cursor-col-resize touch-none justify-center outline-none',
        side === 'right' ? '-right-1' : '-left-1',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'h-full w-px bg-transparent transition-[background-color,width] delay-0 duration-(--duration-fast) ease-out',
          'group-hover:w-0.5 group-hover:bg-line-strong group-hover:delay-150',
          'group-focus-visible:w-0.5 group-focus-visible:bg-ring',
          'group-data-[dragging]:w-0.5 group-data-[dragging]:bg-fg-faint group-data-[dragging]:delay-0',
        )}
      />
    </div>
  );
}
