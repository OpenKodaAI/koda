import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { quietLink } from '../lib/styles';
import { cn } from '@/shared/lib/cn';

export interface SectionHeadingProps {
  id: string;
  title: string;
  /** The full screen this section summarises: the title is the way in. */
  to: string;
  /** What stands at the end of the line. */
  children?: ReactNode;
}

/** `Tasks ›`: the title of a section opens its screen. */
export function SectionHeading({ id, title, to, children }: SectionHeadingProps) {
  return (
    <header className="flex min-h-7 items-center gap-3">
      <h2 id={id} className="shrink-0 text-base font-semibold text-fg">
        <Link to={to} className={cn(quietLink, 'group inline-flex items-center gap-1')}>
          {title}
          <ChevronRight
            aria-hidden
            strokeWidth={1.75}
            className="size-4 text-fg-muted transition-transform duration-(--duration-fast) ease-out group-hover:translate-x-0.5"
          />
        </Link>
      </h2>
      {children ? <div className="ml-auto flex min-w-0 items-center gap-2">{children}</div> : null}
    </header>
  );
}
