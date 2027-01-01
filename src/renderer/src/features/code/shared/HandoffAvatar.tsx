import { Bot } from 'lucide-react';
import { AgentAvatar, type AvatarAgent } from '@/design-system/mascots';

export interface HandoffAvatarProps {
  /** The agent the work is handed to; the plain agent icon while nobody is named. */
  agent?: AvatarAgent;
  size?: number;
}

/**
 * Leading glyph of a "hand this to an agent" button: the agent's own small, still mascot, so the
 * button reads as a person to talk to rather than an AI action.
 */
export function HandoffAvatar({ agent, size = 16 }: HandoffAvatarProps) {
  if (!agent)
    return (
      <Bot
        aria-hidden
        strokeWidth={1.75}
        className="shrink-0"
        style={{ width: size, height: size }}
      />
    );
  return <AgentAvatar agent={agent} size={size} label={null} showStatus={false} animated={false} />;
}
