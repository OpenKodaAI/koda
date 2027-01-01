import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface PanelSectionProps {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** A titled block in the right panel. */
export function PanelSection({ title, action, children, className }: PanelSectionProps) {
  return (
    <section className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex h-6 items-center justify-between px-1">
        <h2 className="text-2xs font-medium text-fg-muted">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
