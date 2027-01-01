import { useTranslation } from 'react-i18next';
import { Card, CardDescription, CardHeader, CardTitle } from '@/design-system/primitives';
import type { ProviderUsageRow, UsageReport } from '@/services';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';
import { ProviderPlanTile } from './ProviderPlanTile';

export interface ProviderPlansCardProps {
  rows: ProviderUsageRow[];
  totals: UsageReport['totals'];
  names: Names;
}

/** Subscription plans and API spend side by side, one tile per provider. */
export function ProviderPlansCard({ rows, totals, names }: ProviderPlansCardProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const plans = rows.flatMap((row) => row.plan?.costUsd ?? []);

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle>{t('plans.title')}</CardTitle>
          <CardDescription className="tabular">
            {t('plans.billed', { cost: f.money(totals.billedUsd, totals) })}
            {plans.length > 0
              ? ` · ${t('plans.entered', { cost: f.cost(plans.reduce((sum, cost) => sum + cost, 0)) })}`
              : null}
          </CardDescription>
        </div>
      </CardHeader>
      <ul className="flex flex-wrap gap-2 px-4 pb-4">
        {rows.map((row) => (
          <ProviderPlanTile key={row.id} row={row} name={names.providerRow(row)} />
        ))}
      </ul>
    </Card>
  );
}
