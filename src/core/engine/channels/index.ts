import type { RunState } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { BlockEffects } from '../messages/blocks';
import type { Deliveries, WorkRuns } from '../queue/ports';
import type { RunCommands } from '../runs/commands';
import type { EngineCtx } from '../runs/context';
import type { RunTransitions } from '../runs/ports';
import { TERMINAL, requireRun, type RunRow } from '../runs/rows';
import { headRun } from '../queue/enqueue';
import { activeSession } from '../sessions/sessions';
import { advance, type Poster } from './advance';
import { createUpkeep } from './boot';
import { createChannelTools } from './channel-tools';
import { createChannelWork, type ChannelWorkDeps } from './channel-work';
import { createControls } from './controls';
import { createDelegateTool } from './delegate-tool';
import { joinConversation } from './join';
import { createListening } from './listening';
import { createMembers } from './members';
import { parseMentions } from './mentions';
import { payloadOf } from './payload';
import { listWorkers } from './list';
import type { ChannelHooks, ChannelsDeps, WorkerRow } from './ports';
import { createRequests } from './requests';
import { createAskedCalls } from './recorded';
import { route } from './route';
import { directWorker } from './start';
import { rosterOf, turnNotesOf } from './roster';
import { requestOfRun, requestById, workerOfRun } from './worker-rows';
import { createWorkerStates } from './worker-state';

/**
 * Channels and workers (L19): who is in a conversation, who answers, and the work agents give each
 * other. A worker is an ordinary run (L06); this module keeps its card, its request and its place
 * in the tree, always in the transaction that moves the run.
 */

export interface ChannelsModuleDeps extends ChannelsDeps {
  work: WorkRuns;
  /** Posts into another conversation without starting a run (L06 §5.10). */
  deliveries: Deliveries;
  transitions: RunTransitions;
  updateIn: BlockEffects['updateIn'];
  completeRun(runId: string, status: 'stopped' | 'failed', tx?: WriteTx): void;
  commands: () => Pick<RunCommands, 'stop'>;
}

