import type { HTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  /** Render a paragraph of N text lines (last one shorter) instead of one block. */
  lines?: number;
}

/** A low-contrast block with a slow, faint sheen: present, never busy. */
const block =
  'animate-shimmer-soft rounded-md bg-[linear-gradient(90deg,var(--bg-active)_30%,var(--bg-hover)_50%,var(--bg-active)_70%)] bg-[length:300%_100%]';

/** Calm placeholder. Size it with `className` to match the final layout. */
export function Skeleton({ lines, className, ...props }: SkeletonProps) {
  if (lines !== undefined) {
    return (
      <div aria-hidden data-skeleton className={cn('flex flex-col gap-2.5', className)} {...props}>
        {Array.from({ length: lines }, (_, index) => (
          <div
            key={index}
            className={cn(
              block,
              'h-2.5 rounded-full',
              index === lines - 1 && lines > 1 ? 'w-3/5' : 'w-full',
            )}
          />
        ))}
      </div>
    );
  }
  return <div aria-hidden data-skeleton className={cn(block, 'h-4', className)} {...props} />;
}
