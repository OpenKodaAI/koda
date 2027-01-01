import type { RunnerPorts } from '../../engine';
import type { BudgetsService, BudgetVerdict } from '../../guardrails';

/** A's verdict as the driver reads it (L09 §5.13): go on, ask the person, or hold the run. */
function answerOf(
  verdict: Exclude<BudgetVerdict, { kind: 'ok' }>,
): Exclude<ReturnType<RunnerPorts['budgets']['check']>, { kind: 'ok' }> {
  return verdict.kind === 'approval'
    ? { kind: 'ask', details: { rows: [], external: false, global: false } }
    : { kind: 'hold' };
}
const capOf = ({ clamped, maxOutputTokens }: { clamped: boolean; maxOutputTokens: number }) =>
  clamped ? { maxOutputTokens } : {};

export function runnerBudgets(
  budgets: () => Pick<BudgetsService, 'evaluate' | 'admit'>,
): RunnerPorts['budgets'] {
  return {
    check(call) {
      const verdict = budgets().evaluate(call);
      return verdict.kind === 'ok' ? { kind: 'ok', ...capOf(verdict) } : answerOf(verdict);
    },
    async admit({ granted = false, ...call }, signal) {
      const verdict = await budgets().admit(call, signal, { granted });
      if (verdict.kind === 'cut') return verdict;
      if (verdict.kind !== 'ok') return answerOf(verdict);
      return { kind: 'ok', ...capOf(verdict), settle: verdict.settle };
    },
  };
}
