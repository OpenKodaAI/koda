import * as z from 'zod';
import { ToolCallKindSchema } from '@koda/contracts/entities/message-blocks';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { WriteTx } from '../../db';
import {
  insertCall,
  toolCallEvent,
  setCallStatus,
  endCall,
  markUnknown,
  unknownSetOf,
  toolCallRow,
} from '../../tools';
import { pendingKey } from '../runner/step-row';
import { toolSessionLog } from '../runner/step-rows';
import type { CliHost } from './host';

const PREVIEW = 2000;
/** A call of a CLI that has no row in `tool_calls` yet. It is kept so that a boot can close it. */
export const pending = z.object({
  stepId: idSchema('stp'),
  runId: idSchema('run'),
  sessionId: idSchema('ses'),
  agentId: idSchema('agt'),
  messageId: idSchema('msg'),
  providerCallId: z.string().length(64),
  toolName: z.string().min(1).max(128),
  viewKind: ToolCallKindSchema.default('tool'),
  target: z.string().max(512).nullable().default(null),
  classes: z.array(ToolClassSchema).max(9),
  argsDigest: z.string().length(64),
  started: z.boolean(),
  at: z.int().nonnegative(),
});
export type Pending = z.infer<typeof pending>;
export type Outcome = Extract<RuntimeEvent, { type: 'tool.finished' }>['status'];
/** How a call ended: what the CLI reported, or why no report came. */
export interface End {
  status?: Outcome | undefined;
  /** What the tool printed, or said when it failed. It is not trusted. */
  output?: string;
  /** All that it printed, when `output` is only the start. */
  bytes?: number;
  /** Koda itself was closed in the middle. It is the only case in which the text may say so. */
  recovering?: boolean;
}

export const key = (p: Pending) => pendingKey(p.runId, p.providerCallId);
const seen = (tx: WriteTx, p: Pending) =>
  tx.conn
    .prepare('select 1 from tool_calls where run_id=? and provider_call_id=?')
    .get(p.runId, p.providerCallId);

function conclusion({ status, recovering }: End, started: boolean) {
  if (status === 'ok') return { state: 'done', errorCode: null } as const;
  if (status === 'denied') return { state: 'denied', errorCode: 'guardrail.denied' } as const;
  if (status === 'error') return { state: 'failed', errorCode: 'runtime.tool_failed' } as const;
  if (!started) return { state: 'cancelled', errorCode: null } as const;
  const errorCode = recovering ? 'run.interrupted' : 'runtime.tool_cut';
  return { state: 'failed', errorCode } as const;
}

/** Writes the record of a call that only the CLI knows. True when nobody knows how it ended. */
export function save(host: CliHost, p: Pending, mediated: boolean, end: End) {
  const { ctx, deps } = host;
  const log = toolSessionLog(ctx, () => p.messageId);
  const { stepId, runId, sessionId, agentId, toolName, providerCallId, classes, argsDigest } = p;
  const call = { stepId, runId, sessionId, agentId, toolName, providerCallId, args: {} };
  const fields = { stepId, runId };
  const { output = '', bytes } = end;
  const unknownClass = unknownSetOf(classes, { processSet: classes.includes('execute') }) !== null;
  const unknown = ctx.db.writeDurable((tx) => {
    tx.conn.prepare('delete from kernel_meta where key=?').run(key(p));
    if (mediated || seen(tx, p)) {
      // The row of the mediated call took the place of this one, if there was a call.
      ctx.work.remove(tx, p.messageId, stepId);
      return false;
    }
    insertCall(log, tx, {
      request: call,
      argsJson: '{}',
      argsDigest,
      classes,
      unknownClass,
      target: p.target,
      viewKind: p.viewKind,
      now: p.at,
    });
    setCallStatus(log, tx, stepId, p.started ? 'running' : 'pending', p.at, {
      executor: 'runtime',
    });
    if (p.started)
      toolCallEvent(log, tx, call, 'tool.started', {
        ...fields,
        idempotencyKey: stepId,
        activityKey: 'agent.activity.working',
      });
    if (!end.status && p.started && unknownClass) return true;
    const resultBytes = bytes ?? Buffer.byteLength(output);
    const truncated = output.length > PREVIEW || resultBytes > Buffer.byteLength(output);
    const { state, errorCode } = conclusion(end, p.started);
    endCall(
      log,
      tx,
      stepId,
      {
        status: state,
        errorCode,
        // Plain text with its mark, like that of every other call. Who reads it for a model wraps it.
        preview: output.slice(0, PREVIEW) || null,
        resultBlob: null,
        resultBytes,
        truncated,
        lostBytes: null,
        untrusted: true,
        added: null,
        removed: null,
        exitCode: null,
        viewKind: null,
      },
      ctx.clock.now(),
    );
    if (state === 'done')
      toolCallEvent(log, tx, call, 'tool.finished', { ...fields, resultBytes, truncated });
    if (state === 'denied')
      toolCallEvent(log, tx, call, 'tool.denied', { ...fields, reasonCodes: ['runtime'] });
    if (state === 'failed') toolCallEvent(log, tx, call, 'tool.failed', { ...fields, errorCode });
    if (state === 'cancelled')
      toolCallEvent(log, tx, call, 'tool.cancelled', { ...fields, reason: 'interrupted' });
    return false;
  });
  if (unknown && !end.recovering)
    markUnknown(
      { db: ctx.db, log, clock: ctx.clock, approvals: deps.toolApprovals },
      call,
      'runtime',
    );
  return unknown;
}

/** The call has no row in `tool_calls` before its owner is known. */
export const startedRow = (p: Pending) =>
  toolCallRow({
    stepId: p.stepId,
    toolName: p.toolName,
    status: 'running',
    viewKind: p.viewKind,
    target: p.target,
    preview: null,
    errorCode: null,
    added: null,
    removed: null,
  });

export function recoverNotifications(host: CliHost) {
  const { ctx } = host;
  const rows = ctx.db.conn
    .prepare("select value from kernel_meta where key glob 'runtime.pending.*'")
    .pluck()
    .all() as string[];
  for (const raw of rows) {
    const p = pending.parse(JSON.parse(raw));
    const valid = ctx.db.conn
      .prepare('select 1 from runs where id=? and agent_id=? and session_id=?')
      .get(p.runId, p.agentId, p.sessionId);
    // Reconstruct running rows before boot classification so unknown outcomes gate auto-resume.
    save(host, p, !valid, { recovering: true });
  }
}
