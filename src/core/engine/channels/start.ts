import { WORKER_LIMITS } from '@koda/contracts/entities/workers';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { readMirror } from '../mirror/rows';
import type { RunProvenance, WorkRuns } from '../queue/ports';
import type { EngineCtx } from '../runs/context';
import { requireRun, type RunRow } from '../runs/rows';
import { handoffOf } from './handoff';
import { lenderOf } from './lender';
import type { ChannelsDeps, WorkerPlace, WorkerRow } from './ports';
import { inherited } from './requests';
import { cut, workerOfRun } from './worker-rows';
import { openWorkerConversation } from './worker-conversation';
import { workerBlock } from './worker-state';

/**
 * Starting a worker (L19 §5.4): its own hidden conversation, its run and its card are written
 * together. A refusal throws, and the caller's transaction leaves nothing behind.
 */

export interface WorkerStart {
  caller: RunRow;
  origin: 'channel_assign' | 'delegate';
  /** Null starts a worker without a name of its own, as the caller's agent. */
  agentId: string | null;
  instruction: string;
  label?: string | undefined;
  /** Only for an anonymous worker, already checked. */
  model?: string | undefined;
  requestId: string | null;
  synthesize: boolean;
  key: string;
  /** The message that shows the card, and the tool step that asked for the worker. */
  card: { messageId: string; stepId: string | null } | null;
  /** The sessions the worker continues; the caller's is always one of them for its taint. */
  replaces?: WorkerRow;
  alone?: Alone;
  host?: HostCaller;
  place?: WorkerPlace | undefined;
}

/** The caller runs on a host (L24b §5.32). */
export interface HostCaller {
  /** What taints the worker, whatever the host says about its caller (R79). */
  source: string;
  /** The worker runs there too. Otherwise it runs on this computer. */
  stays: boolean;
}

/** Nobody waits for the worker, so the end of its caller does not end it (§5.4). */
export interface Alone {
  /** The call that asked for it. It starts one worker, however often it is applied. */
  callId: string;
  /** A person started it now: it pays for itself, in that person's name. */
  own?: Principal;
}

const TRUNCATED = '\n\n[The rest of this instruction was cut because it was too long.]';

export function instructionText(text: string): string {
  const max = WORKER_LIMITS.instructionMax;
  return text.length <= max ? text : cut(text, max - TRUNCATED.length) + TRUNCATED;
}

/** L19 §5.4: at most the caller's authority, whatever the target agent may do by itself. */
export function delegated(caller: RunRow, lenderRunId: string | null): RunProvenance {
  return {
    ...inherited(caller),
    trigger: 'delegate',
    purpose: 'sub-agent',
    principal: `agent:${caller.agent_id}` as Principal,
    instructionSource: 'agent',
    depth: caller.depth + 1,
    parentRunId: caller.id,
    rootRunId: caller.root_run_id,
    lenderRunId,
  };
}

