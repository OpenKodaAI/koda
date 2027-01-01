import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Principal } from '@koda/contracts/principal';
import type { WorkTool, WorkToolName } from '../../tools';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { WorkRuns } from '../queue/ports';
import type { EngineCtx } from '../runs/context';
import type { RunRow } from '../runs/rows';
import type { Controls } from './controls';
import { isMember } from './member-rows';
import type { ChannelsDeps, RequestRow } from './ports';
import type { Requests } from './requests';
import { directWorker, inheritedDirect, startWorker, type HostCaller } from './start';
import { assignedWorker, leadCall, messageOf } from './tool-context';
import { isFinal, requireWorker } from './worker-rows';
import type { WorkerStates } from './worker-state';

/** What the `channel_*` tools do (L19 §5.2), inside the transaction of whoever asks. */

export interface ChannelWorkDeps {
  ctx: EngineCtx;
  work: WorkRuns;
  deps: ChannelsDeps;
  states: WorkerStates;
  requests: Requests;
  controls: Controls;
  /** Posts as the agent of the run; refuses when the conversation takes no message. */
  say(
    tx: WriteTx,
    input: { conversationId: string; agentId: string; runId: string; sessionId: string },
    blocks: readonly MessageBlockEntity[],
  ): void;
}

export interface AskedBy {
  /** The tool step, which is the key of what it starts. */
  stepId: string;
  /** The call was made before and is only applied now, so its run may be over (§5.4). */
  late?: true;
  host?: HostCaller;
}

export type ChannelToolName = Exclude<
  Extract<WorkToolName, `channel_${string}`>,
  // These make a channel; the ones here work in it (L19 §3.5).
  'channel_create' | 'channel_invite'
>;
export type InputOf<N extends WorkToolName> = Parameters<WorkTool<N>['execute']>[0];
export type ChannelWork = {
  [N in ChannelToolName]: (tx: WriteTx, run: RunRow, input: InputOf<N>, by: AskedBy) => object;
};

