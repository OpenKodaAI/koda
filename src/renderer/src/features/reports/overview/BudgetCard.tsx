import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  AnimatedNumber,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
} from '@/design-system/primitives';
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
    <Card>
      <CardHeader className="items-center">
        <CardTitle>{t('budget.title')}</CardTitle>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {t('budget.set')}
        </Button>
      </CardHeader>
      {limit === null ? (
        <CardBody>
          <p className="text-sm text-fg-muted">{t('budget.none')}</p>
        </CardBody>
      ) : (
        <CardBody className="flex flex-col gap-4">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-baseline gap-1.5">
              {spent === null ? (
                <span className="text-2xl font-semibold text-fg">{t('unknown')}</span>
              ) : (
                <AnimatedNumber
                  value={spent}
                  format={f.cost}
                  className="text-2xl font-semibold tracking-tight text-fg"
                />
              )}
              <span className="text-sm text-fg-muted tabular">
                {t('budget.of', { limit: f.wholeCost(limit) })}
              </span>
            </div>
            <span className="text-xs text-fg-muted">{t(`budget.kind.${kind}`)}</span>
          </div>

          {spent === null ? null : (
            <BudgetMeter spent={spent} projected={projected} limit={limit} over={over} />
          )}

          <dl className="grid grid-cols-2 gap-3 text-xs">
            <div className="flex flex-col gap-0.5">
              <dt className="text-fg-muted">{t('budget.projected')}</dt>
              <dd className={cn('font-medium tabular', over ? 'text-warning' : 'text-fg')}>
                {projected === null ? t('projection_not_enough_data') : f.cost(projected)}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-fg-muted">{t('budget.left')}</dt>
              <dd className="font-medium text-fg tabular">
                {f.cost(spent === null ? null : Math.max(0, limit - spent))}
              </dd>
            </div>
          </dl>

          {over ? (
            <p className="flex items-start gap-2 rounded-md bg-warning-soft px-2.5 py-2 text-xs text-warning">
              <TriangleAlert strokeWidth={1.75} className="mt-px size-3.5 shrink-0" />
              {t('budget.overWarning', { amount: f.cost(projected - limit) })}
            </p>
          ) : null}
        </CardBody>
      )}
    </Card>
  );
}
