import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface PaperProps {
  children: ReactNode;
  /** Page number shown at the foot of the page. */
  number?: number;
  /** Zoom factor; 1 = A4-ish 640px wide. */
  zoom?: number;
  className?: string;
}

/** One page of paper on the viewer's desk. */
export function Paper({ children, number, zoom = 1, className }: PaperProps) {
  return (
    <div
      className={cn(
        'relative flex shrink-0 flex-col rounded-sm border border-line bg-raised shadow-md',
        className,
      )}
      style={{ width: 640 * zoom, minHeight: 860 * zoom, padding: `${56 * zoom}px ${64 * zoom}px` }}
    >
      <div style={{ zoom }}>{children}</div>
      {number !== undefined ? (
        <span className="absolute inset-x-0 bottom-4 text-center text-2xs text-fg-muted tabular">
          {number}
        </span>
      ) : null}
    </div>
  );
}
