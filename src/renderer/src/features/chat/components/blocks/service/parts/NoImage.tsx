import type { LucideIcon } from 'lucide-react';
import { cn } from '@/shared/lib/cn';

/** The place of a picture that the service did not send, so the grid keeps its lines. */
export function NoImage({ icon: Icon, className }: { icon: LucideIcon; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex w-full items-center justify-center rounded-lg bg-control text-fg-faint',
        className,
      )}
    >
      <Icon strokeWidth={1.5} className="size-6" />
    </span>
  );
}
