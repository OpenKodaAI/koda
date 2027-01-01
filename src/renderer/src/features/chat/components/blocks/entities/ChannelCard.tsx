import { Hash } from 'lucide-react';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { legacyEntityId, useAgentViews, useConversationViews } from '@/services';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { EntitySkeleton, EntityUnavailable } from './EntityState';

/** A channel that an agent made or invited others to: who is in it, and the way in. */
export function ChannelCard({ conversationId }: { conversationId: string }) {
  const { t } = useBlocksT();
  const conversations = useConversationViews();
  const agents = useAgentViews();
  if (conversations.status === 'loading') return <EntitySkeleton label={t('entity.loading')} />;
  const channel = conversations.data?.find(({ id }) => id === legacyEntityId(conversationId));
  if (!channel) return <EntityUnavailable text={t('entity.channelUnavailable')} />;
  const members = (agents.data ?? []).filter(({ id }) => channel.agentIds.includes(id));
  return (
    <BlockCard
      narrow
      className="flex min-h-14 items-center gap-3 p-3 transition-colors duration-(--duration-fast) hover:bg-raised"
    >
      <Hash strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
      <Link
        to={`/chat/${channel.id}`}
        className="flex min-w-0 flex-1 flex-col outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
      >
        <span className="truncate text-sm font-medium text-fg">{channel.title}</span>
        <span className="text-xs text-fg-muted">
          {t('team.members', { count: channel.agentIds.length })}
        </span>
      </Link>
      <span className="flex shrink-0 -space-x-1.5" aria-hidden>
        {members.slice(0, 4).map((agent) => (
          <AgentAvatar
            key={agent.id}
            agent={agent}
            size="sm"
            label={null}
            showStatus={false}
            animated={false}
          />
        ))}
      </span>
    </BlockCard>
  );
}
