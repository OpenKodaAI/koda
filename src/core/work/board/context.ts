import type { TaskActor } from '@koda/contracts/entities/tasks';
import { principalKind, type Principal } from '@koda/contracts/principal';
import type { ChangeFeed, CommandResult, Db, EventPublisher, WriteTx } from '../../db';
import { KodaError, type Clock, type IdGenerator } from '../../kernel';
import type {
  BoardAgents,
  BoardRuns,
  RunFacts,
  TaskFacets,
  TaskRunHooks,
  TaskSyncHooks,
  TriggerLinks,
  Writer,
} from './ports';

export interface TaskBoardDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  agents: BoardAgents;
  runs: BoardRuns;
  repoExists(repoId: string): boolean;
  /** `guardrails.tasks.maxChainDepth` (L09 §5.6.3). */
  maxChainDepth(): number;
  /** Absent: what `task_runs` and `task_development` say. */
  links?: TriggerLinks;
  facets?: TaskFacets;
}

export interface BoardCtx extends TaskBoardDeps {
  /** Absent until the module that starts task runs attaches itself. */
  runHooks: TaskRunHooks | undefined;
  /** Absent until the module of the external sources attaches itself. */
  syncHooks?: TaskSyncHooks;
}

/** One transaction per command, so the API's idempotency row commits with it (L01 §5.10). */
export function command<T>(ctx: BoardCtx, fn: (tx: WriteTx) => T): CommandResult<T> {
  return ctx.db.write((tx) => ({ value: fn(tx), changeSeq: ctx.feed.head() }));
}

/** The writer behind an RPC call. Only a person or the Core itself reaches these commands. */
export function writerOf(principal: Principal): Writer {
  switch (principalKind(principal)) {
    case 'local-desktop':
    case 'device':
      return { principal, actor: { kind: 'user' } };
    case 'system':
      return { principal, actor: { kind: 'system' } };
    default:
      throw new KodaError('guardrail.denied');
  }
}

/** The writer behind a tool call: the agent, with the run that carries its text. */
export function agentWriter(run: RunFacts): Writer {
  const agentId = run.agentId as Extract<TaskActor, { kind: 'agent' }>['agentId'];
  return { principal: `agent:${agentId}`, actor: { kind: 'agent', agentId }, run };
}

/** The author of a move that Koda made by itself. */
export const systemWriter = (actor: Writer['actor'] = { kind: 'system' }): Writer => ({
  principal: 'system',
  actor,
});

export const isUser = (writer: Writer): boolean => writer.actor.kind === 'user';

/** A command that would start a run answers like `tasks.start` while nothing can start one. */
export function requireRunHooks(ctx: BoardCtx): TaskRunHooks {
  if (ctx.runHooks) return ctx.runHooks;
  throw new KodaError('rpc.not_found', { detail: 'tasks.start is not implemented yet' });
}

export const notFound = (detail: string): KodaError => new KodaError('rpc.not_found', { detail });
export const invalid = (detail: string): KodaError =>
  new KodaError('rpc.invalid_input', { detail });
