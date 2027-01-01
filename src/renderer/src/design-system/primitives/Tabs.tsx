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
  /** `underline` (default) for page sections, `pill` for compact switches. */
  variant?: 'underline' | 'pill';
  size?: 'sm' | 'md';
  /** Accessible name of the tab list. */
  label?: string;
  className?: string;
}

/** Tab list with a sliding indicator. Pair with `TabPanels` or render content yourself. */
export function Tabs({
  value,
  onValueChange,
  items,
  variant = 'underline',
  size = 'md',
  label,
  className,
}: TabsProps) {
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
        'flex items-center',
        variant === 'underline'
          ? 'gap-4'
          : 'max-w-full gap-0.5 overflow-x-auto rounded-md bg-hover p-0.5',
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
              'relative inline-flex shrink-0 items-center gap-1.5 font-medium whitespace-nowrap outline-none select-none',
              'transition-colors duration-(--duration-fast) ease-out disabled:opacity-50',
              'focus-visible:outline-2 focus-visible:outline-ring',
              "[&_svg:not([class*='size-'])]:size-4",
              selected ? 'text-fg' : 'text-fg-muted hover:text-fg-secondary',
              variant === 'underline' && (size === 'sm' ? 'h-8 text-sm' : 'h-10 text-sm'),
              variant === 'pill' &&
                cn(
                  'rounded-sm px-2.5',
                  size === 'sm' ? 'h-control-sm text-sm' : 'h-control-md text-sm',
                ),
            )}
          >
            {selected ? (
              <motion.span
                layoutId={indicatorId}
                transition={reduced ? { duration: 0 } : spring.snappy}
                aria-hidden
                className={cn(
                  'absolute',
                  variant === 'underline'
                    ? 'inset-x-0 -bottom-px h-0.5 rounded-full bg-fg'
                    : 'inset-0 rounded-sm bg-active shadow-sm light:bg-surface light:ring-1 light:ring-line',
                )}
              />
            ) : null}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {item.icon}
              {item.label}
              {item.count !== undefined ? (
                <span className="text-xs font-normal text-fg-muted tabular">{item.count}</span>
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
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: reduced ? 0 : duration.base } }}
          exit={{ opacity: 0, transition: { duration: reduced ? 0 : duration.instant } }}
        >
          {active}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
