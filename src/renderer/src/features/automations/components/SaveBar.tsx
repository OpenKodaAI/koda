import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { fadeUp, useVariants } from '@/design-system/motion';

export interface SaveBarProps {
  dirty: boolean;
  /** What is missing before it can be saved. */
  problem?: string | undefined;
  /** What a person has to know before they save, in place of "Unsaved changes". */
  note?: string | undefined;
  saving?: boolean;
  onSave: () => void;
  onDiscard: () => void;
}

/** Floating "Unsaved changes · Discard · Save" bar, shown only when the form is dirty. */
export function SaveBar({ dirty, problem, note, saving, onSave, onDiscard }: SaveBarProps) {
  const { t } = useTranslation('automations');
  const variants = useVariants(fadeUp);
  return (
    <AnimatePresence>
      {dirty ? (
        <motion.div
          key="save"
          variants={variants}
          initial="hidden"
          animate="visible"
          exit="exit"
          role="status"
          className="sticky bottom-4 z-10 mt-6 flex items-center gap-2 rounded-xl border border-line bg-overlay py-2 pr-2 pl-4 shadow-md"
        >
          <span className="size-1.5 rounded-full bg-warning" aria-hidden />
          <span className="flex-1 text-sm text-fg-secondary">
            {problem ?? note ?? t('form.unsaved')}
          </span>
          <Button variant="ghost" size="sm" onClick={onDiscard}>
            {t('common:actions.discard')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={onSave}
            disabled={problem !== undefined}
            loading={saving}
            kbd={['mod', 'S']}
          >
            {t('form.save')}
          </Button>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
