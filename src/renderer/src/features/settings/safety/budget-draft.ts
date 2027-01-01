import type { Budget } from './types';
import type { InputOf } from '@/services';
import { formatAmount, parseAmount } from '@/shared/lib/format';

/** The monthly budget of the workspace is edited in Reports, next to what was spent. */
export type BudgetKind = Exclude<Budget['scope'], 'workspace-month'>;

/** L09 §3.2: the ranges of `guardrails.setBudget`. */
export const BUDGET_RANGE = {
  run: { min: 0.01, max: 1_000 },
  'agent-day': { min: 0.01, max: 10_000 },
} as const;
export const TOKEN_RANGE = { min: 100_000, max: 100_000_000 } as const;
const MICRO = 1_000_000;

export interface BudgetDraft {
  scope: BudgetKind;
  agentId: string;
  amount: string;
  /** Empty for no token limit; only a run has one. */
  tokens: string;
  basis: Budget['basis'];
}

export function budgetDraft(budget: Budget, locale: string, agentId = ''): BudgetDraft {
  return {
    scope: budget.scope === 'run' ? 'run' : 'agent-day',
    agentId: budget.agentId ?? agentId,
    amount: formatAmount(budget.limitMicroUsd / MICRO, locale),
    tokens: budget.limitTokens === null ? '' : String(budget.limitTokens),
    basis: budget.basis,
  };
}

export function readDraft(draft: BudgetDraft, locale: string) {
  const { min, max } = BUDGET_RANGE[draft.scope];
  const amount = parseAmount(draft.amount, locale);
  const text = draft.tokens.trim();
  const tokens = text === '' ? null : /^\d+$/.test(text) ? Number(text) : Number.NaN;
  return {
    amount,
    amountOk: amount >= min && amount <= max,
    tokens,
    tokensOk:
      draft.scope !== 'run' ||
      tokens === null ||
      (tokens >= TOKEN_RANGE.min && tokens <= TOKEN_RANGE.max),
  };
}

export function budgetInput(
  draft: BudgetDraft,
  locale: string,
  /** Of a budget that is changed. What it says still is not sent, but the amount has to be (R5448). */
  opened?: BudgetDraft,
): InputOf<'guardrails.setBudget'> | undefined {
  const { amount, amountOk, tokens, tokensOk } = readDraft(draft, locale);
  if (!amountOk || !tokensOk) return undefined;
  return {
    scope: draft.scope,
    ...(draft.agentId ? { agentId: draft.agentId as `agt_${string}` } : {}),
    limitMicroUsd: Math.round(amount * MICRO),
    ...(opened?.tokens === draft.tokens
      ? {}
      : { limitTokens: draft.scope === 'run' ? tokens : null }),
    ...(opened?.basis === draft.basis ? {} : { basis: draft.basis }),
  };
}
