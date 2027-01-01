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
 * One plan: its name and price, its tightest limit and the API price of its work. A plan price is
 * the one the user entered (L21 §9).
 */
export function ProviderPlanTile({ row, name }: ProviderPlanTileProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const { plan } = row;
  if (!plan) return null;
  const price =
    plan.monthlyUsd === null
      ? t('plans.notSet')
      : t('plans.price', { price: f.cost(plan.monthlyUsd) });
  const worth =
    row.equivalentUsd === 0
      ? []
      : [t('plans.equivalent', { cost: f.about(f.money(row.equivalentUsd, row)) })];

  return (
    <li className="flex min-w-0 items-center gap-4">
      {row.brand ? (
        <ProviderIcon brand={row.brand} size={24} label={null} className="shrink-0" />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="truncate text-base text-fg">
            {name} <span className="text-fg-muted">{plan.name}</span>
          </span>
          <span className="shrink-0 text-sm text-fg-muted tabular">
            {plan.used === null ? t('plans.limitUnknown') : f.percent(plan.used)}
          </span>
        </div>
        {plan.used === null ? null : (
          <Meter
            value={plan.used}
            aria-label={t('plans.limit', { label: plan.limitLabel ?? '' })}
            valueText={f.percent(plan.used)}
          />
        )}
        <span className="truncate text-sm text-fg-muted tabular">
          {[price, ...worth].join(' · ')}
        </span>
      </div>
    </li>
  );
}
