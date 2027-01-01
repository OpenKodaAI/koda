import { Slot } from 'radix-ui';
import type { MouseEventHandler, ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ListRowProps {
  title: ReactNode;
  /** Muted text: inline after the title (sm, md) or on a second line (lg). */
  subtitle?: ReactNode;
  /** Icon, avatar or status at the start. */
  leading?: ReactNode;
  /** Small muted text at the end (time, count). */
  meta?: ReactNode;
  /** Controls at the end (icon buttons, badges). Clicks on them don't trigger the row. */
  trailing?: ReactNode;
  /** Show `trailing` only while the row is hovered or focused. */
  trailingOnHover?: boolean;
  selected?: boolean;
  /** Bold title. */
  unread?: boolean;
  disabled?: boolean;
  /** sm 28px · md row height (default) · lg 48px two-line. */
  size?: 'sm' | 'md' | 'lg';
  onClick?: MouseEventHandler<HTMLButtonElement>;
  /** Render the single child element (e.g. a router `Link`) as the row's clickable area. */
  asChild?: boolean;
  children?: ReactNode;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

const heights = { sm: 'h-control-sm', md: 'h-row', lg: 'min-h-12 py-1.5' } as const;

/** The standard list / navigation row. The whole row is one click target; trailing controls stay separate. */
export function ListRow({
  title,
  subtitle,
  leading,
  meta,
  trailing,
  trailingOnHover = false,
  selected = false,
  unread = false,
  disabled = false,
  size = 'md',
  onClick,
  asChild = false,
  children,
  className,
  ref,
}: ListRowProps) {
  const body = (
    <span
      className={cn(
        'flex min-w-0 flex-1',
        size === 'lg' ? 'flex-col justify-center' : 'items-baseline gap-2',
      )}
    >
      <span
        className={cn(
          'truncate text-sm',
          unread ? 'font-semibold text-fg' : selected ? 'text-fg' : 'text-fg-secondary',
        )}
      >
        {title}
      </span>
      {subtitle ? <span className="truncate text-xs text-fg-muted">{subtitle}</span> : null}
    </span>
  );

  // A pseudo-element stretches the main target over the whole row, so the row stays one control
  // without nesting the trailing buttons inside it.
  const target = cn(
    'flex min-w-0 flex-1 items-center text-left outline-none',
    'before:absolute before:inset-0 before:rounded-md focus-visible:before:outline-2 focus-visible:before:-outline-offset-2 focus-visible:before:outline-ring',
  );

  let main: ReactNode;
  if (asChild) {
    main = (
      <Slot.Root className={target} aria-current={selected ? 'page' : undefined}>
        <Slot.Slottable>{children}</Slot.Slottable>
        {body}
      </Slot.Root>
    );
  } else if (onClick) {
    main = (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-current={selected || undefined}
        className={target}
      >
        {body}
      </button>
    );
  } else {
    main = <div className="flex min-w-0 flex-1 items-center">{body}</div>;
  }

  return (
    <div
      ref={ref}
      data-selected={selected || undefined}
      className={cn(
        'group relative flex items-center gap-2 rounded-md px-2 select-none',
        'transition-colors duration-(--duration-fast) ease-out',
        heights[size],
        (onClick || asChild) && 'hover:bg-hover',
        selected && 'bg-selected hover:bg-selected',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      {leading ? (
        <span className="flex shrink-0 items-center text-fg-muted [&_svg:not([class*='size-'])]:size-4">
          {leading}
        </span>
      ) : null}
      {main}
      {meta ? (
        <span
          className={cn(
            'shrink-0 text-xs text-fg-muted tabular',
            trailingOnHover && trailing && 'group-focus-within:hidden group-hover:hidden',
          )}
        >
          {meta}
        </span>
      ) : null}
      {trailing ? (
        <span
          className={cn(
            'relative z-10 flex shrink-0 items-center gap-0.5',
            trailingOnHover && 'hidden group-focus-within:flex group-hover:flex touch:flex',
          )}
        >
          {trailing}
        </span>
      ) : null}
    </div>
  );
}
