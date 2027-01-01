import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { motion } from 'motion/react';
import { Button, EmptyState } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { useFirstRows } from '@/shared/hooks/use-first-rows';
import { useModelViews } from '@/services';
import { useAgentList } from '../store/use-agents';
import { AgentCard } from './AgentCard';
import { AgentCardSkeleton } from './AgentCardSkeleton';

/** What a window of usual size shows. A larger one has the others a few frames later. */
const FIRST_CARDS = 12;
const gridStagger = stagger();
const grid = 'grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-4';

export function AgentGrid() {
  const { t } = useTranslation('agents');
  const agents = useAgentList();
  const models = useModelViews();
  const container = useVariants(gridStagger);
  const item = useVariants(listItem);
  const total = agents.status === 'ready' ? agents.data.length : 0;
  const drawn = useFirstRows(total, FIRST_CARDS);

  if (agents.status !== 'ready') {
    return (
      <div className={grid}>
        {Array.from({ length: 6 }, (_, i) => (
          <AgentCardSkeleton key={i} />
        ))}
      </div>
    );
  }

  if (agents.data.length === 0) {
    return (
      <EmptyState
        icon={
          <Mascot
            spec={{ seed: 'empty-agents', shape: 'circle', hue: 'sky', accessory: 'none' }}
            mood="sleeping"
            size="2xl"
          />
        }
        title={t('list.emptyTitle')}
        description={t('list.emptyHint')}
        action={
          <Button asChild variant="primary" icon={<Plus strokeWidth={1.75} />}>
            <Link to="/agents/new">{t('list.emptyAction')}</Link>
          </Button>
        }
      />
    );
  }

  const modelName = (id: string) => models.data?.find((model) => model.id === id)?.name;

  return (
    <motion.div className={grid} variants={container} initial="hidden" animate="visible">
      {agents.data.slice(0, drawn).map((agent) => (
        <motion.div
          key={agent.id}
          variants={item}
          // A character out of view is not painted and stands still.
          className="[contain-intrinsic-size:auto_130px] [content-visibility:auto] [overflow-clip-margin:4px]"
        >
          <AgentCard
            agent={agent}
            modelName={modelName(agent.modelId)}
            paused={agent.state === 'paused'}
          />
        </motion.div>
      ))}
    </motion.div>
  );
}
