import type { ReactNode } from 'react';
import { Button } from '@/design-system/primitives';

export interface StepFrameProps {
  title: ReactNode;
  /** One short line under the title. */
  line?: ReactNode;
  /** What is above the title: faces or the logo. */
  hero?: ReactNode;
  children?: ReactNode;
  primaryLabel: string;
  onPrimary: () => void;
  primaryDisabled?: boolean;
  /** The quiet way on, under the button ("I'll do this later"). */
  secondaryLabel?: string;
  onSecondary?: () => void;
}

/**
 * What every step looks like: something to see, a title, one thing to do and one button. The
 * button keeps its place from step to step.
 */
export function StepFrame({
  title,
  line,
  hero,
  children,
  primaryLabel,
  onPrimary,
  primaryDisabled,
  secondaryLabel,
  onSecondary,
}: StepFrameProps) {
  return (
    <>
      <div className="flex flex-1 flex-col items-center justify-center gap-8 py-6">
        {hero}
        <div className="flex flex-col items-center gap-2 text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-balance text-fg">{title}</h1>
          {line ? <p className="max-w-sm text-base text-balance text-fg-muted">{line}</p> : null}
        </div>
        {children}
      </div>
      <div className="flex h-28 shrink-0 flex-col items-center gap-1.5">
        <Button
          variant="primary"
          size="lg"
          className="w-64 max-w-full"
          disabled={primaryDisabled}
          onClick={onPrimary}
        >
          {primaryLabel}
        </Button>
        {secondaryLabel ? (
          <Button variant="ghost" onClick={onSecondary}>
            {secondaryLabel}
          </Button>
        ) : null}
      </div>
    </>
  );
}
