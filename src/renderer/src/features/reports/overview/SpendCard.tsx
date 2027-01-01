import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { ProviderIcon } from '@/design-system/brands';
import { BarChart, ChartLegend, type ChartSeries } from '@/design-system/charts';
import { AnimatedNumber, Card, CardBody, CardTitle } from '@/design-system/primitives';
import type { UsageReport } from '@/services';
import { BasisControl } from '../components/BasisControl';
import { UsageNotes } from '../components/UsageNotes';
import { providerColors } from '../lib/provider-colors';
import { hasBothMoney, moneyOf, pointLabel, type MoneyBasis } from '../lib/report-utils';
import { useFormatters } from '../lib/use-formatters';
import type { Names } from '../lib/use-names';

export interface SpendCardProps {
  report: UsageReport;
  basis: MoneyBasis;
  names: Names;
  animationKey: string;
}

const BY_PROVIDER = { billed: 'billedByProvider', equivalent: 'equivalentByProvider' } as const;

/**
 * Where the money went: what was billed, the API price of subscription work beside it and never
 * added to it, each provider's part, and the days stacked by provider for one kind of money.
 */
export function SpendCard({ report, basis, names, animationKey }: SpendCardProps) {
  const { t } = useTranslation('reports');
  const dates = useDates();
  const f = useFormatters();
  const { totals, byProvider: rows } = report;
  const colors = providerColors(rows);
  const byProvider = BY_PROVIDER[basis];
  // Largest provider at the bottom of each column. No key in a day is no work.
  const series: ChartSeries[] = rows.map((row) => ({
    name: names.providerRow(row),
    values: report.series.map((p) => {
      const value = p[byProvider][row.id];
      return value === undefined ? 0 : value;
    }),
    color: colors.get(row.id),
  }));

  return (
    <Card>
      <CardBody className="grid gap-8 p-5 @2xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <div className="flex flex-col gap-1">
            <span className="text-sm text-fg-secondary">{t('stats.billed')}</span>
            {totals.billedUsd === null ? (
              <span className="text-3xl font-semibold text-fg">{t('unknown')}</span>
            ) : (
              <AnimatedNumber
                value={totals.billedUsd}
                format={(value) => f.money(value, totals)}
                className="text-3xl font-semibold text-fg"
              />
            )}
            {totals.equivalentUsd !== 0 ? (
              <span className="text-sm text-fg-secondary tabular">
                {t('stats.equivalent', { cost: f.money(totals.equivalentUsd, totals) })}
              </span>
            ) : null}
            <UsageNotes usage={totals} className="mt-1" />
          </div>
          <ChartLegend
            layout="list"
            items={rows.map((row) => ({
              name: names.providerRow(row),
              color: colors.get(row.id),
              icon: row.brand ? (
                <ProviderIcon brand={row.brand} size={16} label={null} />
              ) : undefined,
              value: f.money(moneyOf(row, basis), row),
              share: t('spend.share', { share: f.percent(row.share[basis]) }),
              detail: t('spend.tokens', { tokens: f.tokens(row.tokens) }),
            }))}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <CardTitle>{t(`spend.daily.${basis}`)}</CardTitle>
            {hasBothMoney(report) ? <BasisControl value={basis} /> : null}
          </div>
          <BarChart
            key={`${animationKey}-${basis}`}
            stacked
            series={series}
            labels={report.series.map((p) => pointLabel(p.date, report.range, dates))}
            height={300}
            formatValue={f.cost}
            formatTick={f.costTick}
            totalLabel={t('spend.total')}
            label={t(`spend.daily.${basis}`)}
          />
        </div>
      </CardBody>
    </Card>
  );
}
