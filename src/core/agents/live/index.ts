/** Live facts of agents (L10 §5.6): mood, activity line, `agents.live` and the activity feed. */
export {
  createAgentLive,
  agentViewFacts,
  contextShareOf,
  AGENT_COALESCE_MS,
  type AgentLive,
  type AgentLiveDeps,
} from './live';
export { activityOf, moodOf, runActivityOf, workingCount, ERROR_MS, SUCCESS_MS } from './mood';
export { createActivityConsumer, type ActivityConsumer, type ActivityDeps } from './activity';
export type * from './ports';
