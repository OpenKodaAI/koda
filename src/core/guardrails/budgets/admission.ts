import {
  evaluateCall,
  spentIn,
  type BudgetVerdict,
  type CallEstimate,
  type EvaluationInputs,
} from './evaluate';
import type { CallCost } from './ports';
import type { Reservations, Settle } from './reservations';

/**
 * The check of a call that is about to be made, with the calls that are on their way (L09 §5.13
 * "Calls at the same time", R5755). The ledger alone decides who is asked or held. A call that only
 * does not fit because of the others waits for one of them to end and is checked again.
 */

export interface PaidCall {
  agentId?: string | undefined;
  rootRunId?: string | undefined;
  modelId: string;
  /** Null: nobody knows what it costs. */
  projectedMicro?: number | null;
}

export type Admission =
  | (Extract<BudgetVerdict, { kind: 'ok' }> & { settle: Settle })
  | Exclude<BudgetVerdict, { kind: 'ok' }>
  /** The caller gave up while it waited. */
  | { kind: 'cut' };

export interface AdmitOptions {
  /** The caller cannot use a shorter answer: it waits for the whole one. */
  whole?: boolean;
  /** The person allowed this call: the budget of the run does not ask again for it. */
  granted?: boolean;
}

export type InputsOf = (of: {
  rootRunId: string | null;
  agentId: string | undefined;
}) => EvaluationInputs;

/** Whether the money of a day or a month is used up, or does not hold what comes. */
export function overPeriods(inputs: EvaluationInputs, projectedMicro: number | null | undefined) {
  return inputs.periodBudgets.some((row) => {
    if (!row.enabled) return false;
    const left = row.limitMicroUsd - spentIn(row.basis, inputs.spendOf(row));
    return left <= 0 || (projectedMicro ?? 0) > left;
  });
}

function withReserved(inputs: EvaluationInputs): EvaluationInputs {
  return {
    ...inputs,
    spendOf(row) {
      const [spent, reserved] = [inputs.spendOf(row), inputs.reservedOf(row)];
      return {
        ...spent,
        billedMicro: spent.billedMicro + reserved.micro,
        tokens: spent.tokens + reserved.tokens,
      };
    },
  };
}

export function createAdmission(cost: CallCost, book: Reservations, inputsOf: InputsOf) {
  function hold(call: CallEstimate, maxOutputTokens: number): Settle {
    const { agentId, rootRunId, modelId, inputTokens } = call;
    if (cost.isLocal(modelId)) return () => undefined;
    const micro = cost.maxNextCallCost(modelId, inputTokens, maxOutputTokens).micro ?? 0;
    const tokens = micro > 0 ? 0 : inputTokens + maxOutputTokens;
    return book.hold({ agentId, rootRunId, micro, tokens });
  }

  return {
    async admit(
      call: CallEstimate,
      signal: AbortSignal | undefined,
      { whole = false, granted = false }: AdmitOptions = {},
    ): Promise<Admission> {
      for (;;) {
        if (signal?.aborted) return { kind: 'cut' };
        const inputs = inputsOf(call);
        const alone = evaluateCall(cost, call, inputs);
        if (alone.kind === 'approval' && granted) {
          const { maxOutputTokens } = call;
          const settle = hold(call, maxOutputTokens);
          return { kind: 'ok', maxOutputTokens, clamped: false, settle };
        }
        if (alone.kind !== 'ok') return alone;
        const now = book.isEmpty() ? alone : evaluateCall(cost, call, withReserved(inputs));
        if (now.kind === 'ok' && (!whole || now.maxOutputTokens === alone.maxOutputTokens))
          return { ...now, settle: hold(call, now.maxOutputTokens) };
        await book.changed(signal);
      }
    },
    /** The same for a call that only the day and the month limit: media outside of a run's step. */
    async admitPaid(
      call: PaidCall,
      signal: AbortSignal | undefined,
    ): Promise<{ kind: 'ok'; settle: Settle } | { kind: 'over' } | { kind: 'cut' }> {
      const { agentId, rootRunId = null, modelId, projectedMicro } = call;
      if (cost.isLocal(modelId)) return { kind: 'ok', settle: () => undefined };
      for (;;) {
        if (signal?.aborted) return { kind: 'cut' };
        const inputs = inputsOf({ rootRunId, agentId });
        if (overPeriods(inputs, projectedMicro)) return { kind: 'over' };
        if (book.isEmpty() || !overPeriods(withReserved(inputs), projectedMicro)) {
          const micro = projectedMicro ?? 0;
          return { kind: 'ok', settle: book.hold({ agentId, rootRunId, micro, tokens: 0 }) };
        }
        await book.changed(signal);
      }
    },
  };
}
