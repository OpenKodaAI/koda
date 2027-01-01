import { motion } from 'motion/react';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { legacyEntityId, useAgentViews } from '@/services';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { EntitySkeleton, EntityUnavailable } from './EntityState';

/** Agents that an agent made for the person: each one is the way to its own page. */
export function AgentsCard({ agentIds }: { agentIds: readonly string[] }) {
  const { t } = useBlocksT();
  const agents = useAgentViews();
  const rows = useVariants(stagger());
  const row = useVariants(listItem);
  if (agents.status === 'loading') return <EntitySkeleton label={t('entity.loading')} />;
  const ids = new Set(agentIds.map(legacyEntityId));
  const made = (agents.data ?? []).filter(({ id }) => ids.has(id));
  if (made.length === 0) return <EntityUnavailable text={t('entity.agentsUnavailable')} />;
  return (
    <BlockCard narrow className="flex flex-col gap-1 p-2">
      <p className="px-2 pt-1 text-xs text-fg-muted">{t('team.agents', { count: made.length })}</p>
      <motion.div variants={rows} initial="hidden" animate="visible" className="flex flex-col">
        {made.map((agent) => (
          <motion.div key={agent.id} variants={row}>
            <Link
              to={`/agents/${agent.id}`}
              className="flex min-h-12 items-center gap-3 rounded-xl px-2 py-1.5 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
            >
              <AgentAvatar agent={agent} size="md" label={null} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium text-fg">{agent.name}</span>
                <span className="truncate text-xs text-fg-muted">{agent.role}</span>
              </span>
            </Link>
          </motion.div>
        ))}
      </motion.div>
    </BlockCard>
  );
}
