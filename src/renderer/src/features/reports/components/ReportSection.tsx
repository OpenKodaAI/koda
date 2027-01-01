import { useId, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface ReportSectionProps {
  title: string;
  /** What the numbers are, in a few quiet words beside the title. */
  detail?: ReactNode;
  /** Small controls on the right. */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** One question of a report and its answer, straight on the page: no box around it. */
export function ReportSection({ title, detail, actions, className, children }: ReportSectionProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn('flex min-w-0 flex-col gap-5', className)}>
      <div className="flex min-h-control-md flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
          <h2 id={id} className="text-base text-fg">
            {title}
          </h2>
          {detail ? <span className="text-sm text-fg-muted tabular">{detail}</span> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
