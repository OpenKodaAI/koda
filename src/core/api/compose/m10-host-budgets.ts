import type { BudgetsService } from '../../guardrails';
import { createEnvelopeBook, type AutonomyDeps } from '../../hosts';
import { resolveZone } from '../../usage';
import { periodStart } from './m10-limits';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

type HostBudget = NonNullable<ReturnType<AutonomyDeps['budgets']>['workspaceMonth']>;

/** The budgets of the person as they stand for one host that runs on its own (L24b §5.33.7). */
export function hostBudgets(
  k: Pick<Kernel, 'db' | 'clock' | 'settings'>,
  budgets: Pick<BudgetsService, 'periodLeft' | 'dayOf'>,
): AutonomyDeps['budgets'] {
  const book = createEnvelopeBook(k.db);
  const begins = periodStart();
  return (hostId, agentIds) => {
    const zone = resolveZone(settingOf(k, 'timezone'), k.clock.zone());
    const day = budgets.dayOf(k.clock.now());
    const since = { agentDay: begins(day, zone), workspaceMonth: begins(day.slice(0, 7), zone) };
    const of = (
      found: ReturnType<BudgetsService['periodLeft']>,
      period: { since: number; agentId?: string },
    ): HostBudget | null => {
      if (!found) return null;
      const { limitMicroUsd, basis } = found;
      const budget = { ...period, limitMicroUsd, basis };
      // What this host may still spend is in what was promised, and it is not taken from itself.
      const left = found.left + book.rest(budget, hostId);
      return { limitMicroUsd, usedByHost: book.used(hostId, budget), left };
    };
    return {
      since,
      agentDay: Object.fromEntries(
        agentIds.flatMap((agentId) => {
          const one = of(budgets.periodLeft('agent-day', agentId), {
            ...{ since: since.agentDay, agentId },
          });
          return one ? [[agentId, one]] : [];
        }),
      ),
      workspaceMonth: of(budgets.periodLeft('workspace-month'), { since: since.workspaceMonth }),
    };
  };
}
