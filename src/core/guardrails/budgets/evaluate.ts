import type { BudgetBasis } from '@koda/contracts/entities/guardrails';
import type { CallCost, SpendTotals } from './ports';
import type { Reserved } from './reservations';
import type { BudgetRow } from './store';

/**
 * The pre-call evaluation of L09 §5.13 (before every native model call and priced tool call):
 * `projected = spent + max cost of the next call`, with the **output clamp** (core3#12): when the
 * projection exceeds what remains of the run budget, `maxOutputTokens` is lowered to what the
 * remaining budget buys after the input cost, down to a floor of 4,096 tokens (or the profile's
 * maximum when lower); only a call that does not fit at the floor raises the `budget` approval.
 * Unpriced calls (no price rule, or a price of 0 on a non-local model) count tokens against
 * `limit_tokens`; local models are not bounded by budgets.
 */

export const CLAMP_FLOOR_TOKENS = 4_096;

export interface CallEstimate {
  /** External turns use committed spend, independently of an API price estimate. */
  externalRuntime?: true;
  /** Standalone jobs have no run to charge or extend. */
  rootRunId: string | null;
  agentId: string;
  modelId: string;
  inputTokens: number;
  maxOutputTokens: number;
  /** The model profile's maximum output (the floor is never above it). */
  profileMaxOutputTokens?: number;
}

export type BudgetVerdict =
  | { kind: 'ok'; maxOutputTokens: number; clamped: boolean }
  /** The run budget is crossed: raise a `budget` approval (L06 row 28). */
  | { kind: 'approval'; budgetId: string }
  /** An agent-day or workspace-month budget is crossed: `held(budget)`, no approval (row 28a). */
  | { kind: 'hold'; budgetId: string; scope: 'agent-day' | 'workspace-month' };

export interface EvaluationInputs {
  runBudget: BudgetRow | undefined;
  periodBudgets: readonly BudgetRow[];
  extension: { extraMicroUsd: number; extraTokens: number };
  spendOf(row: BudgetRow): SpendTotals;
  /** What the calls on their way may still cost it (R5755). */
  reservedOf(row: BudgetRow): Reserved;
}

export const NOTHING: SpendTotals = {
  ...{ billedMicro: 0, equivalentMicro: 0, unpricedRequests: 0, tokens: 0, estimatedRequests: 0 },
};

/** Money counted by a basis (§5.13 "Basis"): billable, or billable + equivalent. */
export function spentIn(basis: BudgetBasis, totals: SpendTotals): number {
  return basis === 'billable' ? totals.billedMicro : totals.billedMicro + totals.equivalentMicro;
}

/** The largest output that fits in `remaining`, or the floor test failing. */
function fit(
  remaining: number,
  perOutput: number,
  wanted: number,
  floor: number,
): { ok: true; tokens: number } | { ok: false } {
  const affordable = perOutput <= 0 ? wanted : Math.floor(remaining / perOutput);
  if (affordable >= wanted) return { ok: true, tokens: wanted };
  return affordable >= floor ? { ok: true, tokens: affordable } : { ok: false };
}

export function evaluateCall(
  cost: CallCost,
  call: CallEstimate,
  inputs: EvaluationInputs,
): BudgetVerdict {
  const wanted = call.maxOutputTokens;
  if (cost.isLocal(call.modelId)) return { kind: 'ok', maxOutputTokens: wanted, clamped: false };
  const full = cost.maxNextCallCost(call.modelId, call.inputTokens, wanted).micro;
  const priced = full !== null && full > 0;
  const floor = Math.min(CLAMP_FLOOR_TOKENS, call.profileMaxOutputTokens ?? CLAMP_FLOOR_TOKENS);

  if (priced) {
    for (const row of inputs.periodBudgets) {
      if (!row.enabled || row.scope === 'run') continue;
      if (spentIn(row.basis, inputs.spendOf(row)) + full > row.limitMicroUsd) {
        return { kind: 'hold', budgetId: row.id, scope: row.scope };
      }
    }
  }
  const run = inputs.runBudget;
  if (!run || !run.enabled) return { kind: 'ok', maxOutputTokens: wanted, clamped: false };
  const totals = inputs.spendOf(run);
  // The run's unpriced tokens past `limit_tokens` have the effect of a crossed money limit for
  // every next call, priced or not (§5.13 "Unpriced calls"; adv-m3 guardrails #25).
  if (run.limitTokens !== null && totals.tokens >= run.limitTokens + inputs.extension.extraTokens)
    return { kind: 'approval', budgetId: run.id };
  if (priced) {
    const limit = run.limitMicroUsd + inputs.extension.extraMicroUsd;
    const spent = spentIn(run.basis, totals);
    if (spent + full <= limit) return { kind: 'ok', maxOutputTokens: wanted, clamped: false };
    const inputCost = cost.maxNextCallCost(call.modelId, call.inputTokens, 0).micro ?? 0;
    const perOutput = wanted > 0 ? (full - inputCost) / wanted : 0;
    const fitted = fit(limit - spent - inputCost, perOutput, wanted, floor);
    if (!fitted.ok) return { kind: 'approval', budgetId: run.id };
    return { kind: 'ok', maxOutputTokens: fitted.tokens, clamped: fitted.tokens < wanted };
  }
  if (run.limitTokens === null) return { kind: 'ok', maxOutputTokens: wanted, clamped: false };
  const tokenLimit = run.limitTokens + inputs.extension.extraTokens;
  const fitted = fit(tokenLimit - totals.tokens - call.inputTokens, 1, wanted, floor);
  if (!fitted.ok) return { kind: 'approval', budgetId: run.id };
  return { kind: 'ok', maxOutputTokens: fitted.tokens, clamped: fitted.tokens < wanted };
}
