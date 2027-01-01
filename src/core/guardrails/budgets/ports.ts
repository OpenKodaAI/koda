import type { WriteTx } from '../../db';
import type { CoveredChange, CoveredTicket } from '../kill-switch/covered';

export interface CompanionWrite {
  changes: readonly CoveredChange[];
  apply(tx: WriteTx, ticket: CoveredTicket | null): void;
}

/**
 * Ports of the budgets part of package A (L09 §2.3, §5.13). Spend comes from L21's `Spend`
 * (package L, `usage/spend.ts`), the price of the next call from the usage ledger's
 * `maxNextCallCost`. Covered writes and the vault state are shared with the rest of A
 * (`kill-switch/covered.ts`).
 */

/** L21 §3 `spend(q)` scopes (L21 §5.4). `zone` is the one that `day` or `month` was read in. */
export type SpendQuery =
  | { scope: 'run'; rootRunId: string }
  | { scope: 'agent-day'; agentId: string; day: string; zone?: string }
  | { scope: 'workspace-month'; month: string; zone?: string };

/**
 * L21's answer. `tokens` is read here as the input + output tokens of **unpriced** rows (cost NULL,
 * or 0 on a non-local source), the ones L09 §5.13 counts against `limit_tokens`.
 */
export interface SpendTotals {
  billedMicro: number;
  equivalentMicro: number;
  unpricedRequests: number;
  tokens: number;
  estimatedRequests: number;
}

/** L: `Spend` (L21 §5.4). */
export interface Spend {
  spend(query: SpendQuery): SpendTotals;
}

/** The usage ledger's `maxNextCallCost` (L21 §5.3): null = unpriced, 0 = local. */
export interface CallCost {
  maxNextCallCost(
    modelId: string,
    inputTokens: number,
    maxOutputTokens: number,
  ): { micro: number | null };
  /** Local models are bounded by steps and wall time only (§5.13 "Unpriced calls"). */
  isLocal(modelId: string): boolean;
}

/** The workspace time zone for day and month periods (L26 `timezone`, else the machine's). */
export interface Zone {
  zone(): string;
}
