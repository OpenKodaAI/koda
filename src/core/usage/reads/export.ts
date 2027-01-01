import * as z from 'zod';
import type { ReadDefinition, StreamDefinition } from '../../db';
import { SpanSchema, UsageFilterSchema, matching } from './tally.ts';

/** The file of `reports.export`: one line for each call, in pages (L21 §3, §7). */

export interface ExportPage {
  rows: number;
  text: string;
}

const PAGE_ROWS = 1_000;

/** The name of a column and its SQL. */
const COLUMNS = {
  id: 'id',
  time: 'at',
  local_hour: 'local_bucket',
  purpose: 'purpose',
  runtime: 'runtime',
  source: 'source',
  provider: 'provider_label',
  provider_id: 'provider_id',
  model: 'model_label',
  model_id: 'model_id',
  agent_id: 'agent_id',
  project_id: 'project_id',
  session_id: 'session_id',
  run_id: 'run_id',
  task_id: 'task_id',
  automation_run_id: 'automation_run_id',
  requests: 'coalesce(calls, 1)',
  cli_turns: 'calls is null',
  input_tokens: 'input_tokens',
  cache_write_tokens: 'cache_write_5m_tokens + cache_write_1h_tokens',
  cache_read_tokens: 'cache_read_tokens',
  output_tokens: 'output_tokens',
  tokens: 'tokens_total',
  billed_usd: 'billed_micro',
  equivalent_usd: 'equivalent_micro',
  cost_source: 'cost_source',
  estimated: 'estimated',
  status: 'status',
  error_code: 'error_code',
} as const;
type Column = keyof typeof COLUMNS;
const NAMES = Object.keys(COLUMNS) as Column[];
const MONEY: readonly Column[] = ['billed_usd', 'equivalent_usd'];

/** A spreadsheet runs text that starts like a formula, and labels are the words of a user. */
function text(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function cell(name: Column, value: string | number | null): string {
  if (value === null) return '';
  if (typeof value === 'string') return text(value);
  if (name === 'time') return new Date(value).toISOString();
  return MONEY.includes(name) ? (value / 1e6).toFixed(6) : String(value);
}

const input = z.object({ span: SpanSchema, filter: UsageFilterSchema });

/** The first page is the header. */
export const exportRead: StreamDefinition<z.infer<typeof input>, ExportPage> = {
  name: 'usage.export',
  input,
  *pages({ conn, check }, { span, filter }) {
    yield { rows: 0, text: `${NAMES.join(',')}\r\n` };
    const { where, values } = matching(span, filter, 'raw');
    // The index on the hour gives this order, so nothing is sorted and memory stays flat.
    const rows = conn
      .prepare(
        `select ${NAMES.map((name) => `${COLUMNS[name]} as ${name}`).join(', ')}
           from usage_events where ${where} order by local_bucket, rowid`,
      )
      .iterate(values) as IterableIterator<Record<Column, string | number | null>>;
    let lines: string[] = [];
    for (const row of rows) {
      lines.push(NAMES.map((name) => cell(name, row[name])).join(','));
      if (lines.length < PAGE_ROWS) continue;
      yield { rows: lines.length, text: `${lines.join('\r\n')}\r\n` };
      lines = [];
      check();
    }
    if (lines.length > 0) yield { rows: lines.length, text: `${lines.join('\r\n')}\r\n` };
  },
};

const cutInput = z.object({
  from: SpanSchema.shape.from,
  /** The first hour that still has its calls. */
  frozenBefore: SpanSchema.shape.from,
  filter: UsageFilterSchema,
});

/** Whether calls of the export are already deleted. Their hours are still there (§5.7). */
export const deletedRead: ReadDefinition<z.infer<typeof cutInput>, boolean> = {
  name: 'usage.deleted',
  input: cutInput,
  run({ conn }, { from, frozenBefore, filter }) {
    const { where, values } = matching({ from, to: frozenBefore }, filter, 'hourly');
    return (
      conn
        .prepare(`select exists (select 1 from usage_hourly where ${where} and local_bucket < @to)`)
        .pluck()
        .get(values) === 1
    );
  },
};
