import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface ShimmerProps {
  children?: ReactNode;
  className?: string;
}

/** Text with a light sweeping across it, for live labels like "Thinking…". */
export function Shimmer({ children, className }: ShimmerProps) {
  const reduced = useReducedMotion();
  if (reduced) return <span className={cn('text-fg-muted', className)}>{children}</span>;
  return (
    <span
      className={cn('animate-shimmer bg-clip-text text-transparent', className)}
      style={{
        backgroundImage:
          'linear-gradient(90deg, var(--fg-muted) 0%, var(--fg-muted) 35%, var(--fg) 50%, var(--fg-muted) 65%, var(--fg-muted) 100%)',
        backgroundSize: '200% 100%',
      }}
    >
      {children}
    </span>
  );
}