export function startWorker(
  ctx: EngineCtx,
  work: WorkRuns,
  deps: ChannelsDeps,
  tx: WriteTx,
  input: WorkerStart,
): WorkerRow {
  const { caller, replaces, alone, place } = input;
  const mirror = readMirror(tx, caller.session_id);
  const before = tx.conn.prepare('select id from runs where start_key = ?').pluck().get(input.key);
  const first = typeof before === 'string' ? workerOfRun(tx, before) : undefined;
  if (first) return first;
  place?.open(tx);
  const agent = ctx.agents.get(input.agentId ?? caller.agent_id);
  if (!agent) throw new KodaError('agent.not_found', { params: { id: input.agentId ?? '' } });
  const instruction = instructionText(input.instruction);
  const name = cut(
    input.agentId ? agent.name : (input.label ?? instruction.replace(/\s+/g, ' ')),
    WORKER_LIMITS.nameMax,
  ).trim();
  const now = ctx.clock.now();
  const origin = replaces?.conversation_id ?? caller.conversation_id;
  const conversationId = openWorkerConversation(ctx, tx, {
    ...{ origin, name, agentId: agent.id, model: input.model },
    ...{ here: input.host?.stays === false, id: place?.conversationId },
  });

  const sources = [caller.session_id, ...(replaces ? [replaces.session_id] : [])];
  const states = sources.map((id) => ctx.taint.state?.(id) ?? 'clean');
  const handoff = handoffOf(ctx.db, replaces?.session_id ?? caller.session_id);
  const markdown = handoff
    ? `${instruction}\n\nWhat happened before, as information:\n${deps.wrap(
        `session:${replaces?.session_id ?? caller.session_id}`,
        handoff,
      )}`
    : instruction;
  const started = work.start(tx, {
    ...delegated(
      caller,
      input.origin === 'delegate' && !alone ? lenderOf(tx, caller, agent.id) : null,
    ),
    ...(alone?.own ? { principal: alone.own, rootRunId: null, depth: 0 } : {}),
    agentId: agent.id,
    conversationId,
    session: 'active',
    taint: [
      ...(states.includes('tainted') ? ['worker'] : []),
      // Also when a person gives the work of a host's worker to another agent.
      ...(mirror || input.host ? [input.host?.source ?? `host:${mirror?.host_id}`] : []),
    ],
    message: {
      author: { kind: 'system' },
      blocks: [{ type: 'text', markdown: deps.redact?.(markdown) ?? markdown }],
    },
    idempotencyKey: input.key,
  });
  if (started.status === 'refused')
    throw new KodaError(started.code, started.params ? { params: started.params } : {});
  // `exposed` travels too: what the caller only saw, its worker has to count as seen.
  for (const id of sources) ctx.taint.seed(id, started.sessionId, tx);

  place?.began(tx, started.runId);

  const run = requireRun(tx, started.runId);
  const row: WorkerRow = {
    run_id: run.id,
    worker_id: run.id,
    conversation_id: origin,
    worker_conversation_id: conversationId,
    session_id: run.session_id,
    request_id: input.requestId,
    parent_run_id: caller.id,
    root_run_id: run.root_run_id,
    depth: run.depth,
    origin: input.origin,
    agent_id: input.agentId,
    name,
    provider_id: run.provider_connection_id,
    model_id: run.model_id,
    instruction,
    state: 'queued',
    summary: null,
    block_message_id: null,
    block_index: null,
    synthesize: input.synthesize ? 1 : 0,
    detached: alone ? 1 : 0,
    started_at: null,
    ended_at: null,
  };
  // The log of a mirror is its host's, which shows the worker itself (L24b §5.32).
  if (input.card && !mirror) {
    const block = workerBlock(row, 'started', now);
    row.block_index = ctx.appendIn(tx, input.card.messageId, block, input.card.stepId ?? undefined);
    row.block_message_id = input.card.messageId;
  }
  insertWorker(tx, row, alone?.callId);
  return row;
}

export function insertWorker(tx: WriteTx, row: WorkerRow, deferredCallId?: string): void {
  tx.conn
    .prepare(
      `insert into workers (run_id, worker_id, conversation_id, worker_conversation_id, session_id,
         request_id, parent_run_id, root_run_id, depth, origin, agent_id, name, provider_id, model_id,
         instruction, state, summary, block_message_id, block_index, synthesize, detached,
         deferred_call_id, started_at, ended_at)
       values (@run_id, @worker_id, @conversation_id, @worker_conversation_id, @session_id,
         @request_id, @parent_run_id, @root_run_id, @depth, @origin, @agent_id, @name, @provider_id,
         @model_id, @instruction, @state, @summary, @block_message_id, @block_index, @synthesize,
         @detached, @deferred_call_id, @started_at, @ended_at)`,
    )
    .run({ ...row, deferred_call_id: deferredCallId ?? null });
}

/** A member's answer in the conversation itself (§5.1): an ordinary run without a card. */
export function directWorker(
  tx: WriteTx,
  runId: string,
  input: { requestId: string; name: string; instruction: string },
): void {
  const run = requireRun(tx, runId);
  insertWorker(tx, {
    run_id: run.id,
    worker_id: run.id,
    conversation_id: run.conversation_id,
    worker_conversation_id: null,
    session_id: run.session_id,
    request_id: input.requestId,
    parent_run_id: null,
    root_run_id: run.id,
    depth: 0,
    origin: 'mention',
    agent_id: run.agent_id,
    name: cut(input.name, WORKER_LIMITS.nameMax),
    provider_id: run.provider_connection_id,
    model_id: run.model_id,
    instruction: instructionText(input.instruction),
    state: 'queued',
    summary: null,
    block_message_id: null,
    block_index: null,
    synthesize: 0,
    detached: 0,
    started_at: null,
    ended_at: null,
  });
}

/** A transfer (§5.2): the target answers in the conversation, with at most the lead's authority. */
export function inheritedDirect(caller: RunRow): RunProvenance {
  return {
    ...inherited(caller),
    principal: `agent:${caller.agent_id}` as Principal,
    instructionSource: 'agent',
    depth: 0,
  };
}
