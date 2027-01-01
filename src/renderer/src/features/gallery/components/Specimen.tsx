import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

interface SpecimenProps {
  title: string;
  description?: string;
  children: ReactNode;
  /** Stack children vertically instead of wrapping them in a row. */
  column?: boolean;
  className?: string;
}

/** A labelled example inside a gallery section. */
export function Specimen({ title, description, children, column, className }: SpecimenProps) {
  return (
    <div className="flex flex-col gap-2">
      <div>
        <h3 className="text-sm font-medium">{title}</h3>
        {description ? <p className="text-xs text-fg-muted">{description}</p> : null}
      </div>
      <div
        className={cn(
          'flex gap-3 rounded-lg border border-line bg-surface p-4',
          column ? 'flex-col' : 'flex-wrap items-center',
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}
