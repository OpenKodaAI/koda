import { AnimatePresence, motion } from 'motion/react';
import {
  Children,
  isValidElement,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { duration, spring } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface TabItem {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  /** Small number after the label. */
  count?: number;
  disabled?: boolean;
}

export interface TabsProps {
  value: string;
  onValueChange: (value: string) => void;
  items: TabItem[];
  size?: 'sm' | 'md';
  /** Accessible name of the tab list. */
  label?: string;
  className?: string;
}

/** Tab list: a capsule that slides under the chosen one. Pair with `TabPanels` or render content yourself. */
export function Tabs({ value, onValueChange, items, size = 'md', label, className }: TabsProps) {
  const indicatorId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const enabled = items.filter((item) => !item.disabled);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = enabled.findIndex((item) => item.value === value);
    let next: TabItem | undefined;
    if (event.key === 'ArrowRight') next = enabled[(index + 1) % enabled.length];
    else if (event.key === 'ArrowLeft')
      next = enabled[(index - 1 + enabled.length) % enabled.length];
    else if (event.key === 'Home') next = enabled[0];
    else if (event.key === 'End') next = enabled[enabled.length - 1];
    if (!next) return;
    event.preventDefault();
    onValueChange(next.value);
    listRef.current
      ?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)
      ?.focus();
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      className={cn(
        'flex w-fit max-w-full [scrollbar-width:none] items-center overflow-x-auto rounded-full bg-hover p-0.5',
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            data-value={item.value}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onValueChange(item.value)}
            onKeyDown={onKeyDown}
            className={cn(
              'relative inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium whitespace-nowrap outline-none select-none',
              'transition-colors duration-(--duration-fast) ease-out disabled:opacity-50',
              'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
              "[&_svg:not([class*='size-'])]:size-3.5",
              selected ? 'text-fg' : 'text-fg-muted hover:text-fg',
              size === 'sm' ? 'h-6 touch:h-control-sm' : 'h-7 touch:h-control-lg',
            )}
          >
            {selected ? (
              <motion.span
                layoutId={indicatorId}
                transition={reduced ? { duration: 0 } : spring.control}
                aria-hidden
                className="absolute inset-0 rounded-full bg-thumb light:shadow-sm"
              />
            ) : null}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {item.icon}
              {item.label}
              {item.count !== undefined ? (
                <span
                  className={cn(
                    'text-xs font-normal tabular',
                    selected ? 'text-fg-secondary' : 'text-fg-muted',
                  )}
                >
                  {item.count}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export interface TabPanelProps {
  value: string;
  children: ReactNode;
  className?: string;
}

/** Content for one tab; place inside `TabPanels`. */
export function TabPanel({ children, className }: TabPanelProps) {
  return (
    <div role="tabpanel" className={className}>
      {children}
    </div>
  );
}

export interface TabPanelsProps {
  value: string;
  /** `TabPanel` elements; only the one matching `value` renders. */
  children: ReactNode;
  className?: string;
}

/** Shows the `TabPanel` matching `value`, cross-fading between them. */
export function TabPanels({ value, children, className }: TabPanelsProps) {
  const reduced = useReducedMotion();
  const active = Children.toArray(children).find(
    (child): child is ReactElement<TabPanelProps> =>
      isValidElement<TabPanelProps>(child) && child.props.value === value,
  );

  return (
    <div className={cn('relative', className)}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={value}
          initial={{ opacity: 0, y: reduced ? 0 : 6 }}
          animate={{ opacity: 1, y: 0, transition: reduced ? { duration: 0 } : spring.page }}
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : duration.instant } }}
        >
          {active}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
