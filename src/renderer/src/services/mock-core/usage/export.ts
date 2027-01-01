import { usd, tokensOf, type LedgerRow } from './rows';
import { hourKey } from './periods';

/** The file of `reports.export`: one line for each call, with the columns of the Core (L21 §3). */
const money = (row: LedgerRow) => usd(row.micro)?.toFixed(6) ?? null;
const COLUMNS: Record<string, (row: LedgerRow) => string | number | null> = {
  id: (row) => row.id,
  time: (row) => new Date(row.at).toISOString(),
  local_hour: (row) => hourKey(row.at),
  purpose: (row) => row.purpose,
  runtime: (row) => row.runtime,
  source: (row) => row.source,
  provider: (row) => (row.providerId ? (row.modelId.split(':')[0] ?? null) : 'device'),
  provider_id: (row) => row.providerId,
  model: (row) => row.modelLabel,
  model_id: (row) => row.modelId,
  agent_id: (row) => row.agentId,
  project_id: (row) => row.projectId,
  session_id: (row) => row.sessionId,
  run_id: (row) => row.runId,
  task_id: () => null,
  automation_run_id: () => null,
  requests: (row) => row.calls ?? 1,
  cli_turns: (row) => (row.calls === null ? 1 : 0),
  input_tokens: (row) => row.input,
  cache_write_tokens: (row) => row.cacheWrite,
  cache_read_tokens: (row) => row.cacheRead,
  output_tokens: (row) => row.output,
  tokens: tokensOf,
  billed_usd: (row) => (row.source === 'subscription' ? null : money(row)),
  equivalent_usd: (row) => (row.source === 'subscription' ? money(row) : null),
  cost_source: (row) => (row.micro === null ? 'none' : 'computed'),
  estimated: (row) => (row.estimated ? 1 : 0),
  status: () => 'ok',
  error_code: () => null,
};

/** A spreadsheet runs text that starts like a formula. */
function text(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
const cell = (value: string | number | null) =>
  value === null ? '' : typeof value === 'number' ? String(value) : text(value);

export function csvOf(rows: readonly LedgerRow[]): string {
  const read = Object.values(COLUMNS);
  const lines = rows.map((row) => read.map((column) => cell(column(row))).join(','));
  return [Object.keys(COLUMNS).join(','), ...lines, ''].join('\r\n');
}
