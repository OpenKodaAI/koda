import { CirclePlay } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { Mascot } from '@/design-system/mascots';
import { EmptyState } from '@/design-system/primitives';
import { lastValue, usePipeline } from '@/services/code';
import { CodeQueryState } from '../shared/CodeQueryState';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { useRepo } from '../hooks/use-repo';
import { ListSkeleton } from '../shared/ListSkeleton';
import { CodeFrame } from '../shared/CodeFrame';
import { RepoPanel } from '../shared/RepoPanel';
import { PipelineDetail } from './PipelineDetail';

/** `/code/:repoId/pipelines/:pipelineId` */
export function PipelineDetailPage() {
  const { repoId = '', pipelineId = '' } = useParams();
  const { t } = useTranslation('code');
  const { repo } = useRepo(repoId);
  const pipeline = usePipeline(repoId, pipelineId);
  const run = lastValue(pipeline);
  usePageTab({
    title: run ? `${run.name} · ${run.commitSha.slice(0, 7)}` : t('tabs.pipelines'),
    icon: <CirclePlay strokeWidth={1.75} />,
  });

  return (
    <CodeFrame repoId={repoId} tab="pipelines">
      {pipeline.status === 'loading' ? (
        <ListSkeleton />
      ) : run && repo ? (
        <>
          <CodeQueryState query={pipeline} />
          <PipelineDetail key={repo.id + run.id} repo={repo} pipeline={run} />
        </>
      ) : pipeline.status !== 'ready' ? (
        <CodeQueryState query={pipeline} />
      ) : (
        <EmptyState
          className="h-full"
          icon={
            <Mascot
              spec={{ seed: 'no-pipe', shape: 'bean', hue: 'iris', accessory: 'none' }}
              size="xl"
            />
          }
          title={t('pipelines.notFound')}
          description={t('pipelines.notFoundHint')}
        />
      )}
      {repo ? (
        <RightPanelContent>
          <RepoPanel repo={repo} />
        </RightPanelContent>
      ) : null}
    </CodeFrame>
  );
}
