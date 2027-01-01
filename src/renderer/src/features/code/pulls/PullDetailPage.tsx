import { GitPullRequest } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import type { PullRequestView as PullRequest } from '@/services/code';
import { Mascot } from '@/design-system/mascots';
import { EmptyState, Tabs } from '@/design-system/primitives';
import { useProfile, useQuery } from '@/services';
import { lastValue, useProject, pullInput, type Project } from '@/services/code';
import { CodeQueryState } from '../shared/CodeQueryState';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { useEffectivePull } from '../hooks/use-effective-pull';
import { pullWorktree } from '../lib/worktree-pull';
import { CodeFrame } from '../shared/CodeFrame';
import { ListSkeleton } from '../shared/ListSkeleton';

import { PullDetail } from './PullDetail';
import { PullSidebar } from './PullSidebar';

/** `/code/:repoId/pulls/:number` */
export function PullDetailPage() {
  const { repoId = '', number = '' } = useParams();
  const { t } = useTranslation('code');
  const pr = useQuery('code.getPull', pullInput(repoId, Number(number)));
  const pull = lastValue(pr);
  const repo = useProject(repoId);
  // Show the PR's own worktree in the switcher when one is checked out locally.
  const prWorktree = pullWorktree(repo.data?.worktrees, pull);
  usePageTab({
    title: pull ? `#${pull.number} ${pull.title}` : t('tabs.pulls'),
    icon: <GitPullRequest strokeWidth={1.75} />,
  });

  return (
    <CodeFrame repoId={repoId} tab="pulls" worktreeId={prWorktree?.id}>
      {pr.status === 'loading' || repo.status === 'loading' ? (
        <ListSkeleton />
      ) : pull && repo.data ? (
        <>
          <CodeQueryState query={pr} />
          <Loaded key={pull.repoId + '#' + pull.number} pr={pull} repo={repo.data} />
        </>
      ) : pr.status !== 'ready' ? (
        <CodeQueryState query={pr} />
      ) : (
        <EmptyState
          className="h-full"
          icon={
            <Mascot
              spec={{ seed: 'no-pr', shape: 'bean', hue: 'orchid', accessory: 'none' }}
              size="xl"
            />
          }
          title={t('pulls.notFound', { number })}
          description={t('pulls.notFoundHint')}
        />
      )}
    </CodeFrame>
  );
}

function Loaded({ pr: detail, repo }: { pr: PullRequest; repo: Project }) {
  const { pr, timeline } = useEffectivePull(detail);
  const user = useProfile();
  const [params, setParams] = useSearchParams();
  const { t } = useTranslation('code');
  const tab = params.get('tab') ?? 'conversation';
  const threads = pr.commentCount ?? undefined;
  return (
    <>
      <PullDetail
        pr={pr}
        repo={repo}
        timeline={timeline}
        tab={tab}
        userName={user.data?.name ?? ''}
        tabs={
          <Tabs
            label={t('pulls.sections')}
            value={tab}
            onValueChange={(value) =>
              setParams(value === 'conversation' ? {} : { tab: value }, { replace: true })
            }
            items={[
              {
                value: 'conversation',
                label: t('pulls.tab.conversation') + (threads === undefined ? ' —' : ''),
                count: threads,
              },
              {
                value: 'files',
                label: t('pulls.tab.files') + (pr.filesChanged === null ? ' —' : ''),
                count: pr.filesChanged ?? undefined,
              },
              { value: 'checks', label: t('pulls.tab.checks'), count: pr.checks.length },
            ]}
          />
        }
      />
      <RightPanelContent>
        <PullSidebar pr={pr} repo={repo} />
      </RightPanelContent>
    </>
  );
}
