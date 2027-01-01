import { Laptop } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ProviderIcon } from '@/design-system/brands';
import { Meter } from '@/design-system/primitives';
import type { ProviderUsageRow } from '@/services';
import { useFormatters } from '../lib/use-formatters';

export interface ProviderPlanTileProps {
  row: ProviderUsageRow;
  name: string;
}

/**
 * One provider: what was billed, how it is paid for and, for a plan, its tightest limit and the
 * API price of its work. A plan price is the one the user entered (L21 §9).
 */
export function ProviderPlanTile({ row, name }: ProviderPlanTileProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const { plan } = row;
  const price =
    plan &&
    (plan.monthlyUsd === null
      ? t('plans.notSet')
      : t('plans.price', { price: f.cost(plan.monthlyUsd) }));

  return (
    <li className="flex min-w-32 flex-1 flex-col gap-1 rounded-lg bg-inset px-3.5 py-3">
      <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg">
        {row.brand ? (
          <ProviderIcon brand={row.brand} size={16} label={null} className="shrink-0" />
        ) : (
          <Laptop aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
        )}
        <span className="truncate">{name}</span>
      </span>
      <span className="text-lg font-semibold text-fg tabular">
        <span className="sr-only">{t('stats.billed')} </span>
        {f.money(row.billedUsd, row)}
      </span>
      <span className="text-xs text-fg-muted tabular">
        {plan ? [plan.name, price].join(' · ') : row.local ? t('plans.local') : t('plans.payg')}
      </span>
      {row.equivalentUsd !== 0 ? (
        <span className="text-xs text-fg-muted tabular">
          {t('plans.equivalent', { cost: f.about(f.money(row.equivalentUsd, row)) })}
        </span>
      ) : null}
      {plan?.used === null ? (
        <span className="text-xs text-fg-muted">{t('plans.limitUnknown')}</span>
      ) : plan ? (
        <span className="mt-1 flex items-center gap-2 text-xs text-fg-secondary tabular">
          <Meter
            value={plan.used}
            aria-label={t('plans.limit', { label: plan.limitLabel ?? '' })}
            valueText={f.percent(plan.used)}
            className="flex-1"
          />
          {f.percent(plan.used)}
        </span>
      ) : null}
    </li>
  );
}
