import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Budget } from './types';
import { Dialog, Field, Input, SegmentedControl } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { formatCost } from '@/shared/lib/format';
import { AgentSelect } from '../components/AgentSelect';
import type { AgentRow } from '../lib/use-agent-rows';
import {
  BUDGET_RANGE,
  TOKEN_RANGE,
  budgetDraft,
  budgetInput,
  readDraft,
  type BudgetKind,
} from './budget-draft';
import { CommandError } from './CommandError';
import { DialogActions } from './DialogActions';

export interface BudgetDialogProps {
  /** The budgets for every agent: what a new one starts from. */
  defaults: readonly Budget[];
  /** The budget to change; leave it out to give one agent its own. */
  budget?: Budget;
  /** Budgets that agents have already; saving for the same agent replaces its own. */
  taken?: readonly Budget[];
  title: string;
  agents: readonly AgentRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The limit of a run or of an agent's day, and what counts towards it. */
export function BudgetDialog(props: BudgetDialogProps) {
  const { defaults, budget, taken = [], title, agents, open, onOpenChange } = props;
  const { t, i18n } = useTranslation('settings');
  const locale = i18n.language;
  const form = useId();
  const save = useCommand('guardrails.setBudget');
  const start = budget ?? defaults.find((row) => row.scope === 'agent-day') ?? defaults[0];
  const [opened] = useState(() => start && budgetDraft(start, locale, budget ? '' : agents[0]?.id));
  const [draft, setDraft] = useState(opened);
  if (!draft) return null;

  const change = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const { amountOk, tokensOk } = readDraft(draft, locale);
  const input = budgetInput(draft, locale, budget && opened);
  const range = BUDGET_RANGE[draft.scope];
  const number = new Intl.NumberFormat(locale).format;
  const pick = (scope: BudgetKind) => {
    const from = defaults.find((row) => row.scope === scope);
    if (from) setDraft(budgetDraft(from, locale, draft.agentId));
  };
  const replaces = taken.some((row) => row.agentId === draft.agentId && row.scope === draft.scope);
  const submit = async () => {
    if (!input || save.state === 'pending') return;
    if (await save.run(input)) onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      busy={save.state === 'pending'}
      closeLabel={t('common:actions.close')}
      footer={
        <DialogActions
          form={form}
          label={t('common:actions.save')}
          pending={save.state === 'pending'}
          disabled={!input}
          onCancel={() => onOpenChange(false)}
        />
      }
    >
      <form
        id={form}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {budget ? null : (
          <>
            <Field
              label={t('safety.rule.agent')}
              hint={replaces ? t('safety.budgets.replaces') : undefined}
            >
              <AgentSelect
                agents={agents}
                value={draft.agentId}
                onChange={(agentId) => change({ agentId })}
              />
            </Field>
            <SegmentedControl<BudgetKind>
              value={draft.scope}
              onValueChange={pick}
              aria-label={t('safety.budgets.scopeLabel')}
              options={(['agent-day', 'run'] as const).map((value) => ({
                value,
                label: t(`safety.budgets.scope.${value}`),
              }))}
            />
          </>
        )}
        <Field
          label={t('safety.budgets.amount')}
          error={
            amountOk
              ? undefined
              : t('number.range', {
                  min: formatCost(range.min, locale),
                  max: formatCost(range.max, locale),
                })
          }
        >
          <Input
            inputMode="decimal"
            autoComplete="off"
            value={draft.amount}
            trailing={<span className="text-xs text-fg-muted">USD</span>}
            onChange={(event) => change({ amount: event.target.value })}
          />
        </Field>
        {draft.scope === 'run' ? (
          <Field
            label={t('safety.budgets.tokens')}
            hint={t('safety.budgets.tokensHint')}
            error={
              tokensOk
                ? undefined
                : t('number.range', {
                    min: number(TOKEN_RANGE.min),
                    max: number(TOKEN_RANGE.max),
                  })
            }
          >
            <Input
              inputMode="numeric"
              autoComplete="off"
              value={draft.tokens}
              onChange={(event) => change({ tokens: event.target.value })}
            />
          </Field>
        ) : null}
        <Field
          label={t('safety.budgets.basisLabel')}
          hint={t(`safety.budgets.basisHint.${draft.basis}`)}
        >
          <SegmentedControl<Budget['basis']>
            value={draft.basis}
            onValueChange={(basis) => change({ basis })}
            aria-label={t('safety.budgets.basisLabel')}
            options={(['billable', 'equivalent'] as const).map((value) => ({
              value,
              label: t(`safety.budgets.basis.${value}`),
            }))}
          />
        </Field>
        <CommandError error={save.error} />
      </form>
    </Dialog>
  );
}
