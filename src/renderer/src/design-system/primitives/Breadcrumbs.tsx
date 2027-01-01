import { ChevronRight } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '@/shared/lib/cn';

export interface BreadcrumbItem {
  label: ReactNode;
  /** Route path; the last item is always the current page and never a link. */
  to?: string;
  icon?: ReactNode;
  onClick?: () => void;
}

export interface BreadcrumbsProps {
  items: BreadcrumbItem[];
  /** Accessible name of the nav landmark, e.g. "Breadcrumb". */
  label?: string;
  className?: string;
}

const crumb =
  "inline-flex min-w-0 items-center gap-1.5 rounded-sm px-1 [&_svg:not([class*='size-'])]:size-3.5 [&_svg]:shrink-0";

/** Path to the current page: muted ancestors, chevron separators, current page in `fg`. */
export function Breadcrumbs({ items, label, className }: BreadcrumbsProps) {
  return (
    <nav aria-label={label} className={cn('min-w-0', className)}>
      <ol className="flex min-w-0 items-center gap-0.5 text-sm">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          const content = (
            <>
              {item.icon}
              <span className="truncate">{item.label}</span>
            </>
          );
          return (
            <Fragment key={index}>
              <li className={cn('flex min-w-0', last ? 'shrink-0' : 'shrink')}>
                {last ? (
                  <span aria-current="page" className={cn(crumb, 'font-medium text-fg')}>
                    {content}
                  </span>
                ) : item.to ? (
                  <Link
                    to={item.to}
                    onClick={item.onClick}
                    className={cn(crumb, 'text-fg-muted transition-colors hover:text-fg')}
                  >
                    {content}
                  </Link>
                ) : item.onClick ? (
                  <button
                    type="button"
                    onClick={item.onClick}
                    className={cn(crumb, 'text-fg-muted transition-colors hover:text-fg')}
                  >
                    {content}
                  </button>
                ) : (
                  <span className={cn(crumb, 'text-fg-muted')}>{content}</span>
                )}
              </li>
              {last ? null : (
                <li aria-hidden className="flex shrink-0 text-fg-faint">
                  <ChevronRight strokeWidth={1.75} className="size-3.5" />
                </li>
              )}
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
