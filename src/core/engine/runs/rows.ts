import { EffortLevelSchema, PermissionModeSchema } from '@koda/contracts/entities/common';
import { isKnownErrorCode } from '@koda/contracts/errors';
import {
  HoldReasonSchema,
  RunStateSchema,
  RunViewSchema,
  StepViewSchema,
  type RunState,
  type RunView,
  type StepView,
} from '@koda/contracts/entities/session';
import type { Id } from '@koda/contracts/ids';
import { KodaError, toIso } from '../../kernel';
import type { Db } from '../../db';
import type { ResumeTo, RunSnapshot } from './table';

/** A `runs` row (L06 §2.3; migration `…0000_engine_sessions`). */
export interface RunRow {
  id: string;
  session_id: string;
  conversation_id: string;
  agent_id: string;
  status: RunState;
  hold_reason: string | null;
  hold_until: number | null;
  resume_to: string | null;
  pause_requested: number;
  trigger: string;
  purpose: string;
  start_key: string | null;
  initiating_principal: string;
  instruction_source: string;
  unattended: number;
  input_message_id: string | null;
  queue_ord: number;
  runtime: string;
  model_id: string;
  provider_connection_id: string;
  /** The SSH host it works on. Null is this computer. */
  host_id: string | null;
  effort: string;
  permission_mode: string;
  mode_cap: string | null;
  mode_cap_from: 'delegation' | 'origin' | null;
  retry_of_run_id: string | null;
  parent_run_id: string | null;
  root_run_id: string;
  depth: number;
  chain_depth: number;
  task_id: string | null;
  automation_run_id: string | null;
  lender_run_id: string | null;
  steps_count: number;
  recovery_count: number;
  error_code: string | null;
  error_params: string | null;
  boot_id: string | null;
  queued_at: number;
  started_at: number | null;
  ended_at: number | null;
  interrupted_at: number | null;
  held_since: number | null;
  updated_at: number;
}

export const TERMINAL: ReadonlySet<RunState> = new Set(['completed', 'failed', 'cancelled']);
export const NON_TERMINAL_SQL =
  "('queued', 'running', 'waiting_approval', 'waiting_input', 'paused', 'held', 'interrupted')";

const RESUME_TO = new Set(['queued', 'waiting_approval', 'waiting_input', 'held:approval-expired']);

export function resumeToOf(row: Pick<RunRow, 'resume_to'>): ResumeTo | null {
  return row.resume_to !== null && RESUME_TO.has(row.resume_to)
    ? (row.resume_to as ResumeTo)
    : null;
}

export function readRun(db: Pick<Db, 'conn'>, id: string): RunRow | undefined {
  return db.conn.prepare('select * from runs where id = ?').get(id) as RunRow | undefined;
}

/** The retry of a run that has not ended yet (L06 §5.7). */
export function openRetryOf(db: Pick<Db, 'conn'>, id: string): Id<'run'> | undefined {
  return db.conn
    .prepare(
      `select id from runs where retry_of_run_id = ? and status in ${NON_TERMINAL_SQL}
        order by queue_ord limit 1`,
    )
    .pluck()
    .get(id) as Id<'run'> | undefined;
}

export function requireRun(db: Pick<Db, 'conn'>, id: string): RunRow {
  const row = readRun(db, id);
  if (!row) throw new KodaError('run.not_found', { params: { id } });
  return row;
}

/** These input waits belong to in-process tool calls, including L03 agent forms. */
export function hasOpenAgentInput(db: Pick<Db, 'conn'>, runId: string): boolean {
  return (
    db.conn
      .prepare(
        `select 1 from agent_inputs where run_id = ? and state = 'pending'
         union all
         select 1 from secure_forms where run_id = ? and origin = 'agent' and state = 'pending'
         union all select 1 from mcp_elicitations where run_id=? and state='pending' limit 1`,
      )
      .get(runId, runId, runId) !== undefined
  );
}

/**
 * A blocking approval (L09), a pending agent input (L08 §2.5) or a form of an MCP server (L15 §4.5)
 * keeps a wait open: a paused one (row 20), and the turn of a CLI that waits for several answers.
 */
export function hasOpenRequest(db: Pick<Db, 'conn'>, runId: string): boolean {
  return (
    db.conn
      .prepare(
        "select 1 from approvals where run_id = ? and state = 'pending' and blocking = 1 limit 1",
      )
      .get(runId) !== undefined ||
    hasOpenAgentInput(db, runId) ||
    db.conn
      .prepare("select 1 from mcp_elicitations where run_id = ? and state = 'pending' limit 1")
      .get(runId) !== undefined
  );
}

export function hasUnknownStep(db: Pick<Db, 'conn'>, runId: string): boolean {
  return (
    db.conn
      .prepare("select 1 from steps where run_id = ? and status = 'unknown' limit 1")
      .get(runId) !== undefined
  );
}

/**
 * A step that is `unknown`, or will be once recovery classifies its call: a running call in the
 * remote-effect set becomes `unknown` at boot (L08 §4.1), which blocks the resume (§6.1 step 7).
 */
