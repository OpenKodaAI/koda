import type { BudgetBasis } from '@koda/contracts/entities/guardrails';
import type { BudgetsContext } from './context';
import { spentIn } from './evaluate';
import type { BudgetRow } from './store';

/** What is left for a run that goes to a host (L09 §5.13 "Host runs"). Null: nothing limits it. */
export interface RemainingBudget {
  runMicroUsd: number | null;
  /** The tokens of models without a price that are left for the run. */
  runTokens: number | null;
  /** The smallest amount left of the budgets of the agent's day and of the month. */
  periodMicroUsd: number | null;
  /** The same with what its tree has spent so far: what the host may count up to. */
  periodTreeMicroUsd: number | null;
  /** What the host counts. The two may count differently: then it counts what costs more. */
  basis: BudgetBasis;
}

export function remainingFor(
  ctx: BudgetsContext,
  { rootRunId, agentId }: { rootRunId: string; agentId: string },
): RemainingBudget {
  const enabled = (row: BudgetRow | undefined) => (row?.enabled ? [row] : []);
  const left = (row: BudgetRow, extra = 0) => {
    const totals = ctx.promised(row, { rootRunId, agentId });
    return Math.max(0, row.limitMicroUsd + extra - (totals ? spentIn(row.basis, totals) : 0));
  };
  const run = enabled(ctx.store.effective('run', agentId));
  const periods = [
    ...enabled(ctx.store.effective('agent-day', agentId)),
    ...enabled(ctx.store.own('workspace-month', null)),
  ];
  const { extraMicroUsd, extraTokens } = ctx.extension(rootRunId);
  const tokens = run.flatMap((row) => {
    if (row.limitTokens === null) return [];
    const used = ctx.totals(row, { rootRunId, agentId })?.tokens ?? 0;
    return [Math.max(0, row.limitTokens + extraTokens - used)];
  });
  const smallest = (amounts: number[]) => (amounts.length ? Math.min(...amounts) : null);
  const basis = [...run, ...periods].some((row) => row.basis === 'equivalent')
    ? 'equivalent'
    : 'billable';
  const period = smallest(periods.map((row) => left(row)));
  const tree = ctx.spend?.spend({ scope: 'run', rootRunId });
  return {
    runMicroUsd: smallest(run.map((row) => left(row, extraMicroUsd))),
    runTokens: smallest(tokens),
    periodMicroUsd: period,
    periodTreeMicroUsd: period === null ? null : period + (tree ? spentIn(basis, tree) : 0),
    basis,
  };
}
