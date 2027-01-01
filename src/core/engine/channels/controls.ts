import { PermissionModeSchema } from '@koda/contracts/entities/common';
import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { RunCommands, Committed } from '../runs/commands';
import type { EngineCtx } from '../runs/context';
import { mirrorOfRun } from '../mirror/rows';
import type { RunTransitions } from '../runs/ports';
import { readRun, requireRun } from '../runs/rows';
import type { WorkRuns } from '../queue/ports';
import { isMember } from './member-rows';
import type { ChannelsDeps, WorkerRow } from './ports';
import { inherited, type Requests } from './requests';
import { homeOf } from './route';
import { startWorker } from './start';
import { FINAL_SQL, isFinal, requestById, requireWorker } from './worker-rows';
import type { WorkerStates } from './worker-state';

/** Stop, Continue, Reassign and Cancel of a worker (L19 §5.7), with what depends on it. */

export interface ControlDeps {
  ctx: EngineCtx;
  work: WorkRuns;
  deps: ChannelsDeps;
  states: WorkerStates;
  requests: Requests;
  transitions: RunTransitions;
  completeRun: (runId: string, status: 'stopped' | 'failed', tx?: WriteTx) => void;
  commands: () => Pick<RunCommands, 'stop'>;
}

const CONTINUE = 'Continue the work you were given. It was stopped before it was finished.';

