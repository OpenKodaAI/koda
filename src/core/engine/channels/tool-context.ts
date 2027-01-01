import type { ToolCtx } from '../../tools';
import type { WriteTx, Db } from '../../db';
import { KodaError } from '../../kernel';
import { readRun, requireRun, type RunRow } from '../runs/rows';
import type { RequestRow, WorkerRow } from './ports';
import { requestOfRun, workerOfRun } from './worker-rows';

/** Who may call the channel tools (L19 §3.3), read from the run each time. */

type Reader = Pick<Db, 'conn'>;

export interface LeadCall {
  run: RunRow;
  request: RequestRow;
}

function leads(db: Reader, run: RunRow): boolean {
  return (
    db.conn
      .prepare(
        "select 1 from conversations where id = ? and kind = 'channel' and lead_agent_id = ?",
      )
      .get(run.conversation_id, run.agent_id) !== undefined
  );
}

/** The lead's own run in a channel, for a request that still goes on. */
export function leadCall(db: Reader, runId: string): LeadCall | undefined {
  const run = readRun(db, runId);
  if (!run || !leads(db, run)) return undefined;
  const request = requestOfRun(db, { id: run.id, root_run_id: run.root_run_id });
  return request ? { run, request } : undefined;
}

/** A member at work on something the lead gave it. */
export function assignedWorker(db: Reader, runId: string): WorkerRow | undefined {
  const worker = workerOfRun(db, runId);
  return worker?.origin === 'channel_assign' ? worker : undefined;
}

/** The calling run, checked against the call; a stopped one calls nothing any more. */
export function callerOf(tx: WriteTx, call: ToolCtx): RunRow {
  call.signal.throwIfAborted();
  const run = requireRun(tx, call.runId);
  if (run.agent_id !== call.agentId || run.session_id !== call.sessionId)
    throw new KodaError('guardrail.denied');
  return run;
}

/** The message the calling run writes, which shows the card of a new worker. */
export function messageOf(tx: WriteTx, runId: string): string | null {
  return (
    (tx.conn
      .prepare(
        `select id from messages where run_id = ? and author_kind = 'agent'
            and session_id = (select session_id from runs where id = ?)
            and status not in ('deleted', 'superseded') order by status = 'streaming' desc, ord desc limit 1`,
      )
      .pluck()
      .get(runId, runId) as string | undefined) ?? null
  );
}
