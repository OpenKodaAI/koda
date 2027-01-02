import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Mascot } from '@/design-system/mascots';
import {
  Button,
  ComingSoon,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
} from '@/design-system/primitives';
import { hasGit } from '@/services/code';
import { FolderPage } from '../projects/FolderPage';
import { ProjectControls, ForgeNotice } from '../projects/ProjectControls';
import { CodeQueryState } from './CodeQueryState';
import { useRepo } from '../hooks/use-repo';
import { CodeTabs, type CodeTab } from './CodeTabs';
import { FolderTabs } from './FolderTabs';
import { GitProfileButton } from './GitProfileButton';
import { HostMark } from './HostMark';
import { WorktreeSwitcher } from './WorktreeSwitcher';

export interface CodeFrameProps {
  repoId: string;
  tab: CodeTab;
  worktreeId?: string;
  children: ReactNode;
}

/** The project header every Code route shares: host mark, name, Git profile, worktree and one menu. */
export function CodeFrame({ repoId, tab, worktreeId, children }: CodeFrameProps) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const query = useRepo(repoId, worktreeId);
  const { status, repo, worktree, unavailable } = query;

  if (unavailable) {
    return (
      <Page>
        <PageHeader title={t('title')} />
        <ComingSoon fill />
      </Page>
    );
  }

  const missing =
    query.error?.code === 'code.repo_not_found' || query.error?.code === 'rpc.invalid_input';
  if (status === 'error' && !missing && !repo)
    return (
      <Page>
        <CodeQueryState query={query} />
      </Page>
    );
  if (status !== 'loading' && (!repo || missing)) {
    return (
      <Page>
        <EmptyState
          className="h-full"
          icon={
            <Mascot
              spec={{ seed: 'lost', shape: 'bean', hue: 'sky', accessory: 'none' }}
              mood="idle"
              size="xl"
            />
          }
          title={t('notFound.title')}
          description={t('notFound.description')}
          action={<Button onClick={() => navigate('/code')}>{t('notFound.action')}</Button>}
        />
      </Page>
    );
  }

  const git = !repo || hasGit(repo);
  return (
    <Page className="@container/code">
      <PageHeader
        mark={repo ? <HostMark repo={repo} /> : undefined}
        title={
          repo ? (
            <span>
              {git && <span className="text-fg-muted">{repo.owner}/</span>}
              {repo.name}
            </span>
          ) : (
            <Skeleton className="h-4 w-28" />
          )
        }
        actions={
          repo ? (
            <>
              {git && (
                <span className="flex min-w-0 max-md:hidden">
                  <GitProfileButton repo={repo} />
                </span>
              )}
              {git && worktree && <WorktreeSwitcher repo={repo} current={worktree} />}
              <ProjectControls key={repo.id} repo={repo} />
            </>
          ) : null
        }
        tabs={
          !repo ? undefined : git ? (
            <CodeTabs repoId={repoId} worktreeId={worktree?.id} value={tab} />
          ) : (
            <FolderTabs repoId={repoId} terminal={tab === 'terminal'} />
          )
        }
      />
      {repo && <ForgeNotice repo={repo} />}
      {status === 'error' && <CodeQueryState query={query} />}
      <div className="flex min-h-0 flex-1 flex-col">
        {repo && !git && tab !== 'terminal' ? <FolderPage key={repo.id} repo={repo} /> : children}
      </div>
    </Page>
  );
}
