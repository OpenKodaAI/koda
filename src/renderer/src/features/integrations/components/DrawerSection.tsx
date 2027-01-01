import type { ReactNode } from 'react';

export interface DrawerSectionProps {
  title: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
}

/** Titled block inside a detail drawer. */
export function DrawerSection({ title, meta, children }: DrawerSectionProps) {
  return (
    <section className="flex flex-col gap-2">
      <header className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-medium text-fg-secondary">{title}</h3>
        {meta ? <span className="text-xs text-fg-muted tabular">{meta}</span> : null}
      </header>
      {children}
    </section>
  );
}
