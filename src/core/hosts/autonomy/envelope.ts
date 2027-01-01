import { either, type HeldEnvelope } from '../ledger/held';
import { shareOf } from '../ledger/envelopes';
import type { AutonomyDeps, HostBudget } from './ports';

/**
 * What a host may spend by itself (L24b §5.33.7). In the period that runs it is the smaller of its
 * share and what is left, because this desktop and the other hosts have spent of the same budget.
 * Every period after it begins with the whole share.
 */
export function envelopeOf(
  { budgets }: Pick<AutonomyDeps, 'budgets'>,
  host: { id: string; pct: number },
  agentIds: readonly string[],
): HeldEnvelope {
  const { agentDay, workspaceMonth, since } = budgets(host.id, agentIds);
  const now = ({ limitMicroUsd, usedByHost, left }: HostBudget): number =>
    Math.max(1, Math.min(shareOf(limitMicroUsd, host.pct), usedByHost + Math.max(0, left)));
  const all = ({ limitMicroUsd }: HostBudget): number => shareOf(limitMicroUsd, host.pct);
  const amounts = (of: (budget: HostBudget) => number) => ({
    agentDay: Object.fromEntries(Object.entries(agentDay).map(([id, one]) => [id, of(one)])),
    workspaceMonth: workspaceMonth ? of(workspaceMonth) : 0,
  });
  return { ...amounts(now), since, next: amounts(all) };
}

export { either, type HeldEnvelope };
