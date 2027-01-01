import type { Agent } from '@/domain';
import { useAgentLive } from '@/shared/agents';
import { cn } from '@/shared/lib/cn';

export interface AgentActivityLineProps {
  agent: Pick<Agent, 'id' | 'mood' | 'activity'>;
  /** Shown when the agent is doing nothing worth a line; receives the live mood. */
  fallback: (mood: Agent['mood']) => string;
  className?: string;
}

/** What an agent is doing right now, following its live state. */
export function AgentActivityLine({ agent, fallback, className }: AgentActivityLineProps) {
  const { mood, activity } = useAgentLive(agent);
  return <span className={cn('truncate', className)}>{activity ?? fallback(mood)}</span>;
}
