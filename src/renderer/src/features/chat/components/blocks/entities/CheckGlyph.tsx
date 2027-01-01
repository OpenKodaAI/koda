import { CircleCheck, CircleDashed, CircleMinus, CircleX } from 'lucide-react';
import type { Check } from '@/domain';
import { Spinner } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

/** Status icon for a check, job or pipeline. */
export function CheckGlyph({ status, className }: { status: Check['status']; className?: string }) {
  const base = cn('size-3.5 shrink-0', className);
  switch (status) {
    case 'success':
      return <CircleCheck strokeWidth={1.75} className={cn(base, 'text-success')} aria-hidden />;
    case 'failure':
      return <CircleX strokeWidth={1.75} className={cn(base, 'text-danger')} aria-hidden />;
    case 'running':
      return <Spinner size={14} className={cn(base, 'text-warning')} />;
    case 'queued':
      return <CircleDashed strokeWidth={1.75} className={cn(base, 'text-fg-muted')} aria-hidden />;
    default:
      return <CircleMinus strokeWidth={1.75} className={cn(base, 'text-fg-faint')} aria-hidden />;
  }
}
