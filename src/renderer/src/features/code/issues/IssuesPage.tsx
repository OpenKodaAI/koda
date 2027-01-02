import { CircleDot } from 'lucide-react';
import { useState } from 'react';
import { pageCount } from '../lib/page-count';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router';
import type { Issue } from '@/domain';
import { Mascot } from '@/design-system/mascots';
import { EmptyState, PageBody, PageToolbar, SearchInput, Tabs } from '@/design-system/primitives';
import { usePagedQuery } from '@/services';
import { hasRows, projectInput } from '@/services/code';
import { RightPanelContent, usePageTab } from '@/shared/layout';
import { useRepo } from '../hooks/use-repo';
import { MoreRows, CodeQueryState } from '../shared/CodeQueryState';
import { CodeFrame } from '../shared/CodeFrame';
import { ListSkeleton } from '../shared/ListSkeleton';
import { RepoPanel } from '../shared/RepoPanel';
import { RepositoryOnly } from '../shared/RepositoryOnly';
import { IssueDrawer } from './IssueDrawer';
import { IssueRow } from './IssueRow';

type Filter = Issue['state'];

/** `/code/:repoId/issues` — issues from GitHub, GitLab, Linear and Jira; `?issue=n` opens one. */
export function IssuesPage() {
  const { repoId = '' } = useParams();
  return (
    <RepositoryOnly repoId={repoId} tab="issues">
      <Issues repoId={repoId} />
    </RepositoryOnly>
  );
}

function Issues({ repoId }: { repoId: string }) {
  const { t } = useTranslation('code');
  usePageTab({ title: t('tabs.issues'), icon: <CircleDot strokeWidth={1.75} /> });
  const { repo } = useRepo(repoId);
  const input = projectInput(repoId);
  const openIssues = usePagedQuery('code.listIssues', { ...input, state: 'open' });
  const closedIssues = usePagedQuery('code.listIssues', { ...input, state: 'closed' });
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>('open');
  const [query, setQuery] = useState('');
  const openNumber = params.get('issue') ? Number(params.get('issue')) : undefined;
  const issues = filter === 'open' ? openIssues : closedIssues;
  const all = issues.items;
  const needle = query.trim().toLowerCase();
  const shown = all
    .filter((issue) => issue.state === filter)
    .filter(
      (issue) =>
        !needle ||
        `${issue.title} #${issue.number} ${issue.labels.map((l) => l.name).join(' ')}`
          .toLowerCase()
          .includes(needle),
    );

  const open = (number: number) => {
    setParams({ issue: String(number) }, { replace: true });
  };

  return (
    <CodeFrame repoId={repoId} tab="issues">
      <PageToolbar>
        <div className="shrink-0">
          <Tabs
            size="sm"
            label={t('issues.filter')}
            value={filter}
            onValueChange={(value) => setFilter(value as Filter)}
            items={(['open', 'closed'] as const).map((value) => {
              const page = value === 'open' ? openIssues : closedIssues;
              return {
                value,
                ...pageCount(t(`issues.stateValue.${value}`), page.items.length, page),
              };
            })}
          />
        </div>
        <span className="flex-1" />
        <SearchInput
          size="sm"
          value={query}
          onValueChange={setQuery}
          placeholder={t('issues.search')}
          aria-label={t('issues.search')}
          containerClassName="w-60 shrink-0 max-md:w-40"
        />
      </PageToolbar>
      <PageBody padded={false}>
        {!hasRows(issues) ? (
          issues.status === 'loading' ? (
            <ListSkeleton />
          ) : (
            <CodeQueryState query={issues} />
          )
        ) : shown.length === 0 ? (
          <EmptyState
            icon={
              <Mascot
                spec={{ seed: 'no-issues', shape: 'star', hue: 'honey', accessory: 'none' }}
                mood="sleeping"
                size="xl"
              />
            }
            title={t('issues.empty')}
            description={t('issues.emptyHint')}
          />
        ) : (
          <div className="flex flex-col">
            {shown.map((issue) => (
              <IssueRow
                key={issue.number}
                issue={issue}
                assigneeId={issue.assigneeAgentId}
                selected={issue.number === openNumber}
                onOpen={() => open(issue.number)}
              />
            ))}
          </div>
        )}
        {hasRows(issues) && <MoreRows query={issues} />}
      </PageBody>
      {repo && openNumber !== undefined && (
        <IssueDrawer
          key={repo.id + '#' + openNumber}
          repo={repo}
          number={openNumber}
          onClose={() => setParams({}, { replace: true })}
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
