import type { ReactNode } from 'react';

export interface DrawerSectionProps {
  title: ReactNode;
  meta?: ReactNode;
  /** Quiet controls on the right of the title. */
  actions?: ReactNode;
  children: ReactNode;
}

/** A titled block inside the task drawer. */
export function DrawerSection({ title, meta, actions, children }: DrawerSectionProps) {
  return (
    <section className="group/section flex flex-col gap-2">
      <div className="flex h-6 items-center gap-2">
        <h3 className="flex items-center gap-2 text-xs font-medium text-fg-muted">
          {title}
          {meta ? <span className="font-normal text-fg-muted tabular">{meta}</span> : null}
        </h3>
        {actions ? <div className="ml-auto flex items-center gap-0.5">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
