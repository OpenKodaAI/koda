import { Navigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Page, Skeleton, EmptyState } from '@/design-system/primitives';
import { useRepo } from '../hooks/use-repo';
import { CodeFrame } from './CodeFrame';

/** `/code/:repoId` → the primary (or last opened) worktree's changes. */
export function CodeIndexRedirect() {
  const { t } = useTranslation('code');
  const { repoId = '' } = useParams();
  const { status, repo, worktree, unavailable } = useRepo(repoId);
  if (status === 'ready' && repo && worktree) {
    return <Navigate replace to={`/code/${repo.id}/changes/${worktree.id}`} />;
  }
  if (status !== 'loading' || unavailable)
    return (
      <CodeFrame repoId={repoId} tab="changes">
        {repo && (
          <EmptyState
            className="h-full"
            title={t('changes.missing')}
            description={t('changes.missingHint')}
          />
        )}
      </CodeFrame>
    );
  return (
    <Page>
      <Skeleton className="m-6 h-6 w-48" />
    </Page>
  );
}
