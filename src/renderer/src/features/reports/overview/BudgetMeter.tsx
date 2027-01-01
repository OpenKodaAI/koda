import { useTranslation } from 'react-i18next';
import { Meter } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useFormatters } from '../lib/use-formatters';

export interface BudgetMeterProps {
  spent: number;
  /** Null: less than a day of the month has passed. */
  projected: number | null;
  limit: number;
  over: boolean;
}

/** What was spent on one scale with the limit (a line) and the projection (a dashed line). */
export function BudgetMeter({ spent, projected, limit, over }: BudgetMeterProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const scale = Math.max(limit, projected ?? 0, spent) * 1.06;
  const at = (value: number) => ({ left: `${(value / scale) * 100}%` });

  return (
    <div className="relative pt-5 pb-5">
      {projected === null ? null : (
        <span
          className={cn(
            'absolute top-0 -translate-x-full pr-1 text-2xs tabular',
            over ? 'text-warning' : 'text-fg-muted',
          )}
          style={at(projected)}
        >
          {t('budget.projectedShort')}
        </span>
      )}
      <Meter
        value={spent / scale}
        warnAt={over ? 0 : 0.8}
        size="md"
        aria-label={t('budget.title')}
        valueText={t('budget.valueText', { spent: f.cost(spent), limit: f.cost(limit) })}
      />
      <span aria-hidden className="absolute top-4 h-3.5 w-px bg-fg-secondary" style={at(limit)} />
      {projected === null ? null : (
        <span
          aria-hidden
          className={cn(
            'absolute top-4 h-3.5 border-l border-dashed',
            over ? 'border-warning' : 'border-fg-muted',
          )}
          style={at(projected)}
        />
      )}
      <span
        className="absolute bottom-0 -translate-x-full pr-1 text-2xs text-fg-muted tabular"
        style={at(limit)}
      >
        {t('budget.limit')}
      </span>
    </div>
  );
}
