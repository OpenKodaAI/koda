import { use, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import { StatusLayoutContext } from './status-layout';

export interface PopoverSectionProps {
  title?: ReactNode;
  /** Right side of the header: a badge, a count or a link. */
  meta?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children?: ReactNode;
}

/**
 * Standard layout for status bar popovers: header, body, optional action footer. Unfolded under a
 * row, the row is the header: the title stays for a screen reader only.
 */
export function PopoverSection({ title, meta, footer, className, children }: PopoverSectionProps) {
  const rows = use(StatusLayoutContext) === 'rows';
  return (
    <div className={cn('flex flex-col', rows && 'pt-1 pb-2')}>
      {title ? (
        <header
          className={cn('flex items-center gap-2 px-4', rows ? meta && 'pb-2' : 'pt-3.5 pb-2.5')}
        >
          <h3
            className={rows ? 'sr-only' : 'min-w-0 flex-1 truncate text-base font-medium text-fg'}
          >
            {title}
          </h3>
          {meta}
        </header>
      ) : null}
      {children ? (
        <div className={cn('px-4 pb-4', rows && 'pb-2', className)}>{children}</div>
      ) : null}
      {footer ? (
        <footer className="flex items-center justify-end gap-1 px-3 pb-3">{footer}</footer>
      ) : null}
    </div>
  );
}
