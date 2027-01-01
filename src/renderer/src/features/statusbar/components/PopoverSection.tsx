import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface PopoverSectionProps {
  title?: ReactNode;
  /** Right side of the header: a badge, a count or a link. */
  meta?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children?: ReactNode;
}

/** Standard layout for status bar popovers: header, body, optional action footer. */
export function PopoverSection({ title, meta, footer, className, children }: PopoverSectionProps) {
  return (
    <div className="flex flex-col">
      {title ? (
        <header className="flex items-center gap-2 px-3 pt-2.5 pb-2">
          <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{title}</h3>
          {meta}
        </header>
      ) : null}
      {children ? <div className={cn('px-3 pb-3', className)}>{children}</div> : null}
      {footer ? (
        <footer className="flex items-center justify-end gap-1 border-t border-line px-2 py-1.5">
          {footer}
        </footer>
      ) : null}
    </div>
  );
}
