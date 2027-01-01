import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface QuietLineProps {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

/** The one line that something an agent did is folded into. A press opens what is behind it. */
export function QuietLine({ open, onToggle, children }: QuietLineProps) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="group touch-target relative -ml-1 flex h-6 w-fit max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 text-xs text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg-secondary [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {children}
      <ChevronRight
        strokeWidth={1.75}
        aria-hidden
        className={cn(
          'text-fg-faint transition-transform duration-(--duration-base) group-hover:text-fg-muted',
          open && 'rotate-90',
        )}
      />
    </button>
  );
}
