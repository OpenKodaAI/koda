import type { ReactNode } from 'react';

export interface PanelSectionProps {
  title: ReactNode;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}

/** Small titled block inside the agent home panel. */
export function PanelSection({ title, count, action, children }: PanelSectionProps) {
  return (
    <section className="flex flex-col gap-1.5">
      <header className="flex items-center gap-1.5 px-2">
        <h3 className="text-2xs font-medium text-fg-muted">{title}</h3>
        {count ? <span className="text-2xs text-fg-faint tabular">{count}</span> : null}
        <span className="flex-1" />
        {action}
      </header>
      {children}
    </section>
  );
}
