import { Check } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface StepperStep {
  id: string;
  label: ReactNode;
}

export interface StepperProps {
  steps: StepperStep[];
  /** Id of the current step; earlier steps show as done. */
  current: string;
  /** Makes completed steps clickable to go back. */
  onStepClick?: (id: string) => void;
  /** Accessible name of the list, e.g. "Setup progress". */
  label?: string;
  className?: string;
}

/** Horizontal step indicator for wizards. */
export function Stepper({ steps, current, onStepClick, label, className }: StepperProps) {
  const currentIndex = Math.max(
    0,
    steps.findIndex((step) => step.id === current),
  );

  return (
    <ol aria-label={label} className={cn('flex min-w-0 items-center gap-2', className)}>
      {steps.map((step, index) => {
        const state =
          index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming';
        const marker = (
          <>
            <span
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-full text-2xs font-medium tabular',
                'transition-colors duration-(--duration-base) ease-out',
                state === 'done' && 'bg-accent text-accent-fg',
                state === 'current' && 'bg-accent text-accent-fg ring-4 ring-hover',
                state === 'upcoming' && 'border border-line-strong text-fg-muted',
              )}
            >
              {state === 'done' ? <Check strokeWidth={2.5} className="size-3" /> : index + 1}
            </span>
            <span
              className={cn(
                'truncate text-sm',
                state === 'current'
                  ? 'font-medium text-fg'
                  : state === 'done'
                    ? 'text-fg-secondary'
                    : 'text-fg-muted',
                // A phone has room for the name of one step. The others keep their number.
                state !== 'current' && 'max-sm:sr-only',
              )}
            >
              {step.label}
            </span>
          </>
        );
        return (
          <Fragment key={step.id}>
            <li
              aria-current={state === 'current' ? 'step' : undefined}
              className="flex min-w-0 shrink-0 items-center"
            >
              {state === 'done' && onStepClick ? (
                <button
                  type="button"
                  onClick={() => onStepClick(step.id)}
                  className="-m-1 flex items-center gap-2 rounded-md p-1 hover:bg-hover"
                >
                  {marker}
                </button>
              ) : (
                <span className="flex items-center gap-2">{marker}</span>
              )}
            </li>
            {index < steps.length - 1 ? (
              <li aria-hidden className="flex min-w-4 flex-1">
                <span
                  className={cn(
                    'h-px w-full transition-colors duration-(--duration-slow)',
                    index < currentIndex ? 'bg-fg-muted' : 'bg-line-strong',
                  )}
                />
              </li>
            ) : null}
          </Fragment>
        );
      })}
    </ol>
  );
}
