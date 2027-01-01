import { cn } from '@/shared/lib/cn';
import { AgentAvatar, type AvatarAgent } from './AgentAvatar';

export interface AgentMentionProps {
  agent: AvatarAgent;
  /** Mascot size in pixels. Default 18, which sits on a 13–14px line. */
  size?: number;
  className?: string;
}

/**
 * A mentioned agent inline with text: its static mascot, centred on the line, and its name in
 * the link colour. Read-only; wrap it in a link or button to make it open the agent.
 */
export function AgentMention({ agent, size = 18, className }: AgentMentionProps) {
  return (
    <span
      className={cn(
        'inline-flex items-baseline gap-1 align-baseline font-medium text-info',
        className,
      )}
    >
      <AgentAvatar
        agent={agent}
        size={size}
        mood="idle"
        animated={false}
        showStatus={false}
        label={null}
        className="self-center"
      />
      <span>{agent.name}</span>
    </span>
  );
}
