import { CircleCheck } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Trans } from 'react-i18next';
import { fade, useVariants } from '@/design-system/motion';
import { AnsweredBy } from '@/features/phone';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../use-blocks-t';

export interface DecisionResolvedProps {
  /** The request. An approval also says who answered it when that was somewhere else. */
  id?: string;
  title: string;
  option: string;
  danger?: boolean;
  /** Undo is offered for a few seconds after answering. */
  onUndo?: () => void;
}

/** The answered decision collapsed to one line: "✓ You chose Approve · title  Undo". */
export function DecisionResolved({ id, title, option, danger, onUndo }: DecisionResolvedProps) {
  const { t } = useBlocksT();
  const variants = useVariants(fade);
  return (
    <div className="flex min-h-8 max-w-full items-center gap-2 text-sm" aria-live="polite">
      <CircleCheck
        strokeWidth={1.75}
        aria-hidden
        className={cn('size-4 shrink-0', danger ? 'text-danger' : 'text-success')}
      />
      <p className="min-w-0 truncate text-fg-secondary">
        <Trans
          t={t}
          i18nKey="decision.youChose"
          values={{ option }}
          components={{ b: <strong className="font-medium text-fg" /> }}
        />
        <span className="text-fg-muted"> · {title}</span>
      </p>
      {id && !onUndo ? <AnsweredBy approvalId={id} /> : null}
      <AnimatePresence>
        {onUndo ? (
          <motion.button
            type="button"
            variants={variants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onClick={onUndo}
            className="shrink-0 rounded-sm px-1.5 text-xs font-medium text-fg-muted transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
          >
            {t('common:actions.undo')}
          </motion.button>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
