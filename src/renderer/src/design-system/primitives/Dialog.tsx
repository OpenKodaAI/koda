import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Dialog as RDialog } from 'radix-ui';
import { useState, type ReactElement, type ReactNode } from 'react';
import { duration, spring } from '@/design-system/tokens';
import { useHold } from '@/shared/hooks/use-hold';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { IconButton } from './IconButton';
import { handleOpenAutoFocus, type InitialFocus } from './initial-focus';
import { SheetHandle, useSheet } from './sheet';

const widths = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
} as const;

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Optional element that opens the dialog (rendered with `asChild`). */
  trigger?: ReactElement;
  title: ReactNode;
  description?: ReactNode;
  /** sm 384 · md 512 (default) · lg 672 · xl 896. */
  size?: keyof typeof widths;
  /** Buttons, right-aligned in the footer. */
  footer?: ReactNode;
  /** The command of a dialog that closes on success is on its way: the body takes no input. */
  busy?: boolean;
  /**
   * Something runs that closing would end, such as a sign-in in the browser. A click beside the
   * dialog then does nothing: it is often the click that brings the window back to the front.
   */
  stay?: boolean;
  children?: ReactNode;
  /** Accessible label of the close button. */
  closeLabel?: string;
  hideClose?: boolean;
  className?: string;
  /** Classes for the scrolling body. */
  bodyClassName?: string;
  /**
   * What receives focus on open. `auto` (default): the first form field, else the panel itself,
   * so the close button does not light up. `first`: the first tabbable element.
   */
  initialFocus?: InitialFocus;
  /** Escape hatch: call `event.preventDefault()` and focus something yourself. */
  onOpenAutoFocus?: (event: Event) => void;
  /** The same for the end. A dialog without a `trigger` gives the focus to nobody by itself. */
  onCloseAutoFocus?: (event: Event) => void;
}

/** Modal window for focused tasks. It opens with a spring and leaves with a quick fade. */
export function Dialog({
  open,
  defaultOpen = false,
  onOpenChange,
  trigger,
  title,
  description,
  size = 'md',
  footer,
  busy = false,
  stay = false,
  children,
  closeLabel = 'Close',
  hideClose = false,
  className,
  bodyClassName,
  initialFocus = 'auto',
  onOpenAutoFocus,
  onCloseAutoFocus,
}: DialogProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const isOpen = open ?? innerOpen;
  const reduced = useReducedMotion();
  const body = useHold<HTMLDivElement>(busy);

  const setOpen = (next: boolean) => {
    setInnerOpen(next);
    onOpenChange?.(next);
  };
  const sheet = useSheet(() => setOpen(false));

  return (
    <RDialog.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <RDialog.Trigger asChild>{trigger}</RDialog.Trigger> : null}
      <AnimatePresence>
        {isOpen ? (
          <RDialog.Portal forceMount>
            <RDialog.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-50 bg-scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: reduced ? 0 : duration.base } }}
                exit={{ opacity: 0, transition: { duration: reduced ? 0 : duration.fast } }}
              />
            </RDialog.Overlay>
            <RDialog.Content
              asChild
              forceMount
              onOpenAutoFocus={(event) => handleOpenAutoFocus(event, initialFocus, onOpenAutoFocus)}
              {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
              {...(stay ? { onInteractOutside: (event) => event.preventDefault() } : {})}
              {...(description ? {} : { 'aria-describedby': undefined })}
            >
              <motion.div
                className={cn(
                  'fixed inset-0 z-50 m-auto flex h-fit max-h-[85vh] w-[calc(100%-2rem)] flex-col rounded-2xl bg-overlay text-fg shadow-lg outline-none',
                  widths[size],
                  className,
                  sheet?.className,
                )}
                initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: 10 }}
                animate={{
                  opacity: 1,
                  scale: 1,
                  y: 0,
                  transition: reduced
                    ? { duration: 0 }
                    : { ...spring.open, opacity: { duration: duration.base } },
                }}
                exit={{
                  opacity: 0,
                  scale: reduced ? 1 : 0.97,
                  transition: { duration: reduced ? 0 : duration.fast },
                }}
                {...sheet?.motion}
              >
                {sheet ? (
                  <div {...sheet.grip} className="-mb-3 flex h-5 shrink-0 touch-none">
                    <SheetHandle />
                  </div>
                ) : null}
                <header
                  {...sheet?.grip}
                  className={cn('flex items-start gap-3 px-6 pt-5 pb-3', sheet?.grip.className)}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
                    <RDialog.Title className="text-xl">{title}</RDialog.Title>
                    {description ? (
                      <RDialog.Description className="text-sm text-fg-muted">
                        {description}
                      </RDialog.Description>
                    ) : null}
                  </div>
                  {hideClose ? null : (
                    <RDialog.Close asChild>
                      <IconButton label={closeLabel} size="sm" className="-mr-1.5">
                        <X strokeWidth={1.75} />
                      </IconButton>
                    </RDialog.Close>
                  )}
                </header>
                {children ? (
                  <div
                    ref={body}
                    className={cn(
                      'min-h-0 flex-1 overflow-y-auto px-6 pb-5 text-sm',
                      bodyClassName,
                    )}
                  >
                    {children}
                  </div>
                ) : null}
                {footer ? (
                  <footer
                    className={cn(
                      'flex items-center justify-end gap-2 px-6 pb-5',
                      children ? 'pt-2' : 'pt-1',
                      sheet && '*:flex-1',
                    )}
                  >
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

/** Wrap a footer button to close the dialog on click. */
export const DialogClose = RDialog.Close;
