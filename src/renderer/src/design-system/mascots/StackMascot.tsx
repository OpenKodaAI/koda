import type { CSSProperties } from 'react';
import { isBusyMood, useLiveMood } from '@/shared/agents';
import type { AvatarAgent } from './AgentAvatar';
import { Mascot } from './Mascot';

export interface StackMascotProps {
  agent: AvatarAgent;
  size: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * One member of an `AgentStack`: follows the agent's live mood and only animates while the agent
 * is busy (thinking, working, speaking), so a channel of resting agents costs nothing.
 */
export function StackMascot({ agent, size, className, style }: StackMascotProps) {
  const mood = useLiveMood(agent.id, agent.mood ?? 'idle');
  return (
    <Mascot
      spec={agent.mascot}
      mood={mood}
      size={size}
      animated={isBusyMood(mood)}
      extras={false}
      className={className}
      style={style}
    />
  );
}
