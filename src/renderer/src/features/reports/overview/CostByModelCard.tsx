import { useTranslation } from 'react-i18next';
import { ModelIcon } from '@/design-system/brands';
import { ChartLegend, DonutChart, seriesColor } from '@/design-system/charts';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/design-system/primitives';
import type { UsageBreakdownRow, UsageReport } from '@/services';
import { moneyOf, type MoneyBasis } from '../lib/report-utils';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';

export interface CostByModelCardProps {
  rows: UsageBreakdownRow[];
  totals: UsageReport['totals'];
  basis: MoneyBasis;
  names: Names;
  animationKey: string;
}

const SHOWN = 5;

/** A thick donut of cost per model with the total in the middle, and a list legend beside it. */
export function CostByModelCard({
  rows,
  totals,
  basis,
  names,
  animationKey,
}: CostByModelCardProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  // The rows come by billed money; the ring starts with the largest of the kind it shows.
  const sorted = [...rows].sort((a, b) => (moneyOf(b, basis) ?? 0) - (moneyOf(a, basis) ?? 0));
  const rest = sorted.slice(SHOWN);
  const known = rest.flatMap((row) => moneyOf(row, basis) ?? []);
  const items = [
    ...sorted.slice(0, SHOWN).map((row) => ({
      label: names.modelRow(row),
      cost: moneyOf(row, basis),
      text: f.money(moneyOf(row, basis), row),
      share: row.share[basis],
      model: row.sublabel ?? row.id,
    })),
    ...(rest.length > 0
      ? [
          {
            label: t('models.other', { count: rest.length }),
            cost: known.length > 0 ? known.reduce((sum, cost) => sum + cost, 0) : null,
            text: f.money(known.length > 0 ? known.reduce((sum, cost) => sum + cost, 0) : null, {
              unpricedRequests: rest.reduce((sum, row) => sum + row.unpricedRequests, 0),
            }),
            share: rest.reduce((sum, row) => sum + row.share[basis], 0),
            model: undefined,
          },
        ]
      : []),
  ];
  const colored = items.map((item, i) => ({
    ...item,
    color: seriesColor({ name: item.label, values: [] }, i),
  }));

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{t('overview.costByModel')}</CardTitle>
          <CardDescription>{t(`basis.${basis}`)}</CardDescription>
        </div>
      </CardHeader>
      <CardBody className="flex flex-wrap items-center gap-6">
        <DonutChart
          key={`${animationKey}-${basis}`}
          segments={colored.map((item) => ({
            label: item.label,
            value: item.cost ?? 0,
            color: item.color,
          }))}
          size={156}
          formatValue={f.cost}
          label={t('overview.costByModel')}
          center={
            <>
              <span className="text-lg font-semibold text-fg tabular">
                {f.money(moneyOf(totals, basis), totals)}
              </span>
              <span className="text-xs text-fg-muted">{t('overview.total')}</span>
            </>
          }
        />
        <ChartLegend
          layout="list"
          className="min-w-48 flex-1"
          items={colored.map((item) => ({
            name: item.label,
            color: item.color,
            icon: item.model ? (
              <ModelIcon model={item.model} size={14} label={null} color />
            ) : undefined,
            value: item.text,
            share: f.percent(item.share),
          }))}
        />
      </CardBody>
    </Card>
  );
}
