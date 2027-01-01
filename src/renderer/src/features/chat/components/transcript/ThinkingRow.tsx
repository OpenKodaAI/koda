import { AgentAvatar } from '@/design-system/mascots';
import type { Agent } from '@/domain';
import { roleLabel } from '@/shared/lib/role-label';
import { AgentLink } from './AgentLink';
import { ThinkingLine } from './ThinkingLine';

export interface ThinkingRowProps {
  agent: Agent;
  /** The message above is this agent's too: the face and the name are there already. */
  continued?: boolean;
}

/**
 * Stands for a message that is not there yet. It has the place and the looks of that message, which
 * takes over without a jump: the agent shows in the chat once (see `awaiting` in `ConversationChat`).
 */
export function ThinkingRow({ agent, continued }: ThinkingRowProps) {
  if (continued)
    return (
      <div className="-mt-4 py-1.5 pl-14 max-md:pl-0">
        <ThinkingLine name={agent.name} />
      </div>
    );
  return (
    <div className="relative flex pt-2 pb-1.5 max-md:flex-col">
      <div className="flex w-14 shrink-0 max-md:absolute">
        <AgentLink agentId={agent.id} name={agent.name} variant="avatar" className="-mt-0.5">
          <AgentAvatar agent={agent} mood="thinking" size="lg" label={null} />
        </AgentLink>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-baseline gap-2 max-md:h-11 max-md:items-center max-md:pl-14">
          <AgentLink
            agentId={agent.id}
            name={agent.name}
            className="shrink-0 text-sm font-medium text-fg"
          >
            {agent.name}
          </AgentLink>
          {agent.role ? (
            <span className="min-w-0 truncate text-xs text-fg-muted">{roleLabel(agent.role)}</span>
          ) : null}
        </div>
        <div className="mt-1.5">
          <ThinkingLine name={agent.name} />
        </div>
      </div>
    </div>
  );
}
