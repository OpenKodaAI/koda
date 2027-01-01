import type { ReactNode, Ref } from 'react';
import { cn } from '@/shared/lib/cn';

export interface RowCardProps {
  children: ReactNode;
  className?: string;
  'aria-labelledby'?: string;
  ref?: Ref<HTMLUListElement>;
}

/** Rows straight on the page, like a settings group. */
export function RowCard({ children, className, ref, ...props }: RowCardProps) {
  return (
    <ul ref={ref} {...props} className={cn('flex flex-col', className)}>
      {children}
    </ul>
  );
}
