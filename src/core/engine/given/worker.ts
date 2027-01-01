import * as z from 'zod';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { lenderOf } from '../channels/lender';
import { instructionText, insertWorker } from '../channels/start';
import { messageOf } from '../channels/tool-context';
import { cut } from '../channels/worker-rows';
import { workerBlock } from '../channels/worker-state';
import { WORKER_LIMITS } from '@koda/contracts/entities/workers';
import type { EngineCtx } from '../runs/context';
import { readRun, requireRun, TERMINAL } from '../runs/rows';

/**
 * A worker that a run of this host asked its desktop for, and that the desktop sent here (L24b
 * §5.32). The desktop has placed it in the tree. Here it gets its card and its caller, as a worker
 * that began here does (L19 §5.4).
 */
export interface GivenWorker {
  parentRunId: string;
  rootRunId: string;
  callId: string;
}

const CallSchema = z.object({
  tool: z.string(),
  status: z.string(),
  args: z.string().transform((text) => {
    const args = z
      .object({ label: z.string(), instruction: z.string(), agent_id: z.string() })
      .partial();
    return args.catch({}).parse(JSON.parse(text));
  }),
});

const callOf = (tx: WriteTx, { callId, parentRunId }: GivenWorker) =>
  CallSchema.optional().parse(
    tx.conn
      .prepare(
        `select tool_name as tool, status, args_json as args from tool_calls
          where step_id = ? and run_id = ?`,
      )
      .get(callId, parentRunId),
  );

/** The caller has to be here, in the tree that the desktop says. */
export function callerHere(tx: WriteTx, worker: GivenWorker, agentId: string) {
  const caller = readRun(tx, worker.parentRunId);
  if (caller?.root_run_id !== worker.rootRunId)
    throw new KodaError('run.not_found', { params: { id: worker.parentRunId } });
  const call = callOf(tx, worker);
  // A call that has its result went on without the worker, and so did one of a run that is over.
  const waits = !TERMINAL.has(caller.status) && call?.tool === 'delegate' && call.status !== 'done';
  return { caller, call, waits, lenderRunId: waits ? lenderOf(tx, caller, agentId) : null };
}

/** In the transaction that wrote the run of the worker. */
export function showWorker(
  ctx: EngineCtx,
  tx: WriteTx,
  runId: string,
  { caller, call, waits }: ReturnType<typeof callerHere>,
  worker: GivenWorker,
): void {
  const run = requireRun(tx, runId);
  const { label, instruction = '', agent_id: named } = call?.args ?? {};
  const agent = ctx.agents.get(run.agent_id);
  const text = (named ? agent?.name : undefined) ?? label ?? instruction.replace(/\s+/g, ' ');
  const row = {
    ...{ run_id: runId, worker_id: runId, conversation_id: caller.conversation_id },
    ...{ worker_conversation_id: run.conversation_id, session_id: run.session_id },
    ...{ request_id: null, parent_run_id: caller.id, root_run_id: run.root_run_id },
    // The desktop posts what an assigned worker says. Nothing of that happens here.
    ...{ depth: run.depth, origin: 'delegate' as const, agent_id: named ? run.agent_id : null },
    name: cut(text.trim() || (agent?.name ?? ''), WORKER_LIMITS.nameMax),
    ...{ provider_id: run.provider_connection_id, model_id: run.model_id },
    ...{ instruction: instructionText(instruction), state: 'queued' as const, summary: null },
    ...{ block_message_id: null as string | null, block_index: null as number | null },
    ...{ synthesize: 0, detached: waits ? 0 : 1, started_at: null, ended_at: null },
  };
  const messageId = messageOf(tx, caller.id);
  if (messageId) {
    const block = workerBlock(row, 'started', ctx.clock.now());
    row.block_index = ctx.appendIn(tx, messageId, block, call ? worker.callId : undefined);
    row.block_message_id = messageId;
  }
  insertWorker(tx, row);
}
