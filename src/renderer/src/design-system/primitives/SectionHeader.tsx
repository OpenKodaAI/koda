import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface SectionHeaderProps {
  title: ReactNode;
  /** A string carries a lower bound, such as `500+`. */
  count?: number | string;
  /** With `onToggle`, the header becomes a button and shows a rotating chevron. */
  collapsed?: boolean;
  onToggle?: () => void;
  /** Small controls on the right, revealed on hover. */
  actions?: ReactNode;
  /** Heading level of a static header; pick the one that follows the page outline. */
  level?: 2 | 3;
  className?: string;
}

/** Small muted heading above a list group, optionally collapsible. */
export function SectionHeader({
  title,
  count,
  collapsed = false,
  onToggle,
  actions,
  level = 2,
  className,
}: SectionHeaderProps) {
  const Heading = level === 2 ? 'h2' : 'h3';
  const label = (
    <>
      <span className="truncate">{title}</span>
      {count !== undefined ? (
        <span className="font-normal text-fg-faint tabular">{count}</span>
      ) : null}
      {onToggle ? (
        <ChevronDown
          strokeWidth={1.75}
          aria-hidden
          className={cn(
            'size-3 shrink-0 transition-[transform,opacity] duration-(--duration-base) ease-out',
            collapsed
              ? '-rotate-90 opacity-100'
              : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100',
          )}
        />
      ) : null}
    </>
  );

  return (
    <div className={cn('group flex h-7 items-center gap-1 px-2', className)}>
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className="-mx-1 flex min-w-0 items-center gap-1.5 rounded-sm px-1 text-2xs text-fg-muted transition-colors hover:text-fg-secondary"
        >
          {label}
        </button>
      ) : (
        <Heading className="flex min-w-0 items-center gap-1.5 text-2xs text-fg-muted">
          {label}
        </Heading>
      )}
      <span className="flex-1" />
      {actions ? (
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-(--duration-fast) group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
