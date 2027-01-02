import { GitPullRequest } from 'lucide-react';
import { useState } from 'react';
import { pageCount } from '../lib/page-count';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { hasRows, type PullRequestView as PullRequest } from '@/services/code';
import { Mascot } from '@/design-system/mascots';
import { EmptyState, PageBody, PageToolbar, SearchInput, Tabs } from '@/design-system/primitives';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { usePullRequests } from '../hooks/use-pull-requests';
import { useRepo } from '../hooks/use-repo';
import { CodeQueryState, MoreRows } from '../shared/CodeQueryState';
import { CodeFrame } from '../shared/CodeFrame';
import { ListSkeleton } from '../shared/ListSkeleton';
import { RepoPanel } from '../shared/RepoPanel';
import { RepositoryOnly } from '../shared/RepositoryOnly';
import { PullRow } from './PullRow';

type Filter = PullRequest['state'];
const FILTERS: Filter[] = ['open', 'draft', 'merged', 'closed'];

/** `/code/:repoId/pulls` — filterable list of pull requests. */
export function PullsPage() {
  const { repoId = '' } = useParams();
  return (
    <RepositoryOnly repoId={repoId} tab="pulls">
      <Pulls repoId={repoId} />
    </RepositoryOnly>
  );
}

function Pulls({ repoId }: { repoId: string }) {
  const { t } = useTranslation('code');
  usePageTab({ title: t('tabs.pulls'), icon: <GitPullRequest strokeWidth={1.75} /> });
  const { repo } = useRepo(repoId);
  const pulls = usePullRequests(repoId);

  const [filter, setFilter] = useState<Filter>('open');
  const [query, setQuery] = useState('');

  const page = pulls[filter];
  const all = page.items;
  const needle = query.trim().toLowerCase();
  const shown = all
    .filter((pr) => pr.state === filter)
    .filter(
      (pr) =>
        !needle || `${pr.title} #${pr.number} ${pr.sourceBranch}`.toLowerCase().includes(needle),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return (
    <CodeFrame repoId={repoId} tab="pulls">
      <PageToolbar>
        <div className="shrink-0">
          <Tabs
            size="sm"
            label={t('pulls.filter')}
            value={filter}
            onValueChange={(value) => setFilter(value as Filter)}
            items={FILTERS.map((value) => ({
              value,
              ...pageCount(t(`pullState.${value}`), pulls[value].items.length, pulls[value]),
            }))}
          />
        </div>
        <span className="flex-1" />
        <SearchInput
          size="sm"
          value={query}
          onValueChange={setQuery}
          placeholder={t('pulls.search')}
          aria-label={t('pulls.search')}
          containerClassName="w-60 shrink-0 max-md:w-40"
        />
      </PageToolbar>
      <PageBody padded={false}>
        {!hasRows(page) ? (
          page.status === 'loading' ? (
            <ListSkeleton />
          ) : (
            <CodeQueryState query={page} />
          )
        ) : shown.length === 0 ? (
          <EmptyState
            icon={
              <Mascot
                spec={{ seed: 'no-prs', shape: 'capsule', hue: 'moss', accessory: 'none' }}
                mood="sleeping"
                size="xl"
              />
            }
            title={t('pulls.empty', { state: t(`pullState.${filter}`).toLowerCase() })}
            description={t('pulls.emptyHint')}
          />
        ) : (
          <div className="flex flex-col">
            {shown.map((pr) => (
              <PullRow key={pr.number} pr={pr} />
            ))}
          </div>
        )}
        {hasRows(page) && <MoreRows query={page} />}
      </PageBody>
      {repo ? (
        <RightPanelContent>
          <RepoPanel repo={repo} />
        </RightPanelContent>
      ) : null}
    </CodeFrame>
  );
}
