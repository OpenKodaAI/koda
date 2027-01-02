import { Children, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

/**
 * Small facts of an item, parted by dots. What the service did not send is not there. Every fact has
 * its dot before it, and the edge of the box hides the dot of the first one of each line.
 */
export function Facts({ children, className }: { children: ReactNode; className?: string }) {
  const facts = Children.toArray(children);
  if (facts.length === 0) return null;
  return (
    <div className={cn('min-w-0 overflow-hidden text-xs text-fg-muted tabular', className)}>
      <p className="-ms-4 flex flex-wrap items-center gap-y-0.5">
        {facts.map((fact, index) => (
          <span key={index} className="inline-flex max-w-full min-w-0 items-center">
            <span aria-hidden className="w-4 shrink-0 text-center">
              ·
            </span>
            {fact}
          </span>
        ))}
      </p>
    </div>
  );
}

/** A fact that may be long: it is cut before it pushes the others away. */
export function Fact({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 [&_svg]:size-3.5 [&_svg]:shrink-0">
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}