export function createChannelWork(d: ChannelWorkDeps): ChannelWork {
  const { ctx, deps } = d;

  const requireLead = (tx: WriteTx, runId: string, { late }: AskedBy) => {
    const call = leadCall(tx, runId);
    if (!call) throw new KodaError('tool.unavailable');
    // The lead asked while the request went on, and only the answer took until now.
    const over = call.request.state !== 'open';
    if (over && !(late && call.request.state === 'settled'))
      throw new KodaError('worker.not_active');
    return { ...call, over };
  };
  const requireGiver = (tx: WriteTx, run: RunRow, by: AskedBy) => {
    if (run.instruction_source === 'external') throw new KodaError('tool.unavailable');
    const call = requireLead(tx, run.id, by);
    if (call.over) d.requests.reopen(tx, call.request.id, run.id, run.id);
    return call;
  };
  const requireMember = (tx: WriteTx, conversationId: string, agentId: string) => {
    const agent = ctx.agents.get(agentId);
    if (!agent || agent.state === 'archived' || !isMember(tx, conversationId, agentId))
      throw new KodaError('channel.not_member', { params: { agentId } });
    return agent;
  };

  /**
   * With a second assignment the lead has something to put together, so the first one comes back
   * to it as well, unless the lead said otherwise (§5.2).
   */
  const synthesizeFirst = (tx: WriteTx, request: RequestRow) =>
    tx.conn
      .prepare(
        `update workers set synthesize = 1 where request_id = ? and origin = 'channel_assign'
            and synthesize = 0 and run_id in (
              select r.id from runs r join tool_calls t on r.start_key = 'assign:' || t.step_id
               where json_extract(t.args_json, '$.synthesize') is null)`,
      )
      .run(request.id);

  /** The worker behind the run. What a finished one said before may still be posted (§5.4). */
  const working = (tx: WriteTx, runId: string, { late }: AskedBy) => {
    const worker = assignedWorker(tx, runId);
    if (worker && isFinal(worker) && !late) throw new KodaError('worker.final');
    return worker;
  };

  return {
    channel_assign(tx, run, input, by) {
      const { request } = requireGiver(tx, run, by);
      const limits = deps.limits();
      requireMember(tx, run.conversation_id, input.agentId);
      if (run.depth + 1 > limits.maxDepth)
        throw new KodaError('worker.depth_limit', { params: { max: limits.maxDepth } });
      if (request.auto_assignments >= limits.assignmentsPerRequest)
        throw new KodaError('channel.assign_limit', {
          params: { max: limits.assignmentsPerRequest },
        });
      const others = request.auto_assignments > 0;
      tx.conn
        .prepare('update channel_requests set auto_assignments = auto_assignments + 1 where id = ?')
        .run(request.id);
      if (others) synthesizeFirst(tx, request);
      const messageId = messageOf(tx, run.id);
      const worker = startWorker(ctx, d.work, deps, tx, {
        caller: run,
        origin: 'channel_assign',
        agentId: input.agentId,
        instruction: input.instruction,
        requestId: request.id,
        synthesize: input.synthesize ?? others,
        key: `assign:${by.stepId}`,
        card: messageId ? { messageId, stepId: by.stepId } : null,
        ...(by.host ? { host: by.host } : {}),
      });
      return { workerId: worker.worker_id, state: worker.state };
    },

    channel_transfer(tx, run, input, by) {
      const { request } = requireGiver(tx, run, by);
      const agent = requireMember(tx, run.conversation_id, input.agentId);
      if (agent.id === run.agent_id)
        throw new KodaError('channel.not_member', { params: { agentId: agent.id } });
      if (request.transferred === 1)
        throw new KodaError('channel.assign_limit', { params: { max: 1 } });
      const started = d.work.start(tx, {
        ...inheritedDirect(run),
        agentId: agent.id,
        conversationId: run.conversation_id,
        session: 'active',
        taint: [],
        message: { author: { kind: 'system' }, blocks: [] },
        idempotencyKey: `transfer:${request.id}`,
      });
      if (started.status === 'refused')
        throw new KodaError(started.code, started.params ? { params: started.params } : {});
      directWorker(tx, started.runId, {
        requestId: request.id,
        name: agent.name,
        instruction: input.note,
      });
      tx.conn.prepare('update channel_requests set transferred = 1 where id = ?').run(request.id);
      return { workerId: started.runId, transferred: true };
    },

    channel_reply(tx, run, input, by) {
      const worker = working(tx, run.id, by);
      if (!worker) requireLead(tx, run.id, by);
      const conversationId = worker?.conversation_id ?? run.conversation_id;
      d.say(
        tx,
        { conversationId, agentId: run.agent_id, runId: run.id, sessionId: run.session_id },
        [{ type: 'text', markdown: input.markdown }],
      );
      if (worker && !isFinal(worker))
        d.states.set(tx, worker, {
          state: worker.state,
          card: 'update',
          summary: input.markdown,
        });
      return { posted: true };
    },

    channel_result(tx, run, input, by) {
      const worker = working(tx, run.id, by);
      if (!worker) throw new KodaError('tool.unavailable');
      d.say(
        tx,
        {
          conversationId: worker.conversation_id,
          agentId: run.agent_id,
          runId: run.id,
          sessionId: run.session_id,
        },
        [{ type: 'text', markdown: input.markdown }, ...(input.blocks ?? [])],
      );
      if (isFinal(worker)) return { posted: true, finished: true };
      d.states.set(tx, worker, {
        state: 'finished',
        card: 'finished',
        summary: input.markdown,
      });
      if (worker.request_id) d.requests.evaluate(tx, worker.request_id);
      return { posted: true, finished: true };
    },

    channel_cancel(tx, run, input, by) {
      const { request } = requireLead(tx, run.id, by);
      const worker = requireWorker(tx, input.workerId);
      if (worker.request_id !== request.id || worker.run_id === run.id)
        throw new KodaError('rpc.not_found');
      if (isFinal(worker)) throw new KodaError('worker.final');
      d.states.set(tx, worker, { state: worker.state, summary: input.reason });
      d.controls.cancelTree(tx, worker, `agent:${run.agent_id}` as Principal);
      return { cancelled: true };
    },
  };
}
