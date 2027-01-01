import { useTranslation } from 'react-i18next';
import { ReportSection } from '../components/ReportSection';
import type { ProviderUsageRow } from '@/services';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';
import { ProviderPlanTile } from './ProviderPlanTile';

export interface ProviderPlansCardProps {
  rows: ProviderUsageRow[];
  names: Names;
}

/** The subscription plans, each with how much of its limit is used. */
export function ProviderPlansCard({ rows, names }: ProviderPlansCardProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const prices = rows.flatMap((row) => row.plan?.costUsd ?? []);

  return (
    <ReportSection
      title={t('plans.title')}
      detail={
        prices.length > 0
          ? t('plans.entered', { cost: f.cost(prices.reduce((sum, cost) => sum + cost, 0)) })
          : undefined
      }
    >
      <ul className="grid gap-x-12 gap-y-6 @2xl:grid-cols-2">
        {rows.map((row) => (
          <ProviderPlanTile key={row.id} row={row} name={names.providerRow(row)} />
        ))}
      </ul>
    </ReportSection>
  );
}
