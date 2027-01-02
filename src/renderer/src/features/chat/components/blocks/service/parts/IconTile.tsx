import type { LucideIcon } from 'lucide-react';
import type { ServiceItem } from '@/domain';
import { cn } from '@/shared/lib/cn';

type Tone = NonNullable<ServiceItem['state']>['tone'];

const tones: Record<Tone, string> = {
  neutral: 'bg-control text-fg-muted',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
  ai: 'bg-ai-soft text-ai',
};

/** What stands at the head of an item that has no picture and no person. */
export function IconTile({
  icon: Icon,
  tone = 'neutral',
  detail,
  className,
}: {
  icon: LucideIcon;
  tone?: Tone;
  detail: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center',
        detail ? 'size-10 rounded-xl' : 'size-8 rounded-lg',
        tones[tone],
        className,
      )}
    >
      <Icon strokeWidth={1.75} className={detail ? 'size-5' : 'size-4'} />
    </span>
  );
}
