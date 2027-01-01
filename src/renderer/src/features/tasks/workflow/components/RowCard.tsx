import type { ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface RowCardProps {
  children: ReactNode;
  className?: string;
  'aria-labelledby'?: string;
  ref?: Ref<HTMLUListElement>;
}

/** One bordered card holding hairline-divided rows, like a settings group. */
export function RowCard({ children, className, ref, ...props }: RowCardProps) {
  return (
    <ul
      ref={ref}
      {...props}
      className={cn(
        'flex flex-col rounded-lg border border-line bg-surface p-1 [&>li+li]:border-t [&>li+li]:border-line',
        className,
      )}
    >
      {children}
    </ul>
  );
}
