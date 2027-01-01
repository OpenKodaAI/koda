import type { Usage } from '@koda/contracts/entities/reports';
import type { UsageSource } from '@koda/contracts/entities/usage';

/** One call as the ledger of the Core keeps it (L21 §2.1). Every number of the mock is a sum of these. */
export interface LedgerRow {
  id: `use_${string}`;
  at: number;
  purpose: string;
  runtime: string;
  source: UsageSource;
  providerId: `prv_${string}` | null;
  /** Empty for a call without a model. */
  modelId: string;
  modelLabel: string;
  agentId: string | null;
  projectId: string | null;
  sessionId: `ses_${string}` | null;
  runId: string | null;
  stepId: `stp_${string}` | null;
  /** Null: a turn of a runtime that reports once and gives no number of requests. */
  calls: number | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  estimated: boolean;
  /** Null is an unknown price, never zero. */
  micro: number | null;
}

/** Sums in micro-USD. Billed money and the API price of subscription work stay apart (L21 §5.3). */
export interface Tally {
  tokens: number;
  input: number;
  output: number;
  cached: number;
  requests: number;
  cliTurns: number;
  billed: number | null;
  equivalent: number | null;
  unpriced: number;
  estimated: number;
}

export const tokensOf = (row: LedgerRow) => row.input + row.output + row.cacheRead + row.cacheWrite;

/** No row of a source is 0. Only rows without a price are null. */
function money(rows: readonly LedgerRow[], source: UsageSource): number | null {
  const own = rows.filter((row) => row.source === source);
  if (own.length > 0 && own.every((row) => row.micro === null)) return null;
  return own.reduce((sum, row) => sum + (row.micro ?? 0), 0);
}

export function tallyOf(rows: readonly LedgerRow[]): Tally {
  const sum = (pick: (row: LedgerRow) => number) => rows.reduce((n, row) => n + pick(row), 0);
  return {
    tokens: sum(tokensOf),
    input: sum((row) => row.input + row.cacheWrite),
    output: sum((row) => row.output),
    cached: sum((row) => row.cacheRead),
    requests: sum((row) => row.calls ?? 1),
    cliTurns: sum((row) => (row.calls === null ? 1 : 0)),
    billed: money(rows, 'api'),
    equivalent: money(rows, 'subscription'),
    unpriced: sum((row) => (row.micro === null ? 1 : 0)),
    estimated: sum((row) => (row.estimated ? 1 : 0)),
  };
}

export const usd = (micro: number | null): number | null => (micro === null ? null : micro / 1e6);

export function usageOf(rows: readonly LedgerRow[]): Usage {
  const t = tallyOf(rows);
  return {
    tokens: t.tokens,
    inputTokens: t.input,
    outputTokens: t.output,
    cachedTokens: t.cached,
    requests: t.requests,
    cliTurns: t.cliTurns,
    billedUsd: usd(t.billed),
    equivalentUsd: usd(t.equivalent),
    unpricedRequests: t.unpriced,
    estimatedRequests: t.estimated,
  };
}

export function groupRows<K>(rows: readonly LedgerRow[], key: (row: LedgerRow) => K) {
  const groups = new Map<K, LedgerRow[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}
