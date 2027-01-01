import type { ReasoningEffort } from '@/domain';
import { cn } from '@/shared/lib/cn';

export interface EffortPillProps {
  effort: ReasoningEffort;
  /** Translated level name; rendered uppercase. */
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}

const tone: Record<ReasoningEffort, string> = {
  none: 'bg-active text-fg-muted',
  minimal: 'bg-active text-fg-muted',
  low: 'bg-active text-fg-muted',
  medium: 'bg-selected text-fg-secondary',
  high: 'bg-selected text-fg',
  xhigh: 'bg-selected text-fg',
  max: 'bg-accent text-accent-fg',
};

/** Uppercase effort label whose weight grows with the level. */
export function EffortPill({ effort, label, size = 'sm', className }: EffortPillProps) {
  return (
    <span
      data-effort={effort}
      className={cn(
        'inline-flex shrink-0 items-center rounded-full font-semibold tracking-wider uppercase',
        size === 'sm' ? 'h-4.5 px-1.5 text-3xs' : 'h-5.5 px-2 text-2xs',
        tone[effort],
        className,
      )}
    >
      {label}
    </span>
  );
}
