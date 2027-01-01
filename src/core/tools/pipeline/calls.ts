import * as z from 'zod';
import { StepStatusSchema } from '@koda/contracts/entities/session';
import type { SessionEventType } from '@koda/contracts/entities/session-events';
import type { ToolCallState } from '@koda/contracts/entities/tool';
import type { Db, WriteTx } from '../../db';
import type { ToolCallRequest, ToolSessionLog } from '../ports';

/** The canonical form that `args_digest` is computed over (L08 §5.3 step 3). */
export { canonicalJson } from '../../kernel';

/** `tool_calls` rows (L08 §2.2) and the session events written with them (L08 §3.4). */

export interface NewCall {
  request: ToolCallRequest;
  accountId?: string | null;
  argsJson: string;
  argsDigest: string;
  classes: readonly string[];
  unknownClass: boolean;
  target: string | null;
  viewKind: string;
  now: number;
}

export interface CallEnd {
  status: ToolCallState;
  errorCode: string | null;
  preview: string | null;
  resultBlob: string | null;
  resultBytes: number | null;
  truncated: boolean;
  lostBytes: number | null;
  untrusted: boolean;
  added: number | null;
  removed: number | null;
  exitCode: number | null;
  viewKind: string | null;
}

export const CallRowSchema = z.object({
  step_id: z.string(),
  run_id: z.string(),
  session_id: z.string(),
  agent_id: z.string(),
  integration_account_id: z.string().nullable(),
  executor: z.enum(['koda', 'runtime']),
  tool_name: z.string(),
  args_json: z.string(),
  args_digest: z.string(),
  classes: z.string(),
  unknown_class: z.number(),
  status: StepStatusSchema,
  decision: z.enum(['allow', 'ask', 'deny']).nullable(),
  decision_reason: z.string().nullable(),
  approval_id: z.string().nullable(),
  resolution: z.enum(['happened', 'run_again', 'skip']).nullable(),
  target: z.string().nullable(),
  view_kind: z.string(),
  requested_at: z.number(),
  started_at: z.number().nullable(),
  ended_at: z.number().nullable(),
  exit_code: z.number().nullable(),
  error_code: z.string().nullable(),
  result_preview: z.string().nullable(),
  result_blob: z.string().nullable(),
  result_bytes: z.number().nullable(),
  truncated: z.number(),
  untrusted: z.number(),
  added: z.number().nullable(),
  removed: z.number().nullable(),
});
export type CallRow = z.infer<typeof CallRowSchema>;

export function readCall(db: Db, stepId: string): CallRow | undefined {
  const raw: unknown = db.conn.prepare('select * from tool_calls where step_id = ?').get(stepId);
  return raw === undefined ? undefined : CallRowSchema.parse(raw);
}

export function event(
  log: ToolSessionLog,
  tx: WriteTx,
  call: { sessionId: string; runId: string; stepId: string },
  type: SessionEventType,
  payload: Record<string, unknown>,
) {
  log.append(tx, {
    sessionId: call.sessionId,
    runId: call.runId,
    stepId: call.stepId,
    type,
    payload,
  });
}

export function insertCall(log: ToolSessionLog, tx: WriteTx, c: NewCall) {
  const r = c.request;
  log.openToolStep(tx, {
    ...(r.app ? { mcpApp: true as const } : {}),
    runId: r.runId,
    sessionId: r.sessionId,
    stepId: r.stepId,
  });
  tx.conn
    .prepare(
      `insert into tool_calls (step_id, run_id, session_id, agent_id, tool_name, provider_call_id,
         args_json, args_digest, classes, unknown_class, status, target, view_kind, requested_at,integration_account_id)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?,?)`,
    )
    .run(
      r.stepId,
      r.runId,
      r.sessionId,
      r.agentId,
      r.toolName.slice(0, 128),
      r.providerCallId,
      c.argsJson,
      c.argsDigest,
      JSON.stringify(c.classes),
      c.unknownClass ? 1 : 0,
      c.target,
      r.app ? 'mcp-app' : c.viewKind,
      c.now,
      c.accountId ?? null,
    );
  log.setStepStatus(tx, r.stepId, 'pending', null);
  event(log, tx, r, 'tool.requested', {
    stepId: r.stepId,
    runId: r.runId,
    toolName: r.toolName.slice(0, 128),
    classes: c.classes,
  });
}

export function setStatus(
  log: ToolSessionLog,
  tx: WriteTx,
  stepId: string,
  status: ToolCallState,
  now: number,
  extra: Record<string, string | number | null> = {},
) {
  const terminal = !['pending', 'awaiting_approval', 'running', 'unknown'].includes(status);
  const sets = ['status = @status', ...Object.keys(extra).map((k) => `${k} = @${k}`)];
  if (status === 'running') sets.push('started_at = @now');
  if (terminal) sets.push('ended_at = @now');
  tx.conn
    .prepare(`update tool_calls set ${sets.join(', ')} where step_id = @stepId`)
    .run({ ...extra, status, now, stepId });
  log.setStepStatus(tx, stepId, status, terminal ? now : null);
  // A concluded call is never replayed: its sealed exact args go with it (L08 §5.6 "Replay").
  if (status === 'done' || status === 'failed' || status === 'cancelled' || status === 'skipped') {
    tx.conn.prepare('delete from tool_call_sealed_args where step_id = ?').run(stepId);
  }
}

export function endCall(
  log: ToolSessionLog,
  tx: WriteTx,
  stepId: string,
  end: CallEnd,
  now: number,
) {
  setStatus(log, tx, stepId, end.status, now, {
    error_code: end.errorCode,
    result_preview: end.preview,
    result_blob: end.resultBlob,
    result_bytes: end.resultBytes,
    truncated: end.truncated ? 1 : 0,
    lost_bytes: end.lostBytes,
    untrusted: end.untrusted ? 1 : 0,
    added: end.added,
    removed: end.removed,
    exit_code: end.exitCode,
    ...(end.viewKind ? { view_kind: end.viewKind } : {}),
  });
}