export function hasOrWillHaveUnknownStep(db: Pick<Db, 'conn'>, runId: string): boolean {
  return (
    hasUnknownStep(db, runId) ||
    db.conn
      .prepare(
        "select 1 from tool_calls where run_id = ? and status = 'running' and unknown_class = 1 limit 1",
      )
      .get(runId) !== undefined
  );
}

export function snapshotOf(db: Pick<Db, 'conn'>, row: RunRow): RunSnapshot {
  const hold = HoldReasonSchema.safeParse(row.hold_reason);
  return {
    state: row.status,
    holdReason: hold.success ? hold.data : null,
    resumeTo: resumeToOf(row),
    pauseRequested: row.pause_requested === 1,
    runtime: row.runtime === 'native' ? 'native' : 'external',
    hasUnknownStep: hasUnknownStep(db, row.id),
  };
}

interface StepRow {
  id: string;
  ord: number;
  kind: string;
  status: string;
  message_id: string | null;
  error_code: string | null;
  created_at: number;
  ended_at: number | null;
  tool_name: string | null;
}

function steps(db: Pick<Db, 'conn'>, runId: string): StepView[] {
  const rows = db.conn
    .prepare(
      `select s.id, s.ord, s.kind, s.status, s.message_id, s.created_at, s.ended_at,
              case when s.kind = 'tool' then c.error_code else s.error_code end as error_code,
              (select json_extract(e.payload, '$.toolName') from session_events e
                where e.step_id = s.id and e.type = 'tool.requested' limit 1) as tool_name
         from steps s left join tool_calls c on c.step_id = s.id
        where s.run_id = ? order by s.ord desc limit 20`,
    )
    .all(runId) as StepRow[];
  return rows.reverse().flatMap((row) => {
    const parsed = StepViewSchema.safeParse({
      id: row.id,
      ord: row.ord,
      kind: row.kind,
      status: row.status,
      toolName: row.kind === 'tool' ? row.tool_name : null,
      messageId: row.message_id,
      errorCode: row.error_code,
      createdAt: toIso(row.created_at),
      endedAt: row.ended_at === null ? null : toIso(row.ended_at),
    });
    return parsed.success ? [parsed.data] : [];
  });
}

function errorOf(row: RunRow) {
  if (row.error_code === null || !isKnownErrorCode(row.error_code)) return null;
  const params: unknown = row.error_params === null ? undefined : JSON.parse(row.error_params);
  const options =
    params && typeof params === 'object'
      ? { params: params as Record<string, string | number> }
      : {};
  return new KodaError(row.error_code, options).toJSON();
}

const iso = (ms: number | null) => (ms === null ? null : toIso(ms));

/** The contract `RunView` of a row, validated (a row the schema refuses is `core.internal`). */
/** Its host has been asked to stop it and has not said so yet (L24b §4.6). */
function stopsOnHost(db: Pick<Db, 'conn'>, runId: string): boolean {
  const asked = db.conn.prepare(
    "select 1 from host_runs where run_id = ? and state = 'accepted' and pending_control = 'stop'",
  );
  return asked.get(runId) !== undefined;
}

export function toRunView(db: Pick<Db, 'conn'>, row: RunRow): RunView {
  const resumeTo = resumeToOf(row);
  const unknown = db.conn
    .prepare("select id from steps where run_id = ? and status = 'unknown' order by ord limit 16")
    .pluck()
    .all(row.id) as string[];
  // L09 §5.15's session taint (G's table; no row = clean), for L03 §5.10 in the renderer.
  const taint = db.conn
    .prepare('select state from session_taint where session_id = ?')
    .pluck()
    .get(row.session_id) as string | undefined;
  const parsed = RunViewSchema.safeParse({
    id: row.id,
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    agentId: row.agent_id,
    state: RunStateSchema.parse(row.status),
    holdReason: row.hold_reason,
    holdUntil: iso(row.hold_until),
    resumeTo: resumeTo === 'held:approval-expired' ? 'held' : resumeTo,
    pauseRequested: row.pause_requested === 1,
    trigger: row.trigger,
    instructionSource: row.instruction_source,
    unattended: row.unattended === 1,
    inputMessageId: row.input_message_id,
    queueOrd: row.queue_ord,
    runtime: row.runtime,
    modelId: row.model_id,
    effort: EffortLevelSchema.safeParse(row.effort).data ?? null,
    permissionMode: PermissionModeSchema.parse(row.permission_mode),
    retryOfRunId: row.retry_of_run_id,
    parentRunId: row.parent_run_id,
    rootRunId: row.root_run_id,
    stepsCount: row.steps_count,
    steps: steps(db, row.id),
    unknownStepIds: unknown,
    error: errorOf(row),
    queuedAt: toIso(row.queued_at),
    startedAt: iso(row.started_at),
    endedAt: iso(row.ended_at),
    updatedAt: toIso(row.updated_at),
    sessionTaint: taint ?? 'clean',
    ...(row.host_id !== null && stopsOnHost(db, row.id) ? { stopping: true } : {}),
  });
  if (!parsed.success) {
    throw new KodaError('core.internal', { detail: `run row ${row.id} is invalid` });
  }
  return parsed.data;
}
