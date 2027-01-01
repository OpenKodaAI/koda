import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface EmptyStateProps {
  /** Usually a mascot; any node works. */
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** Typically one primary `Button`. */
  action?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}

/** Centered placeholder for lists and pages with nothing to show yet. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  size = 'md',
  className,
}: EmptyStateProps) {
  const small = size === 'sm';
  return (
    <div
      className={cn(
        'flex animate-fade-up flex-col items-center justify-center text-center',
        small ? 'gap-2 px-4 py-6' : 'gap-3 px-6 py-12',
        className,
      )}
    >
      {icon ? (
        <div className={cn('flex items-center justify-center text-fg-muted', !small && 'mb-1')}>
          {icon}
        </div>
      ) : null}
      <div className="flex max-w-sm flex-col gap-1">
        <p className={cn('font-medium text-fg', small ? 'text-sm' : 'text-base')}>{title}</p>
        {description ? (
          <p className={cn('text-fg-muted', small ? 'text-xs' : 'text-sm')}>{description}</p>
        ) : null}
      </div>
      {action ? <div className={cn(small ? 'mt-1' : 'mt-2')}>{action}</div> : null}
    </div>
  );
}
