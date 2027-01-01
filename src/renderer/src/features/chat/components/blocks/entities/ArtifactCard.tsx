import { Button } from '@/design-system/primitives';
import { ArtifactThumbnail, openArtifactById } from '@/features/agents';
import { useHostName } from '@/features/hosts';
import { coreEntityId, isId, useQuery } from '@/services';
import { formatBytes } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { EntitySkeleton, EntityUnavailable } from './EntityState';
import { clockNow } from '@/shared/live';

export interface ArtifactCardProps {
  artifactId: string;
  agentId: string;
}

/** Something the agent made: a miniature of its content, title, summary, Open (shared viewer). */
export function ArtifactCard({ artifactId, agentId }: ArtifactCardProps) {
  const { t } = useBlocksT();
  if (!isId('art', artifactId))
    return <EntityUnavailable text={t('entity.artifactUnavailable', { id: artifactId })} />;
  return <LiveArtifact artifactId={artifactId} agentId={agentId} />;
}

function LiveArtifact({ artifactId, agentId }: { artifactId: `art_${string}`; agentId: string }) {
  const { t } = useBlocksT();
  const dates = useDates();
  const hostName = useHostName();
  const { data: artifact, status } = useQuery('artifacts.get', { id: artifactId });
  if (status === 'loading') return <EntitySkeleton label={t('entity.loading')} />;
  if (
    status !== 'ready' ||
    !artifact ||
    artifact.state !== 'present' ||
    artifact.agentId !== coreEntityId('agt', agentId) ||
    artifact.id !== artifactId
  )
    return <EntityUnavailable text={t('entity.artifactUnavailable', { id: artifactId })} />;
  return (
    <BlockCard narrow className="flex items-center gap-3 p-3 pr-3.5">
      <ArtifactThumbnail artifact={artifact} size="row" className="h-12 w-16 shrink-0 rounded-md" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="truncate text-sm font-medium text-fg">{artifact.title}</p>
        <p className="line-clamp-1 text-xs text-fg-secondary">{artifact.summary}</p>
        <p className="text-xs text-fg-muted tabular">
          {t(`artifact.kind.${artifact.kind}`)} · {dates.relative(artifact.updatedAt, clockNow())}
          {artifact.sizeBytes ? ` · ${formatBytes(artifact.sizeBytes)}` : ''}
          {artifact.onHost ? ` · ${t('artifact.onHost', { host: hostName(artifact.hostId) })}` : ''}
        </p>
      </div>
      <Button size="sm" variant="secondary" onClick={() => openArtifactById(artifact.id)}>
        {t('common:actions.open')}
      </Button>
    </BlockCard>
  );
}
