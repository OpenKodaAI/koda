import type { ButtonHTMLAttributes, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface FilterPillProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** A filter pill: solid when selected, a quiet tint otherwise. */
export function FilterPill({ selected = false, className, ref, ...props }: FilterPillProps) {
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={props['aria-haspopup'] ? undefined : selected}
      className={cn(
        'flex h-control-md items-center gap-1 rounded-full px-3.5 text-sm font-medium whitespace-nowrap transition-colors duration-(--duration-fast) outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'bg-fg text-canvas' : 'bg-hover text-fg-secondary hover:bg-active hover:text-fg',
        className,
      )}
      {...props}
    />
  );
}
