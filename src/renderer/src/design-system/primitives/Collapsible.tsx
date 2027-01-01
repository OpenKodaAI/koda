import { AnimatePresence, motion } from 'motion/react';
import { Collapsible as RCollapsible } from 'radix-ui';
import { isValidElement, useState, type ReactNode } from 'react';
import { duration, ease } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface CollapsibleProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A button-like element, or a function of the open state that returns one. */
  trigger: ReactNode | ((open: boolean) => ReactNode);
  children: ReactNode;
  disabled?: boolean;
  className?: string;
  /** Classes for the animated content wrapper. */
  contentClassName?: string;
}

/** Shows and hides content with a height animation (200ms open, 180ms close). */
export function Collapsible({
  open,
  defaultOpen = false,
  onOpenChange,
  trigger,
  children,
  disabled,
  className,
  contentClassName,
}: CollapsibleProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const isOpen = open ?? innerOpen;

  const setOpen = (next: boolean) => {
    setInnerOpen(next);
    onOpenChange?.(next);
  };

  const triggerNode = typeof trigger === 'function' ? trigger(isOpen) : trigger;

  return (
    <RCollapsible.Root
      open={isOpen}
      onOpenChange={setOpen}
      disabled={disabled}
      className={className}
    >
      {isValidElement(triggerNode) ? (
        <RCollapsible.Trigger asChild>{triggerNode}</RCollapsible.Trigger>
      ) : (
        <RCollapsible.Trigger className="text-left">{triggerNode}</RCollapsible.Trigger>
      )}
      <CollapsibleContent open={isOpen} className={contentClassName}>
        {children}
      </CollapsibleContent>
    </RCollapsible.Root>
  );
}

/** Animated body; must sit inside a Radix Collapsible (or Accordion item) root. */
function CollapsibleContent({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <RCollapsible.Content forceMount asChild>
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
            <div className={cn(className)}>{children}</div>
          </motion.div>
        </RCollapsible.Content>
      ) : null}
    </AnimatePresence>
  );
}
