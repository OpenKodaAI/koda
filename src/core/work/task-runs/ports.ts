import type { Principal } from '@koda/contracts/principal';
import type { RunState } from '@koda/contracts/entities/session';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../../db';
import type { WorkRuns } from '../../engine';
import type { Clock, IdGenerator } from '../../kernel';
import type { TaskBoard } from '../board';

/** What task runs need from the engine, the agents and the policy (L17 §4.3, §5.3, §5.13). */

/** A run of a task: the assignee's work, or the lead's search for one. */
export interface EngineRun {
  id: string;
  taskId: string | null;
  /** The run that delegated this one. */
  parentRunId: string | null;
  agentId: string;
  conversationId: string;
  sessionId: string;
  status: RunState;
  purpose: string;
  /** Who the run answers for. */
  principal: Principal;
  unattended: boolean;
  /** Its last change of state. */
  at: number;
}

export interface TaskEngine {
  start: WorkRuns['start'];
  /** Ends a run in the caller's transaction, whatever it was doing. */
  stop(tx: WriteTx, runId: string, principal: Principal): void;
  /** Opens the conversation of a task with an agent. */
  open(tx: WriteTx, input: { taskId: string; agentId: string; title: string }): string;
  /** Whether that conversation can still take a run. */
  usable(conversationId: string): boolean;
  run(runId: string): EngineRun | undefined;
  /** Runs of the task that have not ended, in the order they were asked for. No workers. */
  live(taskId: string): EngineRun[];
  /** The newest run in which the lead was asked about the task. */
  lastRouting(taskId: string): EngineRun | undefined;
  /** Runs that an agent's instruction started on these tasks (L09 §5.6.3). */
  systemStarts(taskIds: readonly string[]): number;
  /** The end of a session as text, without a model call (L19 §5.4). */
  handoff(sessionId: string): string | null;
  /** Whether the session has read text of a third party. */
  tainted(sessionId: string): boolean;
  /** The first line of the last thing the agent said in the run. */
  said(runId: string): string;
}

export interface TeamMember {
  id: string;
  name: string;
  role: string;
}

export interface TaskAgents {
  /** Every agent that can still work. */
  team(): readonly TeamMember[];
  /** False for an archived agent and for one that is gone. */
  works(agentId: string): boolean;
  leadId(): string | null;
}

export interface TaskRunDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  board: Pick<TaskBoard, 'reads' | 'writes'>;
  engine: TaskEngine;
  agents: TaskAgents;
  /** L09 §5.16. */
  killSwitch: { isEngaged(): boolean };
  /** Wraps a third party's or a model's text as data (L09 §5.7). */
  untrusted(text: string, source: string): string;
  limits: { chainDepth(): number; startsPerRoot(): number };
  warn(message: string, fields: Record<string, unknown>): void;
}
