import { CircleAlert, CircleCheck, CircleX, Info, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';
import { duration, ease } from '@/design-system/tokens';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { useToasts, type ToastRecord, type ToastTone } from './toast-store';

export {
  MAX_TOASTS,
  toast,
  useToasts,
  type ToastOptions,
  type ToastRecord,
  type ToastTone,
} from './toast-store';

const toneIcon: Record<ToastTone, ReactNode> = {
  neutral: null,
  success: <CircleCheck strokeWidth={1.75} className="size-4 text-success" />,
  danger: <CircleX strokeWidth={1.75} className="size-4 text-danger" />,
  warning: <CircleAlert strokeWidth={1.75} className="size-4 text-warning" />,
  info: <Info strokeWidth={1.75} className="size-4 text-info" />,
};

export interface ToasterProps {
  /** Accessible name of the notification region. */
  label?: string;
  /** Accessible label of each toast's close button. */
  closeLabel?: string;
}

/** Renders the toast stack (bottom-right, above the status bar). Mount once at the app root. */
export function Toaster({ label = 'Notifications', closeLabel = 'Dismiss' }: ToasterProps) {
  const toasts = useToasts((state) => state.toasts);
  const reduced = useReducedMotion();

  return (
    <section
      aria-label={label}
      className="pointer-events-none fixed right-3 bottom-[calc(var(--statusbar-height)+0.75rem)] z-60"
    >
      <ol aria-live="polite" className="flex w-90 max-w-[calc(100vw-1.5rem)] flex-col gap-2">
        <AnimatePresence initial={false} mode="popLayout">
          {toasts.map((record) => (
            <motion.li
              key={record.id}
              layout={!reduced}
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.98 }}
              animate={{
                opacity: 1,
                y: 0,
                scale: 1,
                transition: { duration: reduced ? 0 : duration.slow, ease: ease.out },
              }}
              exit={{
                opacity: 0,
                scale: reduced ? 1 : 0.96,
                transition: { duration: reduced ? 0 : duration.fast },
              }}
              className="pointer-events-auto"
            >
              <ToastCard record={record} closeLabel={closeLabel} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ol>
    </section>
  );
}

function ToastCard({ record, closeLabel }: { record: ToastRecord; closeLabel: string }) {
  const dismiss = useToasts((state) => state.dismiss);
  const [paused, setPaused] = useState(false);
  const icon = toneIcon[record.tone];

  useEffect(() => {
    if (paused || !Number.isFinite(record.duration)) return;
    const timer = window.setTimeout(() => dismiss(record.id), record.duration);
    return () => window.clearTimeout(timer);
  }, [paused, record.duration, record.id, dismiss]);

  return (
    <div
      role={record.tone === 'danger' ? 'alert' : 'status'}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={cn(
        'flex gap-2.5 rounded-lg bg-overlay py-2.5 pr-2 pl-3 text-fg shadow-md',
        record.description ? 'items-start' : 'items-center',
      )}
    >
      {icon ? <span className="flex h-5 shrink-0 items-center">{icon}</span> : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="text-sm font-medium">{record.title}</p>
        {record.description ? <p className="text-xs text-fg-muted">{record.description}</p> : null}
      </div>
      {record.action ? (
        <Button
          size="xs"
          variant="secondary"
          className="mt-px"
          onClick={() => {
            record.action?.onClick();
            dismiss(record.id);
          }}
        >
          {record.action.label}
        </Button>
      ) : null}
      <IconButton
        label={closeLabel}
        size="xs"
        className="-my-px"
        onClick={() => dismiss(record.id)}
      >
        <X strokeWidth={1.75} />
      </IconButton>
    </div>
  );
}
