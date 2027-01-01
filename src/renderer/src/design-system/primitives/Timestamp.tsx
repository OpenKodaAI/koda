import { cn } from '@/shared/lib/cn';
import { useNow } from '@/shared/live';
import { useDates } from '@/shared/preferences';

export interface TimestampProps {
  /** ISO string or Date. */
  date: string | Date;
  /** Fixed "now" (tests); otherwise the label refreshes every minute (frozen under `?live=off`). */
  now?: Date;
  className?: string;
}

/** Compact relative time ("6m", "3h") with the absolute time as a tooltip. */
export function Timestamp({ date, now, className }: TimestampProps) {
  const dates = useDates();
  const clock = useNow(60_000);
  const iso = typeof date === 'string' ? date : date.toISOString();
  const absolute = dates.dateTime(iso);

  return (
    <time
      dateTime={iso}
      title={absolute}
      className={cn('whitespace-nowrap text-fg-muted tabular', className)}
    >
      {dates.relative(date, now ?? clock)}
    </time>
  );
}
