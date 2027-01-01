import type { ReactNode } from 'react';
import { InfoTip } from '@/design-system/primitives';

export interface SectionHeadingProps {
  id: string;
  title: ReactNode;
  /** What the section is about, for who asks. */
  hint?: ReactNode;
  /** Leading mark (brand logo, mascot). */
  icon?: ReactNode;
  /** Small controls on the right. */
  actions?: ReactNode;
}

/** Quiet heading above a card of rows: muted title, what it means in an info tip, actions on the right. */
export function SectionHeading({ id, title, hint, icon, actions }: SectionHeadingProps) {
  return (
    <div className="flex min-h-7 items-center gap-3 px-1">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <h2 id={id} className="flex items-center gap-1.5 text-xs font-medium text-fg-secondary">
          {icon}
          {title}
        </h2>
        {hint ? <InfoTip>{hint}</InfoTip> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}
