import type { CoreSession } from '../link/ports';
import type { HostRunsDeps } from './ports';
import { hostRun, patchHostRun, runsOfHost } from './rows';

/**
 * The budgets of a day and of a month belong to the person, so only this desktop counts them. A
 * host gets one amount for each run and is told when it changes (L24b §5.17). Every new link tells
 * it again: that is how a run that was held while the link was down goes on.
 */
export function createPeriodCaps({ db, budgets }: Pick<HostRunsDeps, 'db' | 'budgets'>) {
  async function tell(session: CoreSession, runId: string, always: boolean): Promise<void> {
    const change = db.write((tx) => {
      const row = hostRun(tx, runId);
      if (row?.state !== 'accepted' || row.pending_control !== null) return undefined;
      const { period_cap_micro_usd: before } = row;
      const cap = budgets.periodCap(runId);
      if (cap === before && !always) return undefined;
      // Until the host has heard of less, it may still spend the more.
      const lowers = cap !== null && (before === null || cap < before);
      if (!lowers) patchHostRun(tx, runId, { period_cap_micro_usd: cap });
      return { cap, lowers };
    });
    if (!change) return;
    await session.call.hostlink.runs.budget({ runId, periodCapMicroUsd: change.cap });
    if (change.lowers)
      db.write((tx) => patchHostRun(tx, runId, { period_cap_micro_usd: change.cap }));
  }

  return {
    async send(session: CoreSession, { always }: { always: boolean }): Promise<void> {
      for (const { run_id: runId, kind } of runsOfHost(db, session.hostId, ['accepted']))
        if (kind === 'root') await tell(session, runId, always);
    },
  };
}
export type PeriodCaps = ReturnType<typeof createPeriodCaps>;
