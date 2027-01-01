import type { ContextUsageEntity } from '@koda/contracts/entities/context';
import type { RunLiveFacts } from '@koda/contracts/entities/session';

/**
 * Ports of the live facts of agents (L10 §5.6): what `agents.live` and the activity feed read from
 * other modules. Every one is implemented in `core/api/compose/live.ts` over S, X and the inbox.
 */

/** S's `LiveFacts` (L06 §5.14): the non-terminal runs of an agent and its latest ended run. */
export interface RunFactsSource {
  forAgent(agentId: string): RunLiveFacts[];
  /** The same for many agents in one statement (R5686); an agent without runs is absent. */
  forAgents?(agentIds: readonly string[]): ReadonlyMap<string, RunLiveFacts[]>;
}

/** The agents that can have a mood: every non-archived agent and whether it is paused. */
export interface LiveAgents {
  list(): { id: string; paused: boolean }[];
}

/** The conversation title shown in `agent.activity.*` params (`''` when unknown). */
export interface ConversationTitles {
  title(conversationId: string): string;
}

/**
 * Whether the inbox item of a failed run is still unread (§5.6.1 row 7). A run with no inbox item
 * (the producer is package A's) counts as unread: the error shows for its 10 minutes.
 */
export interface FailureNotices {
  unread(runId: string): boolean;
}

/** X's `contextUsage` of the session the agent's context bar shows (§5.6, `contextUsage`). */
export interface AgentContextUsage {
  forAgent(agentId: string): ContextUsageEntity | null;
  forAgents?(agentIds: readonly string[]): ReadonlyMap<string, ContextUsageEntity | null>;
}

/** L17: who has a task, its key, and the name that the team gave to a state (`null`: a built-in one). */
export interface MovedTasks {
  find(
    taskId: string,
    stateId: string,
  ): { key: string; agentId: string | null; stateName: string | null } | undefined;
}

/** L06 §3.1 `SessionEventsRead`: the finished tool calls of a run, for the activity feed. */
export interface FinishedTools {
  toolFinished(
    runId: string,
  ): { stepId: string; toolName: string; classes: string[]; at: number }[];
}
