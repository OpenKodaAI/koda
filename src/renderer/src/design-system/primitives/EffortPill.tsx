import type { ReasoningEffort } from '@/domain';
import { cn } from '@/shared/lib/cn';

export interface EffortPillProps {
  effort: ReasoningEffort;
  /** Translated level name. */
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
  ultra: 'bg-accent text-accent-fg',
};

/** One that sends two others to work, as in the drawing of the level. */
const helpers = ['size-1', 'size-0.5 opacity-70', 'size-0.5 opacity-70'];

/**
 * The level of a model as a quiet label that gets brighter with the level. `ultra` is as bright as
 * `max` and has helpers.
 */
export function EffortPill({ effort, label, size = 'sm', className }: EffortPillProps) {
  return (
    <span
      data-effort={effort}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full font-medium',
        size === 'sm' ? 'h-5 px-2 text-2xs' : 'h-6 px-2.5 text-xs',
        tone[effort],
        className,
      )}
    >
      {label}
      {effort === 'ultra' ? (
        <span aria-hidden className="inline-flex items-center gap-0.5">
          {helpers.map((size, index) => (
            <span key={index} className={cn('rounded-full bg-current', size)} />
          ))}
        </span>
      ) : null}
    </span>
  );
}
