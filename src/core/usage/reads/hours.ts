import type { ReadContext } from '../../db';
import {
  adder,
  adderOf,
  matching,
  type Adder,
  type Span,
  type Sums,
  type Tally,
  type UsageFilter,
} from './tally.ts';

/** One pass over the hours of the projection, and what a report collects from it. */

export interface PointRow {
  /** An hour or a day, as the input asks. */
  bucket: string;
  tally: Tally;
  providers: { id: string; tally: Tally }[];
}

export interface GroupRow {
  /** `''`: no connection, no agent or no project. */
  id: string;
  /** From the newest call. */
  label: string;
  tally: Tally;
  /** The same row in the period before. Null when it had no call. */
  previous: Tally | null;
}

export interface HourRow extends Sums {
  bucket: string;
  weekday: number;
  provider: string;
  model: string;
  agent: string;
  project: string;
  brand: string;
  providerLabel: string;
  modelLabel: string;
}

const CHECK_EVERY = 4_096;

/** Every hour of the projection in order, so the labels that stay are those of the newest one. */
export function eachHour(
  { conn, check }: ReadContext,
  span: Span,
  filter: UsageFilter,
  visit: (row: HourRow) => void,
): void {
  const { where, values } = matching(span, filter, 'hourly');
  const rows = conn
    .prepare(
      `select local_bucket as bucket, local_weekday as weekday, provider_id as provider,
         model_id as model, agent_id as agent, project_id as project, provider_brand as brand,
         provider_label as providerLabel, model_label as modelLabel, source, "rows",
         tokens_total as tokens, input_tokens + cache_write_tokens as input,
         output_tokens as output, cache_read_tokens as cached, requests, cli_turns as cliTurns,
         billed_micro as billed, equivalent_micro as equivalent, unpriced, estimated
       from usage_hourly where ${where} order by local_bucket`,
    )
    .iterate(values) as IterableIterator<HourRow>;
  let seen = 0;
  for (const row of rows) {
    if (++seen % CHECK_EVERY === 0) check();
    visit(row);
  }
}

const bucketOf = (row: HourRow, unit: 'hour' | 'day') =>
  unit === 'hour' ? row.bucket : row.bucket.slice(0, 10);

export function pointCollector(unit: 'hour' | 'day') {
  const points = new Map<string, { sum: Adder; providers: Map<string, Adder> }>();
  return {
    add(row: HourRow) {
      const bucket = bucketOf(row, unit);
      let point = points.get(bucket);
      if (!point) points.set(bucket, (point = { sum: adder(), providers: new Map() }));
      point.sum.add(row);
      adderOf(point.providers, row.provider).add(row);
    },
    rows: (): PointRow[] =>
      [...points].map(([bucket, { sum, providers }]) => ({
        bucket,
        tally: sum.tally(),
        providers: [...providers].map(([id, one]) => ({ id, tally: one.tally() })),
      })),
  };
}

export function groupCollector(key: (row: HourRow) => string, label: (row: HourRow) => string) {
  const current = new Map<string, Adder>();
  const before = new Map<string, Adder>();
  const labels = new Map<string, string>();
  return {
    add(row: HourRow) {
      const id = key(row);
      adderOf(current, id).add(row);
      labels.set(id, label(row));
    },
    addPrevious: (row: HourRow) => adderOf(before, key(row)).add(row),
    rows: (): GroupRow[] =>
      [...current].map(([id, sum]) => ({
        id,
        label: labels.get(id) ?? '',
        tally: sum.tally(),
        previous: before.get(id)?.tally() ?? null,
      })),
  };
}
