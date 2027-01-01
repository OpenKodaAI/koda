import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ViewerBarProps {
  children: ReactNode;
  className?: string;
}

/** The thin control strip above a preview (pages, zoom, sheet tabs…). */
export function ViewerBar({ children, className }: ViewerBarProps) {
  return (
    <div
      className={cn(
        'flex h-10 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-3',
        className,
      )}
    >
      {children}
    </div>
  );
}
