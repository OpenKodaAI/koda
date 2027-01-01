import { motion } from 'motion/react';
import { useId, type ReactNode } from 'react';
import { spring } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';

export interface PageNavItem<T extends string> {
  id: T;
  label: string;
  /** Some room above it: another kind of pages starts here. */
  apart?: boolean;
  /** Nothing of interest there now, such as a page without results of the search. */
  faint?: boolean;
  /** A sign after the word, such as the dot of unsaved changes. */
  mark?: ReactNode;
}

export interface PageNavProps<T extends string> {
  label: string;
  items: readonly PageNavItem<T>[];
  /** The open page; none while the page shows something of its own. */
  value: T | null;
  onSelect: (id: T) => void;
  /** One line to swipe, for a narrow page. */
  compact?: boolean;
}

/** The pages inside a page as plain words; a small mark glides to the open one. */
export function PageNav<T extends string>({
  label,
  items,
  value,
  onSelect,
  compact = false,
}: PageNavProps<T>) {
  const mark = useId();
  return (
    <nav
      aria-label={label}
      className={cn(
        'shrink-0',
        compact
          ? '[scrollbar-width:none] overflow-x-auto px-6 pb-2'
          : 'w-[14em] overflow-y-auto py-2 pl-6 text-base',
      )}
    >
      <ul className={cn('flex', compact ? 'gap-5' : 'flex-col')}>
        {items.map((item) => {
          const current = item.id === value;
          return (
            <li key={item.id} className={cn('relative', !compact && item.apart && 'mt-5')}>
              {current ? (
                <motion.span
                  aria-hidden
                  layoutId={mark}
                  transition={spring.control}
                  className={cn(
                    'absolute rounded-full bg-fg',
                    compact ? 'inset-x-0 bottom-0 h-0.5' : 'top-1/2 left-0 -mt-2 h-4 w-0.5',
                  )}
                />
              ) : null}
              <button
                type="button"
                aria-current={current ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
                className={cn(
                  'flex h-9 items-center gap-2 rounded-sm whitespace-nowrap transition-colors duration-(--duration-fast)',
                  compact ? 'text-sm' : 'w-full pl-4 text-left',
                  current ? 'font-medium text-fg' : 'text-fg-muted hover:text-fg',
                  item.faint && 'text-fg-faint',
                )}
              >
                <span className="truncate">{item.label}</span>
                {item.mark}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
