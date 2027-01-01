import { ChevronRight } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Accordion as RAccordion } from 'radix-ui';
import { createContext, use, useState, type ReactNode } from 'react';
import { duration, ease } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

const OpenItems = createContext<string[]>([]);

export interface AccordionProps {
  /** `single` keeps at most one item open; `multiple` lets any number open. */
  type?: 'single' | 'multiple';
  value?: string[];
  defaultValue?: string[];
  onValueChange?: (value: string[]) => void;
  children: ReactNode;
  className?: string;
}

/** A list of collapsible rows with chevrons. Children are `AccordionItem`s. */
export function Accordion({
  type = 'multiple',
  value,
  defaultValue = [],
  onValueChange,
  children,
  className,
}: AccordionProps) {
  const [innerValue, setInnerValue] = useState(defaultValue);
  const open = value ?? innerValue;

  const setOpen = (next: string[]) => {
    const resolved = type === 'single' ? next.filter((item) => !open.includes(item)) : next;
    setInnerValue(resolved);
    onValueChange?.(resolved);
  };

  return (
    <RAccordion.Root
      type="multiple"
      value={open}
      onValueChange={setOpen}
      className={cn('flex flex-col', className)}
    >
      <OpenItems value={open}>{children}</OpenItems>
    </RAccordion.Root>
  );
}

export interface AccordionItemProps {
  value: string;
  title: ReactNode;
  icon?: ReactNode;
  /** Right side of the header row (counts, badges). */
  meta?: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}

/** One row of an `Accordion`. */
export function AccordionItem({
  value,
  title,
  icon,
  meta,
  children,
  disabled,
  className,
}: AccordionItemProps) {
  const open = use(OpenItems).includes(value);
  const reduced = useReducedMotion();

  return (
    <RAccordion.Item
      value={value}
      disabled={disabled}
      className={cn('border-b border-line last:border-b-0', className)}
    >
      <RAccordion.Header className="flex">
        <RAccordion.Trigger
          className={cn(
            'group flex h-10 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm font-medium text-fg',
            'transition-colors duration-(--duration-fast) hover:bg-hover disabled:opacity-50',
            "[&_svg:not([class*='size-'])]:size-4",
          )}
        >
          <ChevronRight
            strokeWidth={1.75}
            className="size-3.5 shrink-0 text-fg-muted transition-transform duration-(--duration-base) ease-out group-data-[state=open]:rotate-90"
          />
          {icon ? <span className="flex shrink-0 text-fg-muted">{icon}</span> : null}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {meta ? <span className="shrink-0 text-xs font-normal text-fg-muted">{meta}</span> : null}
        </RAccordion.Trigger>
      </RAccordion.Header>
      <AnimatePresence initial={false}>
        {open ? (
          <RAccordion.Content forceMount asChild>
            <motion.div
              className="overflow-hidden"
              initial={{ height: 0, opacity: 0 }}
              animate={{
                height: 'auto',
                opacity: 1,
                transition: { duration: reduced ? 0 : 0.2, ease: ease.out },
              }}
              exit={{
                height: 0,
                opacity: 0,
                transition: { duration: reduced ? 0 : duration.base, ease: ease.out },
              }}
            >
              <div className="px-2 pb-3 pl-7.5 text-sm text-fg-secondary">{children}</div>
            </motion.div>
          </RAccordion.Content>
        ) : null}
      </AnimatePresence>
    </RAccordion.Item>
  );
}
