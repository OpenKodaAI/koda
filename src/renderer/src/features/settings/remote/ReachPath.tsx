import { Laptop, Smartphone, X } from 'lucide-react';
import type { RemoteReach } from '@/services';
import { cn } from '@/shared/lib/cn';
import { reachIcons } from './reach';

/**
 * The way from the phone to this computer, drawn. It is a picture of the words next to it, so a
 * screen reader does not get it. `live` when a device can use it now.
 */
export function ReachPath({ reach, live }: { reach: RemoteReach; live: boolean }) {
  const Way = reachIcons[reach];
  const closed = reach === 'local';
  const line = cn(
    'h-0 w-6 border-t',
    live && !closed ? 'border-success' : 'border-dashed border-line-strong',
  );
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-1.5 text-fg-muted">
      <Smartphone strokeWidth={1.75} className={cn('size-5', closed && 'opacity-50')} />
      <span className={line} />
      {closed ? (
        <X strokeWidth={1.75} className="size-4" />
      ) : (
        <Way strokeWidth={1.75} className="size-4 text-fg-secondary" />
      )}
      <span className={line} />
      <Laptop strokeWidth={1.75} className="size-5 text-fg-secondary" />
    </span>
  );
}