export function createChannels(ctx: EngineCtx, deps: ChannelsModuleDeps) {
  const { work, deliveries } = deps;
  const redact = (text: string) => deps.redact?.(text) ?? text;
  const states = createWorkerStates(ctx, deps.updateIn, redact);
  const requests = createRequests(ctx, work);
  const controls = createControls({ ...deps, ctx, deps, states, requests });
  const listening = createListening(ctx, deps);

  const taintOf = (sessionId: string) => ctx.taint.state?.(sessionId) ?? 'clean';
  const post = (
    tx: WriteTx,
    from: { conversationId: string; agentId: string; runId: string; sessionId: string },
    content: Parameters<Deliveries['post']>[1]['content'],
  ) => {
    const { sessionId, ...rest } = from;
    return deliveries.post(tx, { ...rest, taint: taintOf(sessionId), content });
  };
  const poster: Poster = {
    post(tx: WriteTx, worker: WorkerRow, content) {
      if (!worker.agent_id) return;
      const result = post(
        tx,
        {
          conversationId: worker.conversation_id,
          agentId: worker.agent_id,
          runId: worker.run_id,
          sessionId: worker.session_id,
        },
        content,
      );
      if (result.status === 'refused')
        ctx.logger?.warn('worker result not posted', { runId: worker.run_id, code: result.code });
    },
  };

  /** One run moved: its worker, what waited for it, and its request follow (§4). */
  function follow(tx: WriteTx, run: RunRow, to: RunState): void {
    if (to !== 'queued') listening.end(run.id);
    const worker = workerOfRun(tx, run.id);
    if (worker && !['finished', 'failed', 'cancelled'].includes(worker.state))
      advance(ctx, states, poster, tx, worker, run, to);
    if (!TERMINAL.has(to)) return;
    controls.callerEnded(tx, run.id);
    const request = requestOfRun(tx, run);
    if (request) requests.evaluate(tx, request.id);
  }

  const hooks: ChannelHooks = {
    route(tx, conversationId, input) {
      const routed = route(ctx, tx, conversationId, input);
      return listening.applies(tx, conversationId, input, routed)
        ? { ...routed, listening: true }
        : routed;
    },
    waits: listening.waits,
    join(tx, sessionId, routed, input, principal) {
      for (const agentId of routed.joining)
        joinConversation(ctx, tx, {
          conversationId: input.conversationId,
          sessionId,
          agentId,
          via: 'mention',
          principal,
        });
    },
    accepted(tx, messageId, routed, runIds, principal) {
      if (routed.mode === null) return;
      const first = runIds[0];
      if (!first) return;
      const run = requireRun(tx, first);
      requests.open(tx, {
        id: messageId,
        conversationId: run.conversation_id,
        mode: routed.mode,
        rootRunId: routed.mode === 'routed' ? first : null,
      });
      const stored = tx.conn.prepare('select text from messages where id = ?').pluck();
      const text = stored.get(messageId) as string;
      if (routed.listening) {
        const { conversation_id: conversationId } = run;
        listening.start(tx, { conversationId, messageId, runId: first, text, principal });
      }
      if (routed.mode === 'routed') return;
      runIds.forEach((runId, i) => {
        const agent = routed.agents[i];
        if (agent)
          directWorker(tx, runId, {
            requestId: messageId,
            name: agent.name,
            instruction: text,
          });
      });
    },
    moved: follow,
    stopping(tx, runId) {
      const ids = tx.conn
        .prepare(
          `select id from channel_requests where state = 'open' and (root_run_id = ? or followup_run_id = ?)`,
        )
        .pluck()
        .all(runId, runId) as string[];
      for (const id of ids) requests.cancel(tx, id);
    },
    stopConversation(tx, conversationId, principal) {
      const session = activeSession(tx, conversationId);
      const head = session && headRun(tx, session.id);
      const latest = tx.conn
        .prepare(
          `select id from channel_requests where conversation_id = ? and state = 'open'
            order by created_at desc, rowid desc limit 1`,
        )
        .pluck()
        .get(conversationId) as string | undefined;
      const request = head
        ? requestOfRun(tx, requireRun(tx, head.id))
        : latest
          ? requestById(tx, latest)
          : undefined;
      if (!request) return false;
      const live = requests.liveRuns(tx, request);
      requests.cancel(tx, request.id);
      const stop = (runId: string) => deps.commands().stop({ runId }, principal, tx);
      for (const runId of live) {
        const worker = workerOfRun(tx, runId);
        if (worker) controls.cancelTree(tx, worker, principal);
        else stop(runId);
      }
      if (head && !live.includes(head.id)) stop(head.id);
      return true;
    },
    retried(tx, from, to) {
      const worker = workerOfRun(tx, from);
      const request = requestOfRun(tx, requireRun(tx, from));
      if (!request || (worker && worker.origin !== 'mention')) return;
      if (!worker && request.root_run_id !== from && request.followup_run_id !== from) return;
      if (worker) {
        tx.conn
          .prepare(
            `update workers set run_id = @to, root_run_id = @to, state = 'queued', summary = null,
               started_at = null, ended_at = null where run_id = @from`,
          )
          .run({ from, to });
      }
      requests.reopen(tx, request.id, from, to);
    },
    endsRun: (runId) =>
      ctx.db.conn
        .prepare(
          `select 1 from tool_calls where run_id = ? and status = 'done'
              and tool_name in ('channel_transfer', 'channel_result') limit 1`,
        )
        .get(runId) !== undefined,
  };

  const upkeep = createUpkeep({
    ctx,
    requests,
    controls,
    follow: (tx, runId, to) => follow(tx, requireRun(tx, runId), to),
  });
  const members = createMembers(ctx, (tx, conversationId, agentId) =>
    controls.cancelWork(tx, conversationId, agentId),
  );

  const toolDeps: ChannelWorkDeps = {
    ctx,
    work,
    deps,
    states,
    requests,
    controls,
    say(tx, { sessionId, ...input }, blocks) {
      const result = post(tx, { ...input, sessionId }, { blocks });
      if (result.status === 'refused') throw new KodaError(result.code);
    },
  };
  const channelWork = createChannelWork(toolDeps);

  return {
    hooks,
    members,
    workers: {
      list: (input: Parameters<typeof listWorkers>[1]) => listWorkers(ctx, input),
      stop: controls.stop,
      continue: controls.continue,
      reassign: controls.reassign,
      cancel: controls.cancel,
    },
    tools: {
      ...createChannelTools(toolDeps, channelWork),
      delegate: createDelegateTool({ ctx, work, deps, states, controls }),
    },
    /** Calls of runs that work somewhere else (§5.4). */
    asked: createAskedCalls(toolDeps, channelWork),
    /** The agents that `@Name` in a text means (§5.1). */
    mentioned: (text: string) =>
      parseMentions(text, (handle) => ctx.agents.find(handle)).agents.map(({ id }) => id),
    recompute: upkeep.recompute,
    tick: upkeep.tick,
    /** What the follow-up or the target of a transfer starts from (§5.2); null for other runs. */
    payload: (runId: string) => payloadOf(ctx, requests, runId),
    roster: (runId: string) => rosterOf(ctx, runId),
    turnNotes: (runId: string) => turnNotesOf(ctx, runId),
  };
}

export type { AskedCall, AskedCalls, HowItRuns } from './recorded';
export type Channels = ReturnType<typeof createChannels>;
