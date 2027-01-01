import { isKnownErrorCode } from '@koda/contracts/errors';
import type { Id } from '@koda/contracts/ids';
import type { WriteTx } from '../../db';
import { invalidateProject } from '../project-activity';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL } from '../runs/rows';
import { checkRun, type EnqueueInput } from './check-run';

/** Writing a run: its row, `run.queued` in the log and in the event table, and the feed. */

export function enqueueRun(ctx: EngineCtx, tx: WriteTx, input: EnqueueInput): Id<'run'> {
  return insertRun(ctx, tx, input, checkRun(ctx, tx, input));
}

export function insertRun(
  ctx: EngineCtx,
  tx: WriteTx,
  input: EnqueueInput,
  { conv, modelId, connectionId, command, mode, runtime }: ReturnType<typeof checkRun>,
): Id<'run'> {
  const from = input.provenance;
  const ord = tx.conn
    .prepare('select coalesce(max(queue_ord), -1) + 1 from runs where session_id = ?')
    .pluck()
    .get(input.sessionId) as number;
  const id = input.runId ?? ctx.ids.next('run');
  const now = ctx.clock.now();
  tx.conn
    .prepare(
      `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
         initiating_principal,instruction_source, unattended, input_message_id, queue_ord, runtime, model_id,
         provider_connection_id, effort, permission_mode, mode_cap, mode_cap_from, retry_of_run_id,
         parent_run_id, root_run_id, depth, chain_depth, task_id, automation_run_id, lender_run_id,
         start_key, purpose, queued_at, updated_at, host_id)
       values (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         ?, ?, ?, ?, (select host_id from sessions where id = ?))`,
    )
    .run(
      id,
      input.sessionId,
      input.conversationId,
      input.agent.id,
      from.trigger,
      from.principal,
      from.instructionSource,
      from.unattended ? 1 : 0,
      input.inputMessageId ?? null,
      ord,
      runtime,
      modelId,
      connectionId,
      conv?.effort ?? input.agent.effort,
      mode,
      from.modeCap?.mode ?? null,
      from.modeCap?.from ?? null,
      from.retryOfRunId,
      from.parentRunId,
      from.rootRunId ?? id,
      from.depth,
      from.chainDepth,
      from.taskId,
      from.automationRunId,
      from.lenderRunId,
      input.startKey ?? null,
      from.purpose,
      now,
      now,
      input.sessionId,
    );
  if (!input.mirror)
    ctx.log.append(tx, input.sessionId, {
      type: 'run.queued',
      principal: from.principal,
      runId: id,
      payload: {
        runId: id,
        trigger: from.trigger,
        queueOrd: ord,
        ...command.payload,
        ...(input.inputMessageId ? { inputMessageId: input.inputMessageId } : {}),
        ...(input.listening ? { listening: true } : {}),
      },
    });
  ctx.record(
    tx,
    'run.queued',
    {
      runId: id,
      sessionId: input.sessionId,
      trigger: from.trigger,
      rootRunId: from.rootRunId ?? id,
      ...(from.parentRunId ? { parentRunId: from.parentRunId } : {}),
    },
    from.principal,
    { kind: 'run', id },
  );
  ctx.onQueued?.(tx, id);
  invalidateProject(ctx.feed, tx, input.conversationId);
  ctx.touch(tx, input.conversationId, input.agent.id);
  ctx.poke(tx);
  return id;
}

/** The session's queue head: lowest `queue_ord` among non-terminal runs. */
export function headRun(tx: Pick<WriteTx, 'conn'>, sessionId: string) {
  return tx.conn
    .prepare(
      `select id, status, agent_id, permission_mode,runtime from runs
        where session_id = ? and status in ${NON_TERMINAL_SQL} order by queue_ord limit 1`,
    )
    .get(sessionId) as
    | { id: Id<'run'>; status: string; agent_id: string; permission_mode: string; runtime: string }
    | undefined;
}

/** A failure code stored on a run is a catalogued code, or `core.internal`. */
export function catalogued(code: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  return isKnownErrorCode(code) ? code : 'core.internal';
}
