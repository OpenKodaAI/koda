import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InfoTip, Input, Meter, Skeleton, toast } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { formatAmount, formatCost, parseAmount } from '@/shared/lib/format';
import { useDraft } from '../store/draft-context';

const MICRO = 1_000_000;
/** L09 §5.13: the range of an `agent-day` budget, in USD. */
const RANGE = { min: 0.01, max: 10_000 };

/**
 * The `agent-day` budget of one agent (L09 §5.13). It is no field of the agent, so it is saved by
 * itself and not with the save bar.
 */
export function DayBudget() {
  const { t, i18n } = useTranslation('agents');
  const id = useId();
  const locale = i18n.language;
  const agentId = useDraft((state) => state.draft.coreId);
  const query = useQuery('guardrails.budgets', { agentId });
  const save = useCommand('guardrails.setBudget');
  const drop = useCommand('guardrails.removeBudget');
  const [typed, setTyped] = useState<string>();
  const local = useDataLayer().target !== 'pwa';

  const rows = (query.data ?? []).filter((row) => row.scope === 'agent-day');
  const own = rows.find((row) => row.agentId === agentId);
  const row = own ?? rows.find((item) => item.agentId === null);
  const money = (micro: number) => formatCost(micro / MICRO, locale);
  const stored = own ? formatAmount(own.limitMicroUsd / MICRO, locale) : '';
  const text = typed ?? stored;
  const amount = parseAmount(text, locale);
  const valid = amount >= RANGE.min && amount <= RANGE.max;
  const outside = text !== '' && !valid;
  const pending = save.state === 'pending' || drop.state === 'pending';
  const error = save.error ?? drop.error;

  const submit = async () => {
    if (!valid || pending) return;
    const saved = await save.run({
      scope: 'agent-day',
      agentId,
      limitMicroUsd: Math.round(amount * MICRO),
      enabled: true,
    });
    if (!saved) return;
    setTyped(undefined);
    toast({ tone: 'success', title: t('limits.day.saved') });
  };
  const remove = async () => {
    if (!own || pending || !(await drop.run({ budgetId: own.id }))) return;
    setTyped(undefined);
    toast({ tone: 'success', title: t('limits.day.removed') });
  };

  return (
    <section className="flex flex-col gap-2" aria-label={t('limits.day.title')}>
      {query.status === 'loading' ? (
        <Skeleton lines={2} />
      ) : !query.data ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-fg-secondary">
          {t('limits.day.unavailable')}
          <Button size="sm" onClick={query.refetch}>
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {local ? (
            <>
              <div className="group/tip flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2">
                <span className="flex min-w-40 flex-1 items-center gap-2 text-base">
                  <label htmlFor={id}>{t('limits.day.title')}</label>
                  <InfoTip>{t('limits.day.saveNow')}</InfoTip>
                </span>
                {own ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => void remove()}
                  >
                    {t('limits.day.remove')}
                  </Button>
                ) : null}
                <Input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  value={text}
                  invalid={outside}
                  placeholder={t('limits.day.placeholder')}
                  trailing={<span className="text-sm text-fg-muted">USD</span>}
                  containerClassName="w-32"
                  onChange={(event) => setTyped(event.target.value)}
                />
                {/* Saved by itself, so its button comes with a new amount. */}
                {text !== '' && (text !== stored || !own?.enabled) ? (
                  <Button
                    type="submit"
                    size="sm"
                    variant="secondary"
                    aria-label={t('limits.day.save')}
                    disabled={!valid || pending}
                  >
                    {t('common:actions.save')}
                  </Button>
                ) : null}
              </div>
              {outside ? (
                <p role="alert" className="text-xs text-danger">
                  {t('limits.range', {
                    min: formatCost(RANGE.min, locale),
                    max: formatCost(RANGE.max, locale),
                  })}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {translateMessage(error.messageRef)}
                </p>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-fg-muted">{t('limits.day.localOnly')}</p>
          )}
          <div className="flex flex-col gap-2 text-sm text-fg-muted">
            <p className="flex items-baseline gap-4">
              <span className="flex-1">
                {!row
                  ? t('limits.day.none')
                  : !row.enabled
                    ? t('limits.day.off')
                    : t(own ? 'limits.day.own' : 'limits.day.common', {
                        amount: money(row.limitMicroUsd),
                      })}
              </span>
              {row && row.spentMicroUsd !== null ? (
                <span className="shrink-0 tabular">
                  {t('limits.day.spent', { amount: money(row.spentMicroUsd) })}
                </span>
              ) : null}
            </p>
            {row?.enabled && row.spentMicroUsd !== null && row.limitMicroUsd > 0 ? (
              <Meter value={row.spentMicroUsd / row.limitMicroUsd} size="sm" />
            ) : null}
          </div>
        </form>
      )}
    </section>
  );
}
