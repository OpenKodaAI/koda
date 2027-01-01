import type { ReactNode } from 'react';
import { InfoTip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface SettingRowProps {
  title: ReactNode;
  /** What the row is about, for a list where each row is a different thing. */
  icon?: ReactNode;
  /** What the reader must see: a state, a cost or a risk. */
  description?: ReactNode;
  /** Background, behind a mark after the title. */
  info?: ReactNode;
  control: ReactNode;
  className?: string;
}

/** A word on the left and its control on the right, straight on the page. */
export function SettingRow({
  title,
  icon,
  description,
  info,
  control,
  className,
}: SettingRowProps) {
  return (
    <div data-tip-host className={cn('group/tip flex min-h-12 items-center gap-4 py-1', className)}>
      {icon ? (
        <span aria-hidden className="flex shrink-0 text-fg-muted [&_svg]:size-4.5">
          {icon}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-base">
          <span>{title}</span>
          <InfoTip>{info}</InfoTip>
        </span>
        {description ? <span className="text-sm text-fg-muted">{description}</span> : null}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}
