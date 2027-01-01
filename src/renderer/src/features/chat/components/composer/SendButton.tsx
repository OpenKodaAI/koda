import { ArrowUp, Square } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';

export interface SendButtonProps {
  mode: 'send' | 'queue' | 'stop';
  disabled?: boolean;
  onSend: () => void;
  onStop: () => void;
  kbd: string[];
}

/** Primary circular Send; becomes a Stop square while the agent works and nothing is typed. */
export function SendButton({ mode, disabled, onSend, onStop, kbd }: SendButtonProps) {
  const { t } = useTranslation('chat');
  const reduced = useReducedMotion();
  const stop = mode === 'stop';
  const label = stop
    ? t('common:actions.stop')
    : mode === 'queue'
      ? t('composer.queue')
      : t('common:actions.send');
  return (
    <Tooltip content={label} kbd={stop ? ['esc'] : kbd}>
      <button
        type="button"
        aria-label={label}
        disabled={!stop && disabled}
        onClick={stop ? onStop : onSend}
        className={cn(
          'relative flex size-control-md shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent text-accent-fg shadow-sm',
          'transition-[background-color,opacity,transform] duration-(--duration-fast) ease-out hover:bg-accent-hover active:scale-[0.94]',
          'disabled:pointer-events-none disabled:opacity-30',
        )}
      >
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={stop ? 'stop' : 'send'}
            initial={reduced ? false : { scale: 0.5, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.5, opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="flex"
          >
            {stop ? (
              <Square strokeWidth={0} className="size-3 fill-current" />
            ) : (
              <ArrowUp strokeWidth={2.25} className="size-4" />
            )}
          </motion.span>
        </AnimatePresence>
      </button>
    </Tooltip>
  );
}
