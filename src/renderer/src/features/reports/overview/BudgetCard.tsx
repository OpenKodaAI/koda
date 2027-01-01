import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AnimatedNumber, Button } from '@/design-system/primitives';
import { ReportSection } from '../components/ReportSection';
import type { UsageReport } from '@/services';
import { cn } from '@/shared/lib/cn';
import { moneyOf } from '../lib/report-utils';
import { useReportsStore } from '../lib/reports-store';
import { useFormatters } from '../lib/use-formatters';
import { BudgetMeter } from './BudgetMeter';

export interface BudgetCardProps {
  budget: UsageReport['budget'];
}

/**
 * The calendar month against its limit, in the one kind of money the limit counts, with a dashed
 * marker where the month will land.
 */
export function BudgetCard({ budget }: BudgetCardProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const setOpen = useReportsStore((s) => s.setBudgetDialogOpen);
  const { monthlyLimitUsd: limit, basis } = budget;
  const kind = basis === 'billable' ? 'billed' : 'equivalent';
  const spent = moneyOf(budget.spent, kind);
  const projected = moneyOf(budget.projected, kind);
  const over = limit !== null && projected !== null && projected > limit;

  return (
    <ReportSection
      title={t('budget.title')}
      actions={
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {t('budget.set')}
        </Button>
      }
    >
      {limit === null ? (
        <p className="text-sm text-fg-muted">{t('budget.none')}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-baseline gap-1.5">
              {spent === null ? (
                <span className="text-2xl text-fg">{t('unknown')}</span>
              ) : (
                <AnimatedNumber
                  value={spent}
                  format={f.cost}
                  className="text-2xl tracking-tight text-fg"
                />
              )}
              <span className="text-sm text-fg-muted tabular">
                {t('budget.of', { limit: f.wholeCost(limit) })}
              </span>
            </div>
            <span className="text-sm text-fg-muted">{t(`budget.kind.${kind}`)}</span>
          </div>

          {spent === null ? null : (
            <BudgetMeter spent={spent} projected={projected} limit={limit} over={over} />
          )}

          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="flex flex-col gap-0.5">
              <dt className="text-fg-muted">{t('budget.projected')}</dt>
              <dd className={cn('tabular', over ? 'text-warning' : 'text-fg')}>
                {projected === null ? t('projection_not_enough_data') : f.cost(projected)}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-fg-muted">{t('budget.left')}</dt>
              <dd className="text-fg tabular">
                {f.cost(spent === null ? null : Math.max(0, limit - spent))}
              </dd>
            </div>
          </dl>

          {over ? (
            <p className="flex items-start gap-2 text-sm text-warning">
              <TriangleAlert strokeWidth={1.75} className="mt-0.5 size-4 shrink-0" />
              {t('budget.overWarning', { amount: f.cost(projected - limit) })}
            </p>
          ) : null}
        </div>
      )}
    </ReportSection>
  );
}
