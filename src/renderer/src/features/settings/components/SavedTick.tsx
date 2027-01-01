import { Check } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { fade, useVariants } from '@/design-system/motion';
import { useSettingsStore } from '../lib/settings-store';

export interface SavedTickProps {
  rowId: string;
}

const VISIBLE_MS = 1600;

/** A quiet "Saved" confirmation that appears next to the row that just changed. */
export function SavedTick({ rowId }: SavedTickProps) {
  const { t } = useTranslation('settings');
  const lastSaved = useSettingsStore((s) => s.lastSaved);
  const clearSaved = useSettingsStore((s) => s.clearSaved);
  const variants = useVariants(fade);
  const at = lastSaved?.id === rowId ? lastSaved.at : undefined;

  useEffect(() => {
    if (at === undefined) return;
    const timer = window.setTimeout(() => clearSaved(at), VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [at, clearSaved]);

  return (
    <AnimatePresence>
      {at !== undefined ? (
        <motion.span
          key={at}
          role="status"
          variants={variants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="inline-flex items-center gap-1 text-xs text-success"
        >
          <Check strokeWidth={2} className="size-3.5" />
          {t('saved')}
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}
