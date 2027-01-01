import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ToolbarProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** Gap between items: `sm` 4px (icon buttons), `md` 8px (default). */
  gap?: 'sm' | 'md';
}

/** Horizontal group of controls. Separate clusters with `ToolbarSeparator`. */
export function Toolbar({ children, gap = 'md', className, ...props }: ToolbarProps) {
  return (
    <div
      className={cn('flex min-w-0 items-center', gap === 'sm' ? 'gap-1' : 'gap-2', className)}
      {...props}
    >
      {children}
    </div>
  );
}

/** Short vertical hairline between toolbar clusters. */
export function ToolbarSeparator({ className }: { className?: string }) {
  return <span aria-hidden className={cn('mx-1 h-4 w-px shrink-0 bg-line-strong', className)} />;
}

/** Pushes the following toolbar items to the far end. */
export function ToolbarSpacer() {
  return <span aria-hidden className="flex-1" />;
}
