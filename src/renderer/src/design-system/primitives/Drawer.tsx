import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Dialog as RDialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { duration, ease } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { IconButton } from './IconButton';
import { handleOpenAutoFocus, type InitialFocus } from './initial-focus';

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  /** Panel width in px (capped to the viewport). Default 420. */
  width?: number;
  /** Replaces the default title row (keep a `title` for the accessible name). */
  header?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  closeLabel?: string;
  className?: string;
  bodyClassName?: string;
  /**
   * What receives focus on open. `auto` (default): the first form field, else the panel itself,
   * so the close button does not light up. `first`: the first tabbable element.
   */
  initialFocus?: InitialFocus;
  /** Escape hatch: call `event.preventDefault()` and focus something yourself. */
  onOpenAutoFocus?: (event: Event) => void;
}

/** Right-side sheet over the page for details and secondary flows. Slides in over 240ms. */
export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  width = 420,
  header,
  footer,
  children,
  closeLabel = 'Close',
  className,
  bodyClassName,
  initialFocus = 'auto',
  onOpenAutoFocus,
}: DrawerProps) {
  const reduced = useReducedMotion();

  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <RDialog.Portal forceMount>
            <RDialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-50 bg-scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: reduced ? 0 : duration.slow } }}
                exit={{ opacity: 0, transition: { duration: reduced ? 0 : duration.base } }}
              />
            </RDialog.Overlay>
            <RDialog.Content
              asChild
              forceMount
              onOpenAutoFocus={(event) => handleOpenAutoFocus(event, initialFocus, onOpenAutoFocus)}
              {...(description ? {} : { 'aria-describedby': undefined })}
            >
              <motion.div
                style={{ width }}
                className={cn(
                  'fixed inset-y-2 right-2 z-50 flex max-w-[calc(100vw-1rem)] flex-col rounded-xl bg-overlay text-fg shadow-lg outline-none',
                  className,
                )}
                initial={reduced ? { opacity: 0 } : { x: '100%', opacity: 0 }}
                animate={{
                  x: 0,
                  opacity: 1,
                  transition: { duration: reduced ? 0 : duration.slow, ease: ease.out },
                }}
                exit={
                  reduced
                    ? { opacity: 0, transition: { duration: 0 } }
                    : {
                        x: '100%',
                        opacity: 0,
                        transition: { duration: duration.base, ease: ease.inOut },
                      }
                }
              >
                {header ?? (
                  <header className="flex min-h-12 items-center gap-3 border-b border-line px-4 py-2">
                    <div className="flex min-w-0 flex-1 flex-col">
                      {title ? (
                        <RDialog.Title className="truncate text-base font-medium">
                          {title}
                        </RDialog.Title>
                      ) : null}
                      {description ? (
                        <RDialog.Description className="truncate text-xs text-fg-muted">
                          {description}
                        </RDialog.Description>
                      ) : null}
                    </div>
                    <RDialog.Close asChild>
                      <IconButton label={closeLabel} size="sm" className="-mr-1">
                        <X strokeWidth={1.75} />
                      </IconButton>
                    </RDialog.Close>
                  </header>
                )}
                {header && title ? (
                  <RDialog.Title className="sr-only">{title}</RDialog.Title>
                ) : null}
                <div className={cn('min-h-0 flex-1 overflow-y-auto p-4 text-sm', bodyClassName)}>
                  {children}
                </div>
                {footer ? (
                  <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
                    {footer}
                  </footer>
                ) : null}
              </motion.div>
            </RDialog.Content>
          </RDialog.Portal>
        ) : null}
      </AnimatePresence>
    </RDialog.Root>
  );
}

/** Wrap a button to close the drawer on click. */
export const DrawerClose = RDialog.Close;