export function createControls(d: ControlDeps) {
  const { ctx, states, transitions } = d;

  /** Everything that works for this worker ends with it, also what an earlier run of it started. */
  function cancelTree(tx: WriteTx, worker: WorkerRow, principal: Principal): void {
    const below = tx.conn
      .prepare(
        `select w.* from workers w join runs p on p.id = w.parent_run_id
          where p.session_id = ? and w.run_id <> ? and w.detached = 0 and w.state not in ${FINAL_SQL}`,
      )
      .all(worker.session_id, worker.run_id) as WorkerRow[];
    // A mention shares the session of its conversation, so only its own run ends with it.
    if (worker.origin !== 'mention') for (const child of below) cancelTree(tx, child, 'system');
    d.commands().stop({ runId: worker.run_id }, principal, tx);
  }

  const ok = (): Committed<{ ok: true }> => ({ value: { ok: true }, changeSeq: ctx.feed.head() });

  function stop(workerId: string, principal: Principal): Committed<{ ok: true }> {
    return ctx.db.write((tx) => {
      const worker = requireWorker(tx, workerId);
      if (isFinal(worker) || worker.state === 'stopped') throw new KodaError('worker.not_active');
      if (worker.origin === 'mention' || mirrorOfRun(tx, worker.run_id)) {
        // It holds the queue of the whole channel, so it ends instead of waiting to go on. A host
        // ends a run that it is told to stop (L24b §5.24).
        cancelTree(tx, worker, principal);
        return ok();
      }
      d.completeRun(worker.run_id, 'stopped', tx);
      transitions.apply(
        worker.run_id,
        'worker_stop',
        principal,
        { errorCode: 'run.user_stopped', autoResume: false },
        tx,
      );
      // Its open questions would otherwise wait for an answer nobody uses.
      ctx.onCancelled?.(worker.run_id, tx);
      tx.afterCommit(() => ctx.driver()?.abort(worker.run_id, 'stop'));
      return ok();
    });
  }

  function resume(
    workerId: string,
    text: string | undefined,
    principal: Principal,
  ): Committed<{ runId: Id<'run'> }> {
    return ctx.db.write((tx) => {
      const worker = requireWorker(tx, workerId);
      if (worker.state !== 'stopped') throw new KodaError('worker.not_stopped');
      const old = requireRun(tx, worker.run_id);
      const direct = worker.origin === 'mention';
      if (direct && !text) {
        // It answers the user's own message, so the same run goes on (L06 §4.1 row 37).
        transitions.apply(old.id, 'resume', principal, {}, tx);
        return { value: { runId: old.id as Id<'run'> }, changeSeq: ctx.feed.head() };
      }
      const agentId = worker.agent_id ?? old.agent_id;
      const started = d.work.start(tx, {
        ...inherited(old),
        trigger: direct ? 'channel' : 'delegate',
        purpose: direct ? 'chat' : 'sub-agent',
        principal,
        modeCap:
          old.mode_cap === null || old.mode_cap_from === null
            ? null
            : { mode: PermissionModeSchema.parse(old.mode_cap), from: old.mode_cap_from },
        parentRunId: old.parent_run_id,
        rootRunId: direct ? null : old.root_run_id,
        lenderRunId: old.lender_run_id,
        agentId,
        conversationId: old.conversation_id,
        session: 'active',
        taint: [],
        message: text
          ? { author: { kind: 'user' }, blocks: [{ type: 'text', markdown: text }] }
          : { author: { kind: 'system' }, blocks: [{ type: 'text', markdown: CONTINUE }] },
        idempotencyKey: `continue:${old.id}`,
      });
      if (started.status === 'refused')
        throw new KodaError(started.code, started.params ? { params: started.params } : {});
      const run = requireRun(tx, started.runId);
      tx.conn
        .prepare(
          `update workers set run_id = ?, session_id = ?, root_run_id = ?, provider_id = ?,
             model_id = ? where run_id = ?`,
        )
        .run(
          run.id,
          run.session_id,
          run.root_run_id,
          run.provider_connection_id,
          run.model_id,
          old.id,
        );
      // What it delegated goes on, and the run that continues finds it again (L19 §6).
      tx.conn
        .prepare('update workers set parent_run_id = ? where parent_run_id = ?')
        .run(run.id, old.id);
      // The old run would keep the head of the session's queue. The worker is on the new one.
      transitions.apply(old.id, 'stop', 'system', {}, tx);
      states.set(tx, requireWorker(tx, workerId), { state: 'queued', card: 'update' });
      return { value: { runId: started.runId }, changeSeq: ctx.feed.head() };
    });
  }

  function reassign(
    workerId: string,
    agentId: string,
    principal: Principal,
  ): Committed<{ workerId: Id<'run'> }> {
    return ctx.db.write((tx) => {
      const worker = requireWorker(tx, workerId);
      if (isFinal(worker)) throw new KodaError('worker.final');
      const notMember = () => new KodaError('channel.not_member', { params: { agentId } });
      if (worker.origin === 'mention' || worker.agent_id === null || !worker.parent_run_id)
        throw notMember();
      if (ctx.agents.get(agentId)?.state === 'archived')
        throw new KodaError('agent.archived', { params: { id: agentId } });
      const home = homeOf(tx, worker.conversation_id);
      if (!isMember(tx, home, agentId)) throw notMember();
      const request = worker.request_id ? requestById(tx, worker.request_id) : undefined;
      const max = d.deps.limits().assignmentsPerRequest;
      if (request) {
        if (request.auto_assignments >= max)
          throw new KodaError('channel.assign_limit', { params: { max } });
        tx.conn
          .prepare(
            'update channel_requests set auto_assignments = auto_assignments + 1 where id = ?',
          )
          .run(request.id);
      }
      const start = (card: Parameters<typeof startWorker>[4]['card']) =>
        startWorker(ctx, d.work, d.deps, tx, {
          caller: requireRun(tx, worker.parent_run_id ?? ''),
          origin: worker.origin === 'delegate' ? 'delegate' : 'channel_assign',
          agentId,
          instruction: worker.instruction,
          requestId: worker.request_id,
          synthesize: worker.synthesize === 1,
          key: `reassign:${worker.worker_id}`,
          card,
          replaces: worker,
        });
      // First the new one: the request and a waiting caller must never see the work as over.
      const next = start(cardOf(tx, worker));
      cancelTree(tx, worker, principal);
      return { value: { workerId: next.worker_id as Id<'run'> }, changeSeq: ctx.feed.head() };
    });
  }

  /** The new card goes next to the old one, unless that message is gone. */
  function cardOf(tx: WriteTx, worker: WorkerRow) {
    const id = worker.block_message_id;
    if (id === null) return null;
    const gone = tx.conn
      .prepare("select 1 from messages where id = ? and status in ('deleted', 'superseded')")
      .get(id);
    return gone ? null : { messageId: id, stepId: null };
  }

  return {
    stop,
    continue: resume,
    reassign,
    cancelTree,
    cancel(workerId: string, principal: Principal): Committed<{ ok: true }> {
      return ctx.db.write((tx) => {
        const worker = requireWorker(tx, workerId);
        if (isFinal(worker)) throw new KodaError('worker.final');
        cancelTree(tx, worker, principal);
        return ok();
      });
    },
    /** The calling run is over: nobody is left to read what it waited for. */
    callerEnded(tx: WriteTx, runId: string): void {
      const children = tx.conn
        .prepare(
          `select * from workers where parent_run_id = ? and origin = 'delegate' and detached = 0
              and state not in ${FINAL_SQL}`,
        )
        .all(runId) as WorkerRow[];
      // One on a host may have gone on without its worker. The owner of the hosts ends it (R4982).
      const stopped = readRun(tx, runId)?.status === 'cancelled';
      for (const child of children)
        if (readRun(tx, child.run_id) && (stopped || !d.deps.askedByHost?.(child.run_id)))
          cancelTree(tx, child, 'system');
    },
    /** The agent left the conversation (§5.5). */
    cancelWork(tx: WriteTx, conversationId: string, agentId: string): void {
      const workers = tx.conn
        .prepare(
          `select * from workers where conversation_id = ? and agent_id = ? and state not in ${FINAL_SQL}
            order by depth desc`,
        )
        .all(conversationId, agentId) as WorkerRow[];
      for (const worker of workers) cancelTree(tx, worker, 'system');
      const runs = tx.conn
        .prepare(
          `select id from runs where conversation_id = ? and agent_id = ?
              and status not in ('completed', 'failed', 'cancelled')`,
        )
        .pluck()
        .all(conversationId, agentId) as string[];
      for (const runId of runs) d.commands().stop({ runId }, 'system', tx);
    },
  };
}

export type Controls = ReturnType<typeof createControls>;
