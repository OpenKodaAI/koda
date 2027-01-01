import { cn } from '@/shared/lib/cn';

export interface UnreadBadgeProps {
  count: number;
  /** Muted conversations show a quiet grey badge. */
  muted?: boolean;
  /** Spoken label, e.g. "2 unread". */
  label: string;
  className?: string;
}

/**
 * Quiet unread count that replaces the timestamp on unread rows. The bold row carries the signal;
 * the count is a neutral chip (plain text when muted), never an inverse pill.
 */
export function UnreadBadge({ count, muted, label, className }: UnreadBadgeProps) {
  return (
    <span
      role="status"
      aria-label={label}
      className={cn(
        'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-2xs font-medium tabular',
        muted ? 'text-fg-muted' : 'bg-active text-fg',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
