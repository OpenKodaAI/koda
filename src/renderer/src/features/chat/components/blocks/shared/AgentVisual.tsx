import { AgentAvatar } from '@/design-system/mascots';
import { useAgentView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { visualTile } from './visual-tile';

const mascotSize = { 32: 'md', 40: 'md', 48: 'lg' } as const;

/**
 * An agent's mascot as a card or row visual; a quiet placeholder while it loads. Both take the
 * same box, so the row does not move when the mascot arrives.
 */
export function AgentVisual({ agentId, size }: { agentId: string; size: 32 | 40 | 48 }) {
  const agent = useAgentView(agentId);
  const data = agent.status === 'ready' ? agent.data : undefined;
  return (
    <span
      aria-hidden={data ? undefined : true}
      className={cn(
        'flex shrink-0 items-center justify-center',
        visualTile[size],
        !data && 'rounded-full bg-inset',
      )}
    >
      {data ? (
        <AgentAvatar
          agent={data}
          size={mascotSize[size]}
          showStatus={false}
          animated={false}
          label={null}
        />
      ) : null}
    </span>
  );
}
