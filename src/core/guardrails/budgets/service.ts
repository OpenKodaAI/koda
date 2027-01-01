import {
  createAdmission,
  overPeriods,
  type Admission,
  type AdmitOptions,
  type InputsOf,
  type PaidCall,
} from './admission';
import type { CompanionWrite, SpendTotals } from './ports';
import { BudgetSchema, type Budget, type BudgetState } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { copyAgentDay, extendRun, removeBudget, setBudget, type SetBudgetInput } from './commands';
import { createBudgetsContext, type BudgetsDeps } from './context';
import { evaluateCall, NOTHING, spentIn, type BudgetVerdict, type CallEstimate } from './evaluate';
import { withGivenCaps } from './given';
import { localDay, periodKey } from './periods';
import { remainingFor, type RemainingBudget } from './remaining';
import { createReservations } from './reservations';
import { createRolloverTimer } from './rollover';
import {
  evaluateReported,
  levelOf,
  onUsageRecorded,
  storedLevel,
  type UsageRecorded,
} from './state';
import { DEFAULT_BUDGETS, type BudgetRow } from './store';

interface BudgetChange {
  budgetId: string;
  scope: Budget['scope'];
  affectsHold(agentId: string, rootRunId: string): boolean;
}

/**
 * The budgets service of package A (L09 §2.3, §5.13): the `guardrails.budgets` view, the two
 * commands, the pre-call evaluation the run driver calls, the `usage.recorded` handler and the
 * ports other modules consume (`copyAgentDay`, `extendRun`). Listeners hear every budget change
 * (`budget.changed`; S re-evaluates `held(budget)` runs, L06 row 29).
 */
export interface BudgetsService {
  list(input: { agentId?: string | undefined }): Budget[];
  set(input: SetBudgetInput, p: Principal): Promise<{ value: Budget; changeSeq: number }>;
  remove(budgetId: string, p: Principal): Promise<{ value: { ok: true }; changeSeq: number }>;
  evaluate(call: CallEstimate): BudgetVerdict;
  /**
   * L06 row 29 (adv-m3 r2 N5): the spend of the run's agent-day or the workspace-month budget has
   * reached its limit in the current period (a local model's run never is: it spends nothing).
   */
  overLimit(run: PaidCall): boolean;
  /** `evaluate` for a call that is made now, with the calls that are on their way (R5755). */
  admit(
    call: CallEstimate,
    signal: AbortSignal | undefined,
    options?: AdmitOptions,
  ): Promise<Admission>;
  /** `overLimit` in the same way. */
  admitPaid: ReturnType<typeof createAdmission>['admitPaid'];
  /** The caps of a run that goes to a host (§5.13 "Host runs"). */
  remaining(run: { rootRunId: string; agentId: string }): RemainingBudget;
  /**
   * What is left of the budgets of the day of an agent and of the month, with what the hosts were
   * promised. Below zero when more was spent. Undefined without such a budget.
   */
  periodLeft(
    scope: 'agent-day' | 'workspace-month',
    agentId?: string,
  ): (Pick<BudgetRow, 'limitMicroUsd' | 'basis'> & { left: number }) | undefined;
  /** The local day (`YYYY-MM-DD`, workspace zone) of `at`: the period a day budget counts in. */
  dayOf(at: number): string;
  onUsageRecorded(event: UsageRecorded): void;
  /** Prepare the daily limit before opening the agent insertion transaction. */
  copyAgentDay(fromAgentId: string, companion?: CompanionWrite): ReturnType<typeof copyAgentDay>;
  extendRun(run: { rootRunId: string; agentId: string }, tx: WriteTx): void;
  /** On a host: the desktop gave this run more, or took its limit away. */
  raised(rootRunId: string): void;
  /** Called after each committed `budget.changed`; returns the unsubscribe function. */
  onChanged(listener: (change: BudgetChange) => void): () => void;
  /** Arms the period rollover timer (local midnight, §5.13). */
  start(): void;
  /** Reconcile workspace periods and the next timer after sleep. */
  resume(): void;
  stop(): void;
}

