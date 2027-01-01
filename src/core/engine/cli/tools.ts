import * as z from 'zod';
import type { RuntimeEvent } from '@koda/contracts/entities/runtime';
import { ToolClassSchema } from '@koda/contracts/entities/tool';
import { idSchema } from '@koda/contracts/schemas/ids';
import { createKernelMeta, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import {
  insertCall,
  toolCallEvent,
  setCallStatus,
  endCall,
  canonicalJson,
  markUnknown,
  unknownSetOf,
  stripAnsi,
  toolDigest,
  toolCallRow,
} from '../../tools';
import { pendingKey } from '../runner/step-row';
import { toolSessionLog } from '../runner/step-rows';
import type { Attempt, CliHost } from './host';

type ToolEvent = Extract<RuntimeEvent, { callId: string }>;
const pending = z.object({
  stepId: idSchema('stp'),
  runId: idSchema('run'),
  sessionId: idSchema('ses'),
  agentId: idSchema('agt'),
  messageId: idSchema('msg'),
  providerCallId: z.string().length(64),
  toolName: z.string().min(1).max(128),
  classes: z.array(ToolClassSchema).max(9),
  argsDigest: z.string().length(64),
  started: z.boolean(),
  at: z.int().nonnegative(),
});
type Pending = z.infer<typeof pending>;
const key = (p: Pending) => pendingKey(p.runId, p.providerCallId);
const seen = (tx: WriteTx, p: Pending) =>
  tx.conn
    .prepare('select 1 from tool_calls where run_id=? and provider_call_id=?')
    .get(p.runId, p.providerCallId);
type Outcome = Extract<ToolEvent, { type: 'tool.finished' }>['status'];
function conclusion(status: Outcome | undefined, started: boolean) {
  if (status === 'ok') return { state: 'done', errorCode: null } as const;
  if (status === 'denied') return { state: 'denied', errorCode: 'guardrail.denied' } as const;
  if (status === 'error' || started)
    return { state: 'failed', errorCode: 'run.interrupted' } as const;
  return { state: 'cancelled', errorCode: null } as const;
}
function save(
  host: CliHost,
  p: Pending,
  mediated: boolean,
  status?: Outcome,
  output = '',
  recovering = false,
) {
  const { ctx, deps } = host;
  const log = toolSessionLog(ctx, () => p.messageId);
  const { stepId, runId, sessionId, agentId, toolName, providerCallId, classes, argsDigest } = p;
  const call = { stepId, runId, sessionId, agentId, toolName, providerCallId, args: {} };
  const fields = { stepId, runId };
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
      target: null,
      viewKind: 'tool',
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
    if (!status && p.started && unknownClass) return true;
    const resultBytes = Buffer.byteLength(output);
    const preview = output
      ? deps.context.envelope.wrap('runtime:' + stepId, output.slice(0, 2000))
      : null;
    const truncated = output.length > 2000;
    const { state, errorCode } = conclusion(status, p.started);
    endCall(
      log,
      tx,
      stepId,
      {
        status: state,
        errorCode,
        preview,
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
  if (unknown && !recovering)
    markUnknown(
      { db: ctx.db, log, clock: ctx.clock, approvals: deps.toolApprovals },
      call,
      'runtime',
    );
  return unknown;
}
/** The call has no row in `tool_calls` before its owner is known. */
const startedRow = (p: Pending) =>
  toolCallRow({
    stepId: p.stepId,
    toolName: p.toolName,
    status: 'running',
    viewKind: 'tool',
    target: null,
    preview: null,
    errorCode: null,
    added: null,
    removed: null,
  });

/** Permission callbacks can arrive after item/started. Keep only digests until ownership is known. */
export function notifications(host: CliHost, a: Attempt, sessionId: string, agentId: string) {
  const { ctx, deps } = host;
  const meta = createKernelMeta(ctx);
  const inflight = new Map<string, { row: Pending; output: string }>();
  function publish(id: string, status?: Outcome) {
    const current = inflight.get(id);
    if (!current) return false;
    const result = save(
      host,
      current.row,
      deps.runtimes.hasMediated(a.runId, id),
      status,
      deps.context.redactor.redact(stripAnsi(current.output)).text,
    );
    inflight.delete(id);
    return result;
  }
  function accept(e: ToolEvent) {
    const id = e.callId;
    if (deps.runtimes.hasMediated(a.runId, id)) {
      publish(id);
      return;
    }
    let current = inflight.get(id);
    if (!current) {
      const row = pending.parse({
        stepId: ctx.ids.next('stp'),
        runId: a.runId,
        sessionId,
        agentId,
        messageId: a.messageId,
        providerCallId: toolDigest(canonicalJson([a.runId, id])),
        toolName: 'runtime.tool',
        argsDigest: toolDigest('{}'),
        classes: ['execute', 'write', 'network'],
        started: false,
        at: ctx.clock.now(),
      });
      current = { row, output: '' };
      inflight.set(id, current);
    }
    const p = current.row;
    if (e.type === 'tool.finished') {
      if (e.status !== 'denied') p.started = true;
      publish(id, e.status);
      return;
    }
    if (e.type === 'tool.requested') {
      p.toolName =
        deps.context.redactor.redact(stripAnsi(e.tool)).text.slice(0, 128) || 'runtime.tool';
      p.classes = z.array(ToolClassSchema).parse(e.riskClasses);
      p.argsDigest = toolDigest(canonicalJson(e.input ?? {}));
    } else {
      p.started = true;
      if (e.type === 'tool.output') {
        if (current.output.length + e.chunk.length > 16 * 1024 * 1024)
          throw new KodaError('runtime.protocol_error');
        const first = current.output.length === 0;
        current.output += e.chunk;
        if (!first) return;
      }
    }
    if (!p.started) return;
    // What the agent said before the call stands before its row.
    a.release?.();
    ctx.db.writeDurable((tx) => {
      meta.set(tx, key(p), p);
      const row = startedRow(p);
      if (row) ctx.work.row(tx, p.messageId, row, { create: true });
    });
  }
  return {
    accept,
    drain() {
      let unknown = false;
      for (const id of inflight.keys()) if (publish(id)) unknown = true;
      return unknown;
    },
  };
}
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
    save(host, p, !valid, undefined, '', true);
  }
}
