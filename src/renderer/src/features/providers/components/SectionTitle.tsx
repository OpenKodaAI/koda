import type { ReactNode } from 'react';

/** The quiet title of a part of a provider's page, with its one control at the end. */
export function SectionTitle({
  id,
  children,
  action,
}: {
  id: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3">
      <h3 id={id} className="text-sm text-fg-muted">
        {children}
      </h3>
      {action}
    </div>
  );
}
