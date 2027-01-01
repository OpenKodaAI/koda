import { useTranslation } from 'react-i18next';
import { SegmentedControl } from '@/design-system/primitives';
import type { MoneyBasis } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';

export interface BasisControlProps {
  value: MoneyBasis;
}

/** The kind of money that the cost charts show. */
export function BasisControl({ value }: BasisControlProps) {
  const { t } = useTranslation('reports');
  const setBasis = useReportsStore((s) => s.setBasis);
  return (
    <SegmentedControl<MoneyBasis>
      size="sm"
      value={value}
      onValueChange={setBasis}
      options={(['billed', 'equivalent'] as const).map((id) => ({
        value: id,
        label: t(`usage.metric.${id}`),
      }))}
      aria-label={t('basis.label')}
    />
  );
}
