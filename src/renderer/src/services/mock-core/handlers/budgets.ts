import type { Budget, BudgetScope } from '@koda/contracts/entities/guardrails';
import type { InputOf } from '../../procedures';
import { fail, optionalKey, result, str } from '../kernel';
import type { MockContext, MockHandlers } from './types';

const USD = 1_000_000;
const RANGES: Record<BudgetScope, readonly [number, number]> = {
  run: [USD / 100, 1_000 * USD],
  'agent-day': [USD / 100, 10_000 * USD],
  'workspace-month': [USD, 1_000_000 * USD],
};

function check(input: InputOf<'guardrails.setBudget'>) {
  const { scope, limitMicroUsd, limitTokens } = input;
  const [min, max] = RANGES[scope];
  if (limitMicroUsd < min || limitMicroUsd > max) fail('budget.out_of_range', 'limitMicroUsd');
  if (scope === 'workspace-month' && input.agentId) fail('budget.out_of_range', 'agentId');
  if (
    limitTokens != null &&
    (scope !== 'run' || limitTokens < 100_000 || limitTokens > 100_000_000)
  )
    fail('budget.out_of_range', 'limitTokens');
}

/** What is left of a budget stands beside the spending, so both are read again. */
function changed(ctx: MockContext, id: string, op?: 'delete') {
  ctx.kernel.change('guardrails', id, op);
  return ctx.kernel.change('usage', null, 'invalidate');
}

function setBudget(input: InputOf<'guardrails.setBudget'>, ctx: MockContext) {
  check(input);
  const { scope, limitMicroUsd } = input;
  const { budgets } = ctx.state.policy;
  const agentId = (input.agentId ?? null) as Budget['agentId'];
  const old = budgets.find((row) => row.scope === scope && row.agentId === agentId);
  const base = old ?? budgets.find((row) => row.scope === scope && !row.agentId);
  const row: Budget = {
    id: old?.id ?? ctx.kernel.newId('bud'),
    scope,
    agentId,
    limitMicroUsd,
    limitTokens: input.limitTokens === undefined ? (base?.limitTokens ?? null) : input.limitTokens,
    basis: input.basis ?? base?.basis ?? (scope === 'run' ? 'equivalent' : 'billable'),
    warnRatio: input.warnRatio ?? base?.warnRatio ?? 0.8,
    enabled: input.enabled ?? old?.enabled ?? true,
    seeded: !agentId,
    spentMicroUsd: null,
    state: 'ok',
  };
  const widening =
    !old ||
    limitMicroUsd > old.limitMicroUsd ||
    (!row.enabled && old.enabled) ||
    (old.limitTokens !== null && (row.limitTokens ?? Infinity) > old.limitTokens);
  if (widening && ctx.state.vault.state !== 'unlocked') fail('vault.locked');
  if (old) budgets[budgets.indexOf(old)] = row;
  else budgets.push(row);
  return result(row, changed(ctx, row.id));
}

export const budgetHandlers: MockHandlers = {
  'guardrails.budgets': (input, ctx) =>
    ctx.state.policy.budgets.filter(
      (row) => input.agentId === undefined || !row.agentId || row.agentId === input.agentId,
    ),
  'guardrails.setBudget': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.setBudget', () =>
      setBudget(input as InputOf<'guardrails.setBudget'>, ctx),
    ),
  'guardrails.removeBudget': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'guardrails.removeBudget', () => {
      const id = str(input, 'budgetId');
      const { budgets } = ctx.state.policy;
      const row = budgets.find((candidate) => candidate.id === id);
      if (!row) fail('budget.not_found');
      if (row.seeded) fail('budget.seeded');
      budgets.splice(budgets.indexOf(row), 1);
      return result({ ok: true }, changed(ctx, id, 'delete'));
    }),
};
