import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReasoningEffort } from '@/domain';

/** Translated reasoning effort level names, for `EffortSlider` and `EffortPill`. */
export function useEffortLabels(): Record<ReasoningEffort, string> {
  const { t } = useTranslation('common');
  return useMemo(
    () => ({
      none: t('effort.none'),
      minimal: t('effort.minimal'),
      low: t('effort.low'),
      medium: t('effort.medium'),
      high: t('effort.high'),
      xhigh: t('effort.xhigh'),
      max: t('effort.max'),
      ultra: t('effort.ultra'),
    }),
    [t],
  );
}

/** What a level does besides thinking, for the line under an `EffortSlider` (L04 §5.6). */
export function useEffortNotes(): Partial<Record<ReasoningEffort, string>> {
  const { t } = useTranslation('common');
  return useMemo(() => ({ ultra: t('effort.ultra_note') }), [t]);
}
