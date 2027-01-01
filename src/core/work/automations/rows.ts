import type { AutomationRun, SkipReason } from '@koda/contracts/entities/automation-runs';
import type { Automation, PausedReason } from '@koda/contracts/entities/automations';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';

/** The rows of L18 §2.1 and §2.2 as SQLite holds them. */

export interface AutomationRow {
  id: string;
  owner_kind: 'workspace' | 'agent';
  agent_id: string | null;
  name: string;
  description: string;
  prompt: string;
  trigger_kind: 'schedule' | 'event' | 'webhook';
  trigger_label: string;
  cron: string | null;
  tz: string | null;
  missed_policy: 'skip' | 'run-once' | 'catch-up';
  catch_up_max: number;
  overlap: 'skip' | 'queue';
  event_source: string | null;
  event_account_id: string | null;
  event_name: string | null;
  event_scope: string | null;
  event_delivery: 'auto' | 'poll' | 'webhook' | 'stream';
  filter: string;
  payload_is_request: number;
  webhook_token: string | null;
  webhook_secret_ref: string | null;
  webhook_scheme: 'koda' | 'standard' | 'github';
  thread_path: string | null;
  precheck_argv: string | null;
  precheck_cwd: string | null;
  skip_if_unchanged: number;
  destination_kind: 'conversation' | 'inbox' | 'none';
  destination_conversation_id: string | null;
  destination_label: string;
  model_id: string | null;
  max_run_seconds: number;
  max_runs_per_hour: number;
  host_id: string | null;
  runs_on_host: number;
  rev: number;
  run_conversation_id: string | null;
  enabled: number;
  paused_reason: PausedReason | null;
  paused_on: string | null;
  author_kind: Automation['author'];
  author_run_id: string | null;
  origin_mode_cap: 'plan' | 'ask' | 'auto-edit' | 'full-access' | null;
  chain_depth: number;
  handoff_after: number | null;
  consecutive_failures: number;
  last_scheduled_at: number | null;
  next_run_at: number | null;
  last_fingerprint: string | null;
  created_at: number;
  updated_at: number;
}

export interface RunRow {
  id: string;
  automation_id: string;
  cause: AutomationRun['cause'];
  scheduled_at: number | null;
  local_occurrence: string | null;
  missed_from: number | null;
  missed_to: number | null;
  missed_count: number | null;
  trigger_ref: string | null;
  status: AutomationRun['status'] | 'prechecking';
  skip_reason: SkipReason | null;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  active_seconds: number;
  session_id: string | null;
  run_id: string | null;
  summary: string | null;
  output_message_id: string | null;
  inbox_item_id: string | null;
  error: string | null;
  payload_blob: string | null;
  fingerprint: string | null;
  chain_depth: number;
  tainted: number;
  origin: 'local' | 'host';
  host_id: string | null;
  delivered_at: number | null;
  /** What fired it, equal on every computer. */
  occurrence_key: string | null;
  dup_of_run_id: string | null;
}

export type Conn = Pick<WriteTx['conn'], 'prepare'>;

export const OPEN_SQL = "('queued', 'prechecking', 'running')";

export const readAutomation = (conn: Conn, id: string) =>
  conn.prepare<[string], AutomationRow>('select * from automations where id = ?').get(id);

export const readRunRow = (conn: Conn, id: string) =>
  conn.prepare<[string], RunRow>('select * from automation_runs where id = ?').get(id);

export function requireAutomation(conn: Conn, id: string): AutomationRow {
  const row = readAutomation(conn, id);
  if (!row) throw new KodaError('rpc.not_found');
  return row;
}

export type Columns<Row> = Partial<{ [K in keyof Row]: Row[K] }>;

/** Column names come from the row types above, never from input. */
function assignments(values: object): string {
  return Object.keys(values)
    .map((column) => `${column} = @${column}`)
    .join(', ');
}

/** 0 when a unique key was taken already. */
export function insertRow(conn: Conn, table: 'automations' | 'automation_runs', values: object) {
  const columns = Object.keys(values);
  return conn
    .prepare(
      `insert into ${table} (${columns.join(', ')})
       values (${columns.map((column) => `@${column}`).join(', ')})
       on conflict do nothing`,
    )
    .run(values).changes;
}

export function patchAutomation(conn: Conn, id: string, values: Columns<AutomationRow>): void {
  conn
    .prepare(`update automations set ${assignments(values)} where id = @key`)
    .run({ ...values, key: id });
}

export function patchRun(conn: Conn, id: string, values: Columns<RunRow>): void {
  conn
    .prepare(`update automation_runs set ${assignments(values)} where id = @key`)
    .run({ ...values, key: id });
}

/**
 * A nominal local time keeps one occurrence from running twice while the schedule stays the same
 * (§5.3). Under other fields or in another zone the same local time is another occurrence (R4708).
 */
export function forgetLocalTimes(conn: Conn, automationId: string): void {
  conn
    .prepare(
      `update automation_runs set local_occurrence = null
        where automation_id = ? and local_occurrence is not null`,
    )
    .run(automationId);
}
