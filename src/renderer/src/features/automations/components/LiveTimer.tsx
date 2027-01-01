import { formatDuration } from '@/shared/lib/format';
import { useNow } from '@/shared/live';

export interface LiveTimerProps {
  since: string;
  className?: string;
}

/** Elapsed time that ticks every second while a run is in progress (frozen under `?live=off`). */
export function LiveTimer({ since, className }: LiveTimerProps) {
  const now = useNow(1000);
  const seconds = Math.max(0, (now - new Date(since).getTime()) / 1000);
  return <span className={className}>{formatDuration(seconds)}</span>;
}
