import { cn } from '@/shared/lib/cn';
import { Shimmer } from '@/design-system/motion';

export interface StatusLineProps {
  line?: string;
  live: boolean;
  className?: string;
}

/** Quiet one-line activity next to the title; shimmers while live. */
export function StatusLine({ line, live, className }: StatusLineProps) {
  if (!line) return null;
  return (
    <span
      className={cn('hidden min-w-0 items-center gap-2 text-xs text-fg-muted lg:flex', className)}
      aria-live="polite"
    >
      <span aria-hidden className="size-0.75 shrink-0 rounded-full bg-fg-faint" />
      {live ? (
        <Shimmer className="truncate">{line}</Shimmer>
      ) : (
        <span className="truncate">{line}</span>
      )}
    </span>
  );
}
