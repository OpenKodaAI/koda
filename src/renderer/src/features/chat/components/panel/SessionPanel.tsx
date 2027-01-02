import { Folder, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ComingSoon, SectionHeader } from '@/design-system/primitives';
import { ConversationFiles } from '@/features/agents';
import type { FileChange } from '@/domain';
import { hasGit } from '@/services/code';
import { cn } from '@/shared/lib/cn';
import { useChat } from '../chat-context';
import { ConversationContextPanel } from '../context/ConversationContextPanel';
import { SharedFiles } from './SharedFiles';

const statusLetter: Record<FileChange['status'], string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: '!',
};
const statusTone: Record<FileChange['status'], string> = {
  modified: 'text-warning',
  added: 'text-success',
  deleted: 'text-danger',
  renamed: 'text-info',
  untracked: 'text-success',
  conflicted: 'text-danger',
};

function ChangesStatus() {
  const { t } = useTranslation('chat');
  const { sourceQuery, repo } = useChat();
  if (repo && !hasGit(repo))
    return <p className="px-2 py-3 text-xs text-fg-muted">{t('panel.noGit')}</p>;
  if (sourceQuery?.status === 'unavailable') return <ComingSoon />;
  if (sourceQuery?.error)
    return (
      <div role="alert">
        <ComingSoon
          errorKey={sourceQuery.error.messageRef.key}
          onRetry={() => void sourceQuery.refetch()}
        />
      </div>
    );
  if (sourceQuery?.status === 'loading')
    return (
      <p role="status" className="px-2 py-3 text-xs text-fg-muted">
        {t('common:state.loading')}
      </p>
    );
  return <p className="px-2 py-3 text-xs text-fg-muted">{t('panel.changesUnavailable')}</p>;
}

/** Session side panel: the worktree, its changed files (each opens the changes page) and the context. */
export function SessionPanel() {
  const { t } = useTranslation('chat');
  const { conversation, worktree, sourceControl, repo } = useChat();
  const changes = sourceControl?.changes;
  // A folder without Git is on no branch.
  const folder = repo && !hasGit(repo) ? repo.name : undefined;
  const Mark = folder ? Folder : GitBranch;
  const truncated = sourceControl?.truncated;
  const changesUrl = worktree ? `/code/${worktree.repoId}/changes/${worktree.id}` : undefined;

  return (
    <div className="flex flex-col gap-7 p-4 pt-5">
      {worktree ? (
        <div className="flex flex-col gap-0.5 px-2">
          <span className="flex items-start gap-2 font-mono text-sm text-fg">
            <Mark
              aria-hidden
              strokeWidth={1.75}
              className="mt-0.5 size-3.5 shrink-0 text-fg-muted"
            />
            <span className="min-w-0 wrap-anywhere">{folder ?? worktree.branch}</span>
          </span>
          {folder ? null : (
            <span className="pl-5.5 text-xs text-fg-muted">
              {[
                repo ? `${repo.owner}/${repo.name}` : null,
                t('panel.vsBase', { base: worktree.baseBranch }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
        </div>
      ) : null}
      <section className="flex flex-col gap-0.5">
        <SectionHeader
          title={t('panel.changedFiles')}
          count={truncated ? `${changes?.length}+` : changes?.length}
        />
        {truncated && <p className="px-2 text-xs text-warning">{t('panel.truncated')}</p>}
        {!changes ? (
          <ChangesStatus />
        ) : changes.length === 0 ? (
          truncated ? null : (
            <p className="px-2 py-3 text-xs text-fg-muted">{t('panel.noChanges')}</p>
          )
        ) : (
          changes.map((change) => {
            const name = change.path.split('/').at(-1) ?? change.path;
            const dir = change.path.slice(0, change.path.length - name.length);
            return (
              <Link
                key={change.path}
                to={changesUrl ?? '#'}
                className="flex h-row items-center gap-2 rounded-md px-2 text-sm hover:bg-hover"
                title={change.path}
              >
                <span
                  className={cn(
                    'w-3 shrink-0 font-mono text-xs font-medium',
                    statusTone[change.status],
                  )}
                >
                  {statusLetter[change.status]}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="text-fg">{name}</span>
                  <span className="ml-1.5 text-xs text-fg-muted">{dir}</span>
                </span>
                <span className="shrink-0 font-mono text-2xs tabular">
                  {change.added ? <span className="text-success">+{change.added}</span> : null}{' '}
                  {change.removed ? <span className="text-danger">−{change.removed}</span> : null}
                </span>
              </Link>
            );
          })
        )}
      </section>
      <ConversationFiles conversationId={conversation.id} />
      <SharedFiles hideWhenEmpty />
      <section className="flex flex-col gap-1">
        <SectionHeader title={t('context.title')} />
        <ConversationContextPanel heading={false} variant="summary" className="px-2" />
      </section>
    </div>
  );
}