export function createBudgets(deps: BudgetsDeps): BudgetsService {
  const ctx = createBudgetsContext(deps);
  const book = createReservations();
  const listeners = new Set<(change: BudgetChange) => void>();
  const tell = (change: BudgetChange) => {
    book.wake();
    for (const listener of [...listeners]) {
      try {
        listener(change);
      } catch (error) {
        deps.logger.error('budget listener failed', { error });
      }
    }
  };
  const notify = (row: BudgetRow) =>
    tell({
      budgetId: row.id,
      scope: row.scope,
      affectsHold(agentId) {
        if (row.scope !== 'agent-day') return row.scope === 'workspace-month';
        // Removal also affects the former owner, who now inherits the default.
        if (row.agentId !== null) return row.agentId === agentId;
        return ctx.store.own('agent-day', agentId) === undefined;
      },
    });

  const rollover = createRolloverTimer(deps.clock, deps.zone.zone, (monthChanged) => {
    const rows = ctx.store
      .all()
      .filter((r) => r.scope === 'agent-day' || (monthChanged && r.scope === 'workspace-month'));
    deps.db.write((tx) => {
      for (const row of rows) {
        ctx.emit(tx, 'budget.changed', 'system', { budgetId: row.id, scope: row.scope });
      }
      ctx.touch(
        tx,
        rows.map((row) => row.id),
      );
    });
    rows.forEach(notify);
  });

  const view = (row: BudgetRow, agentId: string | undefined): Budget => {
    const subjectAgent = row.agentId ?? agentId;
    const totals =
      row.scope === 'run'
        ? null
        : ctx.totals(row, subjectAgent === undefined ? {} : { agentId: subjectAgent });
    let state: BudgetState = 'ok';
    if (totals) state = levelOf(row, totals, { extraMicroUsd: 0, extraTokens: 0 });
    else if (row.scope !== 'run' && (row.scope === 'workspace-month' || subjectAgent)) {
      const key = periodKey(
        row,
        { rootRunId: '', agentId: subjectAgent ?? '' },
        deps.clock.now(),
        deps.zone.zone(),
      );
      state = storedLevel(ctx, row.id, key);
    }
    return BudgetSchema.parse({
      id: row.id,
      scope: row.scope,
      agentId: row.agentId,
      limitMicroUsd: row.limitMicroUsd,
      limitTokens: row.limitTokens,
      basis: row.basis,
      warnRatio: row.warnRatio,
      enabled: row.enabled,
      seeded: row.agentId === null,
      spentMicroUsd: totals ? spentIn(row.basis, totals) : null,
      state,
    });
  };

  const inputsOf: InputsOf = ({ rootRunId, agentId }) => {
    const subject = { ...(rootRunId ? { rootRunId } : {}), ...(agentId ? { agentId } : {}) };
    const spent = new Map<BudgetRow, SpendTotals>();
    return {
      runBudget: rootRunId && agentId ? ctx.store.effective('run', agentId) : undefined,
      periodBudgets: [
        agentId ? ctx.store.effective('agent-day', agentId) : undefined,
        ctx.store.own('workspace-month', null),
      ].filter((row): row is BudgetRow => row !== undefined),
      extension: rootRunId ? ctx.extension(rootRunId) : { extraMicroUsd: 0, extraTokens: 0 },
      spendOf(row) {
        const known = spent.get(row) ?? ctx.promised(row, subject) ?? NOTHING;
        spent.set(row, known);
        return known;
      },
      reservedOf(row) {
        if (row.scope === 'run') return book.ofTree(rootRunId);
        return row.scope === 'agent-day' ? book.ofAgent(row.agentId ?? agentId) : book.all();
      },
    };
  };

  const service: BudgetsService = {
    list({ agentId }) {
      return ctx.store
        .all()
        .filter((row) => agentId === undefined || row.agentId === null || row.agentId === agentId)
        .map((row) => view(row, agentId));
    },
    async set(input, p) {
      const { row, changeSeq } = await setBudget(ctx, input, p);
      notify(row);
      return { value: view(ctx.store.get(row.id) ?? row, input.agentId), changeSeq };
    },
    async remove(budgetId, p) {
      const row = ctx.store.get(budgetId);
      const changeSeq = await removeBudget(ctx, budgetId, p);
      if (row) notify(row);
      return { value: { ok: true }, changeSeq };
    },
    evaluate(call) {
      const inputs = inputsOf(call);
      return call.externalRuntime
        ? evaluateReported(inputs)
        : evaluateCall(deps.cost, call, inputs);
    },
    ...createAdmission(deps.cost, book, inputsOf),
    overLimit: ({ agentId, rootRunId = null, modelId, projectedMicro }) =>
      !deps.cost.isLocal(modelId) && overPeriods(inputsOf({ rootRunId, agentId }), projectedMicro),
    remaining: (run) => remainingFor(ctx, run),
    periodLeft(scope, agentId) {
      const row =
        scope === 'agent-day'
          ? agentId && ctx.store.effective('agent-day', agentId)
          : ctx.store.own('workspace-month', null);
      if (!row || !row.enabled) return undefined;
      const totals = ctx.promised(row, agentId === undefined ? {} : { agentId });
      const { limitMicroUsd, basis } = row;
      const spent = totals ? spentIn(basis, totals) : 0;
      return { limitMicroUsd, basis, left: limitMicroUsd - spent };
    },
    dayOf: (at) => localDay(at, deps.zone.zone()),
    onUsageRecorded: (event) => onUsageRecorded(ctx, event),
    copyAgentDay: (from, companion) => copyAgentDay(ctx, from, companion),
    extendRun(run, tx) {
      extendRun(ctx, run, tx);
      tx.afterCommit(book.wake);
    },
    raised: (raised) =>
      tell({
        ...{ budgetId: DEFAULT_BUDGETS.agentDay.id, scope: 'agent-day' },
        affectsHold: (_agentId, rootRunId) => rootRunId === raised,
      }),
    onChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: rollover.start,
    resume: rollover.resume,
    stop: rollover.stop,
  };
  return deps.capsOf
    ? withGivenCaps(service, ctx, { capsOf: deps.capsOf, inputsOf, book })
    : service;
}
