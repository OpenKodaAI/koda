import { CirclePlay } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { Mascot } from '@/design-system/mascots';
import { EmptyState, PageBody, PageToolbar } from '@/design-system/primitives';
import { hasRows, usePipelines } from '@/services/code';
import { MoreRows, CodeQueryState } from '../shared/CodeQueryState';
import { DispatchWorkflow } from './DispatchWorkflow';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { useRepo } from '../hooks/use-repo';
import { CodeFrame } from '../shared/CodeFrame';
import { ListSkeleton } from '../shared/ListSkeleton';
import { RepoPanel } from '../shared/RepoPanel';
import { RepositoryOnly } from '../shared/RepositoryOnly';
import { cn } from '@/shared/lib/cn';
import { runHistory } from '../lib/run-history';
import { RunBars } from '../shared/RunBars';
import { PipelineRow } from './PipelineRow';
import { PIPELINE_COLUMNS } from './columns';

/** `/code/:repoId/pipelines` — recent CI runs. */
export function PipelinesPage() {
  const { repoId = '' } = useParams();
  return (
    <RepositoryOnly repoId={repoId} tab="pipelines">
      <Pipelines repoId={repoId} />
    </RepositoryOnly>
  );
}

function Pipelines({ repoId }: { repoId: string }) {
  const { t } = useTranslation('code');
  usePageTab({ title: t('tabs.pipelines'), icon: <CirclePlay strokeWidth={1.75} /> });
  const { repo } = useRepo(repoId);
  const pipelines = usePipelines(repoId);
  const history = runHistory(pipelines.items, 20);
  return (
    <CodeFrame repoId={repoId} tab="pipelines">
      {repo ? (
        <PageToolbar>
          <RunBars history={history} />
          {history.judged > 0 ? (
            <span className="shrink-0 text-xs text-fg-secondary tabular">
              {t('pipelines.passRate', { passed: history.passed, count: history.judged })}
            </span>
          ) : null}
          <span className="flex-1" />
          {repo.host !== 'local' ? <DispatchWorkflow repo={repo} key={repoId} /> : null}
        </PageToolbar>
      ) : null}
      <div
        className={cn(
          PIPELINE_COLUMNS,
          'hidden h-8 shrink-0 px-6 text-2xs font-medium text-fg-muted @3xl/code:grid',
        )}
      >
        <span />
        <span>{t('pipelines.col.run')}</span>
        <span>{t('pipelines.col.branch')}</span>
        <span>{t('pipelines.col.trigger')}</span>
        <span className="text-right">{t('pipelines.col.duration')}</span>
        <span className="text-right">{t('pipelines.col.started')}</span>
      </div>
      <PageBody padded={false}>
        {!hasRows(pipelines) ? (
          pipelines.status === 'loading' ? (
            <ListSkeleton />
          ) : (
            <CodeQueryState query={pipelines} />
          )
        ) : pipelines.items.length === 0 ? (
          <EmptyState
            icon={
              <Mascot
                spec={{ seed: 'no-ci', shape: 'square', hue: 'iris', accessory: 'none' }}
                mood="sleeping"
                size="xl"
              />
            }
            title={t('pipelines.empty')}
            description={t('pipelines.emptyHint')}
          />
        ) : (
          pipelines.items.map((pipeline) => <PipelineRow key={pipeline.id} pipeline={pipeline} />)
        )}
        {hasRows(pipelines) && <MoreRows query={pipelines} />}
      </PageBody>
      {repo ? (
        <RightPanelContent>
          <RepoPanel repo={repo} runs={false} />
        </RightPanelContent>
      ) : null}
    </CodeFrame>
  );
}
