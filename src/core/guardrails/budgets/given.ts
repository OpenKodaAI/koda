import type { BudgetBasis } from '@koda/contracts/entities/guardrails';
import type { WriteTx } from '../../db';
import { createAdmission, overPeriods, type InputsOf } from './admission';
import { addExtension } from './commands';
import type { BudgetsContext } from './context';
import { evaluateCall, NOTHING, type EvaluationInputs } from './evaluate';
import type { SpendTotals } from './ports';
import type { Reservations } from './reservations';
import type { BudgetsService } from './service';
import { evaluateReported } from './state';
import { DEFAULT_BUDGETS, type BudgetRow } from './store';

/**
 * The budget of a run that a desktop sent to this host (L09 §5.13 "Host runs"). The desktop counts
 * the budgets of the person, so here only the two amounts of the bundle hold, for the root run and
 * everything below it. The budgets of this Core's own database say nothing about such a run.
 */

export interface GivenCaps {
  /** Null limits nothing. */
  runCapMicroUsd: number | null;
  runCapTokens: number | null;
  /** What the whole tree may cost, whatever day it is. */
  periodCapMicroUsd: number | null;
  basis: BudgetBasis;
  /** What all runs that this host starts by itself may cost together (L24b §5.33.7). */
  periods?: readonly GivenPeriod[];
}
export interface GivenPeriod {
  scope: 'agent-day' | 'workspace-month';
  limitMicroUsd: number;
  spent: { billedMicro: number; equivalentMicro: number };
}
export type CapsOf = (rootRunId: string, agentId?: string) => GivenCaps | undefined;

export function withGivenCaps(
  own: BudgetsService,
  ctx: Pick<BudgetsContext, 'cost' | 'spend' | 'extension'>,
  { capsOf, inputsOf: ownInputs, book }: { capsOf: CapsOf; inputsOf: InputsOf; book: Reservations },
): BudgetsService {
  const rowOf = (caps: GivenCaps, of: Pick<BudgetRow, 'id' | 'scope'>, micro: number | null) => ({
    ...{ ...of, agentId: null, basis: caps.basis, warnRatio: 1, enabled: true },
    limitMicroUsd: micro ?? Number.POSITIVE_INFINITY,
    limitTokens: of.scope === 'run' ? caps.runCapTokens : null,
  });
  /** The tree, for both amounts. */
  const spent = (rootRunId: string) => ctx.spend?.spend({ scope: 'run', rootRunId }) ?? NOTHING;

  function given(caps: GivenCaps, rootRunId: string, agentId?: string): EvaluationInputs {
    const { runCapMicroUsd, runCapTokens, periodCapMicroUsd } = caps;
    const totals = spent(rootRunId);
    const limited = runCapMicroUsd !== null || runCapTokens !== null;
    const shared = new Map<BudgetRow, SpendTotals>(
      (caps.periods ?? []).map(({ scope, limitMicroUsd, spent: so }) => [
        rowOf(caps, { id: DEFAULT_BUDGETS.agentDay.id, scope }, limitMicroUsd),
        { ...NOTHING, ...so },
      ]),
    );
    return {
      runBudget: limited ? rowOf(caps, DEFAULT_BUDGETS.run, runCapMicroUsd) : undefined,
      periodBudgets: [
        ...(periodCapMicroUsd === null
          ? []
          : [rowOf(caps, DEFAULT_BUDGETS.agentDay, periodCapMicroUsd)]),
        ...shared.keys(),
      ],
      extension: ctx.extension(rootRunId),
      spendOf: (row) => shared.get(row) ?? totals,
      reservedOf(row) {
        if (!shared.has(row)) return book.ofTree(rootRunId);
        return row.scope === 'agent-day' ? book.ofAgent(agentId) : book.all();
      },
    };
  }
  /** The amounts that came with the run, or what this Core has itself. */
  const inputsOf: InputsOf = (of) => {
    const { rootRunId, agentId } = of;
    const caps = rootRunId === null ? undefined : capsOf(rootRunId, agentId);
    return caps && rootRunId !== null ? given(caps, rootRunId, agentId) : ownInputs(of);
  };

  const admission = createAdmission(ctx.cost, book, inputsOf);

  return {
    ...own,
    evaluate(call) {
      const inputs = inputsOf(call);
      return call.externalRuntime ? evaluateReported(inputs) : evaluateCall(ctx.cost, call, inputs);
    },
    admit: admission.admit,
    admitPaid: (call, signal) =>
      call.rootRunId === undefined
        ? Promise.resolve({ kind: 'ok', settle: () => undefined })
        : admission.admitPaid(call, signal),
    // `evaluate` knows the run and decides. The day of an agent is counted on the desktop.
    overLimit: ({ agentId, rootRunId, modelId, projectedMicro }) =>
      rootRunId !== undefined &&
      !ctx.cost.isLocal(modelId) &&
      overPeriods(inputsOf({ rootRunId, agentId }), projectedMicro),
    /** Nobody here is told how much of a budget is used. The desktop says that. */
    onUsageRecorded: () => undefined,
    extendRun(run, tx: WriteTx) {
      const caps = capsOf(run.rootRunId);
      if (!caps) return own.extendRun(run, tx);
      addExtension(tx, run.rootRunId, {
        extraMicroUsd: caps.runCapMicroUsd ?? 0,
        extraTokens: caps.runCapTokens ?? 0,
      });
      tx.afterCommit(book.wake);
    },
  };
}
