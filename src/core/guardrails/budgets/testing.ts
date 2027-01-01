import type { CallCost, Spend, SpendQuery, SpendTotals } from './ports';

/**
 * Test-only fakes of the ports budgets consume: L21's `Spend` (totals set per query) and the usage
 * ledger's `maxNextCallCost` (µUSD per input and output token per model). Reached only from
 * `*.test.ts`.
 */

export const ZERO_TOTALS: SpendTotals = {
  billedMicro: 0,
  equivalentMicro: 0,
  unpricedRequests: 0,
  tokens: 0,
  estimatedRequests: 0,
};

const keyOf = (q: SpendQuery): string => {
  switch (q.scope) {
    case 'run':
      return `run:${q.rootRunId}`;
    case 'agent-day':
      return `agent-day:${q.agentId}:${q.day}`;
    case 'workspace-month':
      return `month:${q.month}`;
  }
};

export function fakeSpend() {
  const totals = new Map<string, SpendTotals>();
  const queries: SpendQuery[] = [];
  const port: Spend & {
    set(q: SpendQuery, t: Partial<SpendTotals>): void;
    queries: SpendQuery[];
  } = {
    queries,
    set(q, t) {
      totals.set(keyOf(q), { ...ZERO_TOTALS, ...t });
    },
    spend(q) {
      queries.push(q);
      return totals.get(keyOf(q)) ?? ZERO_TOTALS;
    },
  };
  return port;
}

/** Prices in µUSD per token; `null` = no price rule; a model in `local` is local. */
export function fakeCost() {
  const prices = new Map<string, { input: number; output: number } | null>();
  const local = new Set<string>();
  const port: CallCost & {
    price(modelId: string, input: number, output: number): void;
    unpriced(modelId: string): void;
    local: Set<string>;
  } = {
    local,
    price(modelId, input, output) {
      prices.set(modelId, { input, output });
    },
    unpriced(modelId) {
      prices.set(modelId, null);
    },
    maxNextCallCost(modelId, inputTokens, maxOutputTokens) {
      const p = prices.get(modelId);
      if (!p) return { micro: null };
      return { micro: Math.ceil(p.input * inputTokens + p.output * maxOutputTokens) };
    },
    isLocal: (modelId) => local.has(modelId),
  };
  return port;
}
