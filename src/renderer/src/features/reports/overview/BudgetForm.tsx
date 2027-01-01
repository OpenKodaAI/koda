import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input, SegmentedControl, toast } from '@/design-system/primitives';
import { useCommand, type UsageReport } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { formatAmount, parseAmount } from '@/shared/lib/format';
import { moneyOf } from '../lib/report-utils';
import { useFormatters } from '../lib/use-formatters';

export interface BudgetFormProps {
  budget: UsageReport['budget'];
  onDone: () => void;
}

type Basis = UsageReport['budget']['basis'];
const PRESETS = [500, 1_000, 1_500];
const MICRO = 1_000_000;

/** Amount, presets and what counts; owns its draft so it resets on every open. */
export function BudgetForm({ budget, onDone }: BudgetFormProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const { monthlyLimitUsd: current } = budget;
  const [value, setValue] = useState(current === null ? '' : formatAmount(current, f.locale));
  const [openedBasis] = useState<Basis>(budget.basis);
  const [basis, setBasis] = useState(openedBasis);
  const save = useCommand('guardrails.setBudget');
  const pending = save.state === 'pending';
  const amount = parseAmount(value, f.locale);
  const invalid = !Number.isFinite(amount) || amount <= 0;
  const projected = moneyOf(budget.projected, basis === 'billable' ? 'billed' : 'equivalent');
  const suggested = projected ? Math.ceil((projected * 1.1) / 50) * 50 : undefined;

  const submit = async (limit: number, enabled: boolean) => {
    const saved = await save.run({
      scope: 'workspace-month',
      limitMicroUsd: Math.round(limit * MICRO),
      ...(basis === openedBasis ? {} : { basis }),
      enabled,
    });
    if (!saved) return;
    toast({
      title: enabled
        ? t('budget.dialog.saved', { amount: f.cost(limit) })
        : t('budget.dialog.removed'),
      tone: 'success',
    });
    onDone();
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid && !pending) void submit(amount, true);
      }}
    >
      <Field
        label={t('budget.dialog.amount')}
        error={value !== '' && invalid ? t('budget.dialog.invalid') : undefined}
        hint={
          projected === null
            ? t('budget.dialog.hintUnknown')
            : t('budget.dialog.hint', { projected: f.cost(projected) })
        }
      >
        <Input
          inputMode="decimal"
          value={value}
          onChange={(event) => setValue(event.target.value.replace(/[^\d.,]/g, ''))}
          leading={<span className="text-fg-muted">{f.currency}</span>}
          trailing={<span className="text-xs text-fg-muted">{t('budget.dialog.perMonth')}</span>}
          autoFocus
        />
      </Field>
      <div className="flex flex-wrap gap-1.5">
        {[...PRESETS, ...(suggested ? [suggested] : [])].map((preset, i) => (
          <Button
            key={i}
            type="button"
            size="sm"
            variant={amount === preset ? 'secondary' : 'outline'}
            onClick={() => setValue(formatAmount(preset, f.locale))}
          >
            {i === PRESETS.length
              ? t('budget.dialog.suggested', { amount: f.wholeCost(preset) })
              : f.wholeCost(preset)}
          </Button>
        ))}
      </div>
      <SegmentedControl<Basis>
        size="sm"
        value={basis}
        onValueChange={setBasis}
        options={(['billable', 'equivalent'] as const).map((id) => ({
          value: id,
          label: t(`budget.dialog.basis.${id}`),
        }))}
        aria-label={t('budget.dialog.basis.label')}
      />
      {save.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(save.error.messageRef)}
        </p>
      ) : null}
      <div className="-mx-5 mt-1 flex gap-2 border-t border-line px-5 pt-3">
        {current === null ? null : (
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => void submit(current, false)}
          >
            {t('budget.dialog.turnOff')}
          </Button>
        )}
        <Button type="button" variant="ghost" className="ml-auto" onClick={onDone}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit" variant="primary" disabled={invalid} loading={pending}>
          {t('common:actions.save')}
        </Button>
      </div>
    </form>
  );
}
