import type { ReactNode } from 'react';

export interface RequestHeadProps {
  icon: ReactNode;
  /** What is asked for ("Needs your decision"). The amber mark says it; a screen reader hears it. */
  kind: string;
  title: string;
  description?: string;
  children?: ReactNode;
}

/** The head of a card that waits for the person: an amber mark, the question and a line about it. */
export function RequestHead({ icon, kind, title, description, children }: RequestHeadProps) {
  return (
    <div className="flex items-start gap-3 max-md:gap-2.5">
      <span
        title={kind}
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning [&_svg]:size-4.5"
      >
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1">
        <p className="sr-only">{kind}</p>
        <h3 className="text-base font-medium wrap-anywhere text-fg max-md:leading-snug">{title}</h3>
        {children}
        {description ? <p className="text-sm text-fg-secondary">{description}</p> : null}
      </div>
    </div>
  );
}
