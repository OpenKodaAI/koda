import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Collapse } from '@/design-system/motion';
import { cn } from '@/shared/lib/cn';

export interface FoldProps {
  title: string;
  /** What it holds now, in a few quiet words on the same line. */
  value?: ReactNode;
  defaultOpen?: boolean;
  /** Heading level; pick the one that follows the page outline. */
  level?: 2 | 3;
  children: ReactNode;
  /** Classes for what opens. */
  className?: string;
}

/** What few people need: one line that opens in place. */
export function Fold({
  title,
  value,
  defaultOpen = false,
  level = 2,
  children,
  className,
}: FoldProps) {
  const [open, setOpen] = useState(defaultOpen);
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section aria-label={title}>
      <Heading>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="group/fold flex min-h-11 w-full items-center gap-3 rounded-sm text-left text-base text-fg"
        >
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {value ? <span className="truncate text-sm text-fg-muted">{value}</span> : null}
          <ChevronRight
            aria-hidden
            strokeWidth={1.75}
            className={cn(
              'size-4 shrink-0 text-fg-muted transition-transform duration-(--duration-fast) group-hover/fold:text-fg',
              open && 'rotate-90',
            )}
          />
        </button>
      </Heading>
      <Collapse open={open}>
        <div className={cn('flex flex-col gap-5 pt-2 pb-5 pl-4', className)}>{children}</div>
      </Collapse>
    </section>
  );
}
