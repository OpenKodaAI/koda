import { X } from 'lucide-react';
import type { HTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  /** OKLCH hue for a small colored dot (see `hues` in tokens). */
  hue?: number;
  size?: 'sm' | 'md';
  /**
   * `quiet` (default) is muted text with an optional dot, for roles and topics next to a name.
   * `chip` draws a small box; used automatically when the tag can be removed.
   */
  variant?: 'quiet' | 'chip';
  /** Shows a remove button. */
  onRemove?: () => void;
  /** Accessible name of the remove button. */
  removeLabel?: string;
  ref?: Ref<HTMLSpanElement>;
}

/** Neutral label, e.g. a role ("Team lead") or a topic. Quiet text unless it is removable. */
export function Tag({
  hue,
  size = 'md',
  variant,
  onRemove,
  removeLabel = 'Remove',
  className,
  children,
  ...props
}: TagProps) {
  const chip = (variant ?? (onRemove ? 'chip' : 'quiet')) === 'chip';
  return (
    <span
      className={cn(
        'inline-flex max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap',
        size === 'sm' ? 'text-2xs' : 'text-xs',
        chip
          ? cn(
              'gap-1 rounded-full bg-control px-2 font-medium text-fg-secondary',
              size === 'sm' ? 'h-4.5' : 'h-5',
            )
          : 'text-fg-muted',
        onRemove && 'pr-0.5',
        className,
      )}
      {...props}
    >
      {hue !== undefined ? (
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full"
          style={{ background: `oklch(0.72 0.14 ${hue})` }}
        />
      ) : null}
      <span className="truncate">{children}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
          className="flex size-4 items-center justify-center rounded-full text-fg-muted transition-colors duration-(--duration-fast) hover:bg-active hover:text-fg"
        >
          <X strokeWidth={1.75} className="size-3" />
        </button>
      ) : null}
    </span>
  );
}
