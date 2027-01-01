import * as z from 'zod';

/**
 * Sums of usage as the reader threads answer them (L21 §5.9). Node loads the files of this folder
 * without a bundler, see `db/reads.ts`.
 */

/** Money is in micro-USD. It is null when rows of its source exist and none has a price (§5.3). */
export interface Tally {
  tokens: number;
  /** With the tokens written to a cache. */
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

/** What rows of one source add up to. `billed` and `equivalent` are 0 for the other sources. */
export interface Sums {
  source: string;
  rows: number;
  tokens: number;
  input: number;
  output: number;
  cached: number;
  requests: number;
  cliTurns: number;
  billed: number;
  equivalent: number;
  unpriced: number;
  estimated: number;
}

/** `Sums` over `usage_hourly`. */
export const HOURLY_SUMS = `source, sum("rows") as "rows", sum(tokens_total) as tokens,
  sum(input_tokens + cache_write_tokens) as input, sum(output_tokens) as output,
  sum(cache_read_tokens) as cached, sum(requests) as requests, sum(cli_turns) as cliTurns,
  sum(billed_micro) as billed, sum(equivalent_micro) as equivalent, sum(unpriced) as unpriced,
  sum(estimated) as estimated`;

/** `Sums` over `usage_events`. */
export const RAW_SUMS = `source, count(*) as "rows", sum(tokens_total) as tokens,
  sum(input_tokens + cache_write_5m_tokens + cache_write_1h_tokens) as input,
  sum(output_tokens) as output, sum(cache_read_tokens) as cached,
  sum(coalesce(calls, 1)) as requests, sum(calls is null) as cliTurns,
  coalesce(sum(billed_micro), 0) as billed, coalesce(sum(equivalent_micro), 0) as equivalent,
  sum(cost_micro is null) as unpriced, sum(estimated) as estimated`;

/** Adds rows of any source without mixing the two kinds of money. */
export interface Adder {
  add(sums: Sums): void;
  tally(): Tally;
}

export function adder(): Adder {
  const total = {
    tokens: 0,
    input: 0,
    output: 0,
    cached: 0,
    requests: 0,
    cliTurns: 0,
    unpriced: 0,
    estimated: 0,
  };
  const api = { sum: 0, rows: 0, unpriced: 0 };
  const subscription = { sum: 0, rows: 0, unpriced: 0 };
  const money = ({ sum, rows, unpriced }: typeof api) =>
    rows > 0 && rows === unpriced ? null : sum;
  return {
    add(sums) {
      total.tokens += sums.tokens;
      total.input += sums.input;
      total.output += sums.output;
      total.cached += sums.cached;
      total.requests += sums.requests;
      total.cliTurns += sums.cliTurns;
      total.unpriced += sums.unpriced;
      total.estimated += sums.estimated;
      const paid =
        sums.source === 'api' ? api : sums.source === 'subscription' ? subscription : undefined;
      if (!paid) return;
      paid.sum += sums.billed + sums.equivalent;
      paid.rows += sums.rows;
      paid.unpriced += sums.unpriced;
    },
    tally: () => ({ ...total, billed: money(api), equivalent: money(subscription) }),
  };
}

/** The adder of a key, made at its first row. */
export function adderOf<K>(map: Map<K, Adder>, key: K): Adder {
  let found = map.get(key);
  if (!found) map.set(key, (found = adder()));
  return found;
}

/** Columns that a filter or a row of a breakdown names. The projection has `''` for no id. */
export const FILTER_COLUMNS = ['provider_id', 'model_id', 'agent_id', 'project_id'] as const;
export const UsageFilterSchema = z.partialRecord(z.enum(FILTER_COLUMNS), z.string().max(256));
export type UsageFilter = z.infer<typeof UsageFilterSchema>;

const Bucket = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/);
/** Hours, both ends included. */
export const SpanSchema = z.object({ from: Bucket, to: Bucket });
export type Span = z.infer<typeof SpanSchema>;

/** The condition and the values of a span and a filter. A missing id is `''` in both tables. */
export function matching(span: Span, filter: UsageFilter, table: 'hourly' | 'raw') {
  const parts = ['local_bucket >= @from', 'local_bucket <= @to'];
  for (const column of FILTER_COLUMNS) {
    if (filter[column] === undefined) continue;
    const missing = table === 'raw' && filter[column] === '';
    parts.push(missing ? `${column} is null` : `${column} = @${column}`);
  }
  return { where: parts.join(' and '), values: { ...span, ...filter } };
}
