import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentAvatar } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { Button, SectionHeader } from '@/design-system/primitives';
import { coreEntityId, useAgentViews, useQuery, type InputOf } from '@/services';
import { useSetRightPanelBadge } from '@/shared/layout';
import { ArtifactThumbnail } from './ArtifactThumbnail';
import { useArtifactMeta } from './use-artifact-meta';
import { useArtifactActions } from './use-artifact-actions';
import { openArtifact } from './viewer/viewer-store';

/** Two rows of miniatures. The rest is one press away. */
const SHOWN = 4;

/**
 * What the agents made in the open conversation, as miniatures, newest first (L14 §5.7). Nothing is
 * there until something was made: a panel does not explain a list that is empty.
 */
export function ConversationFiles({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation('agents');
  const meta = useArtifactMeta();
  const actions = useArtifactActions();
  const agents = useAgentViews();
  const rows = useVariants(stagger());
  const row = useVariants(listItem);
  const [all, setAll] = useState(false);
  const { data } = useQuery('artifacts.ofConversation', {
    conversationId: coreEntityId(
      'cnv',
      conversationId,
    ) as InputOf<'artifacts.ofConversation'>['conversationId'],
    limit: 100,
  });
  const items = data?.items ?? [];
  useSetRightPanelBadge(data?.total ?? 0);
  if (!data || items.length === 0) return null;
  const makers = new Set(items.map(({ agentId }) => agentId));
  const shown = all ? items : items.slice(0, SHOWN);

  return (
    <section className="flex flex-col gap-2">
      <SectionHeader title={t('artifacts.madeHere')} count={data.total} />
      <motion.ul
        variants={rows}
        initial="hidden"
        animate="visible"
        className="grid grid-cols-2 gap-x-2 gap-y-3 px-2"
      >
        {shown.map((artifact) => {
          const maker = agents.data?.find(({ coreId }) => coreId === artifact.agentId);
          return (
            <motion.li key={artifact.id} variants={row} className="relative min-w-0">
              <button
                type="button"
                onClick={() =>
                  openArtifact(artifact, items, {
                    ...actions,
                    ...(maker ? { mascot: maker.mascot, agentName: maker.name } : {}),
                  })
                }
                className="flex w-full flex-col gap-1.5 rounded-xl text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <ArtifactThumbnail artifact={artifact} className="aspect-4/3 w-full rounded-xl" />
                <span className="flex min-w-0 flex-col px-0.5">
                  <span className="truncate text-sm text-fg">{artifact.title}</span>
                  <span className="truncate text-xs text-fg-muted tabular">{meta(artifact)}</span>
                </span>
              </button>
              {makers.size > 1 && maker ? (
                <span className="pointer-events-none absolute top-1.5 right-1.5">
                  <AgentAvatar
                    agent={maker}
                    size="xs"
                    label={maker.name}
                    showStatus={false}
                    animated={false}
                  />
                </span>
              ) : null}
            </motion.li>
          );
        })}
      </motion.ul>
      {items.length > SHOWN && !all ? (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setAll(true)}>
          {t('common:actions.viewAll')}
        </Button>
      ) : null}
    </section>
  );
}
