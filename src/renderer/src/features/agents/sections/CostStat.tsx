import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Stat } from '@/design-system/primitives';
import { formatMoney } from '@/shared/lib/format';

export interface CostStatProps {
  label: ReactNode;
  /** Not there while it loads and when nothing answers. */
  cost?: { billedUsd: number | null; equivalentUsd: number | null; partial: boolean };
  className?: string;
}

/**
 * What was billed, with the price of subscription work at API rates on its own line (L21 §5.3, §9).
 * "≥" marks a sum that misses some prices.
 */
export function CostStat({ label, cost, className }: CostStatProps) {
  const { t, i18n } = useTranslation('agents');
  const money = (usd: number | null | undefined) =>
    formatMoney(usd, { partial: cost?.partial }, i18n.language);
  const hint = () => {
    if (!cost || cost.equivalentUsd === 0) return undefined;
    return cost.equivalentUsd === null
      ? t('cost.equivalentUnknown')
      : t('cost.equivalent', { cost: money(cost.equivalentUsd) });
  };
  return <Stat className={className} label={label} value={money(cost?.billedUsd)} hint={hint()} />;
}
