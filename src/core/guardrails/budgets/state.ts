import type { BudgetState } from '@koda/contracts/entities/guardrails';
import type { WriteTx } from '../../db';
import type { BudgetsContext } from './context';
import { spentIn, type BudgetVerdict, type EvaluationInputs } from './evaluate';
import { periodKey } from './periods';
import type { SpendTotals } from './ports';
import type { BudgetRow } from './store';

/**
 * `budget_state` (L09 §2.3, §5.13): on every `usage.recorded` the budgets that apply to the row's
 * run, agent and month are re-read; crossing `warn_ratio` emits `budget.warned` and crossing the
 * limit `budget.exceeded`, each **once per period** — the persisted state is what stops a repeat,
 * also after a restart (AC 31).
 */

const RANK: Readonly<Record<BudgetState, number>> = { ok: 0, warned: 1, exceeded: 2 };

export interface UsageRecorded {
  runId?: string | undefined;
  rootRunId?: string | undefined;
  agentId?: string | undefined;
}

/** The level a budget is at for these totals (money, plus tokens for the run budget). */
export function levelOf(
  row: BudgetRow,
  totals: SpendTotals,
  extension: { extraMicroUsd: number; extraTokens: number },
): BudgetState {
  const limit = row.limitMicroUsd + (row.scope === 'run' ? extension.extraMicroUsd : 0);
  const spent = spentIn(row.basis, totals);
  const tokenLimit =
    row.scope === 'run' && row.limitTokens !== null
      ? row.limitTokens + extension.extraTokens
      : null;
  if (spent >= limit || (tokenLimit !== null && totals.tokens >= tokenLimit)) return 'exceeded';
  const tokenRatio = tokenLimit === null ? 0 : totals.tokens / tokenLimit;
  return spent / limit >= row.warnRatio || tokenRatio >= row.warnRatio ? 'warned' : 'ok';
}

// A subscription reports what was spent. A projected API call cannot price its next turn.
export function evaluateReported(inputs: EvaluationInputs): BudgetVerdict {
  const exceeded = (row: BudgetRow) =>
    row.enabled && levelOf(row, inputs.spendOf(row), inputs.extension) === 'exceeded';
  for (const row of inputs.periodBudgets) {
    if (row.scope !== 'run' && exceeded(row))
      return { kind: 'hold', budgetId: row.id, scope: row.scope };
  }
  const run = inputs.runBudget;
  if (run && exceeded(run)) return { kind: 'approval', budgetId: run.id };
  return { kind: 'ok', maxOutputTokens: 0, clamped: false };
}

export function storedLevel(ctx: BudgetsContext, budgetId: string, key: string): BudgetState {
  const value = ctx.db.conn
    .prepare('select state from budget_state where budget_id = ? and period_key = ?')
    .pluck()
    .get(budgetId, key) as BudgetState | undefined;
  return value ?? 'ok';
}

function applicable(ctx: BudgetsContext, event: UsageRecorded): BudgetRow[] {
  const rows: (BudgetRow | undefined)[] = [ctx.store.own('workspace-month', null)];
  if (event.agentId !== undefined) {
    rows.push(ctx.store.effective('agent-day', event.agentId));
    if (event.rootRunId !== undefined) rows.push(ctx.store.effective('run', event.agentId));
  }
  return rows.filter((r): r is BudgetRow => r !== undefined && r.enabled);
}

function record(
  ctx: BudgetsContext,
  tx: WriteTx,
  row: BudgetRow,
  key: string,
  level: BudgetState,
  totals: SpendTotals,
  event: UsageRecorded,
): void {
  const before = storedLevel(ctx, row.id, key);
  if (RANK[level] <= RANK[before]) return;
  tx.conn
    .prepare(
      `insert into budget_state (budget_id, period_key, state, changed_at) values (?, ?, ?, ?)
       on conflict (budget_id, period_key) do update set state = excluded.state,
         changed_at = excluded.changed_at`,
    )
    .run(row.id, key, level, ctx.clock.now());
  if (RANK[before] < RANK.warned) {
    ctx.emit(tx, 'budget.warned', 'system', {
      budgetId: row.id,
      periodKey: key,
      spentMicroUsd: spentIn(row.basis, totals),
    });
  }
  if (level === 'exceeded') {
    ctx.emit(tx, 'budget.exceeded', 'system', {
      budgetId: row.id,
      scope: row.scope,
      ...(row.scope === 'workspace-month' || event.agentId === undefined
        ? {}
        : { agentId: event.agentId }),
      ...(row.scope === 'run' && event.rootRunId !== undefined ? { runId: event.rootRunId } : {}),
    });
  }
  ctx.touch(tx, row.id);
}

/** Handles one `usage.recorded` (L21 §3); a no-op while `Spend` is absent. */
export function onUsageRecorded(ctx: BudgetsContext, event: UsageRecorded): void {
  if (!ctx.spend) return;
  const rows = applicable(ctx, event);
  if (rows.length === 0) return;
  const now = ctx.clock.now();
  const zone = ctx.zone.zone();
  const subject = { rootRunId: event.rootRunId ?? '', agentId: event.agentId ?? '' };
  // Nearly every call changes no level, and then nothing is written.
  const raised = rows.flatMap((row) => {
    const totals = ctx.totals(row, {
      ...(event.rootRunId === undefined ? {} : { rootRunId: event.rootRunId }),
      ...(event.agentId === undefined ? {} : { agentId: event.agentId }),
    });
    if (!totals) return [];
    const extension = event.rootRunId
      ? ctx.extension(event.rootRunId)
      : { extraMicroUsd: 0, extraTokens: 0 };
    const level = levelOf(row, totals, extension);
    const key = periodKey(row, subject, now, zone);
    return RANK[level] > RANK[storedLevel(ctx, row.id, key)] ? [{ row, key, level, totals }] : [];
  });
  if (raised.length === 0) return;
  ctx.db.write((tx) => {
    for (const { row, key, level, totals } of raised)
      record(ctx, tx, row, key, level, totals, event);
  });
}
