import { GitPullRequest, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { hasGit, type Checkout, type Project } from '@/services/code';
import { AgentAvatar } from '@/design-system/mascots';
import { StatusGlyph } from '@/design-system/primitives';
import { useConversationViews } from '@/services';
import { useAgents } from '../hooks/use-agents';
import { overallChecks } from '../lib/merge-state';
import { useWorktreePull } from '../hooks/use-worktree-pull';
import { CodeQueryState } from '../shared/CodeQueryState';
import { CheckGlyph } from '../shared/CheckGlyph';
import { PanelSection } from '../shared/PanelSection';
import { PullStateIcon } from '../pulls/PullStateIcon';

export interface WorktreePanelProps {
  repo: Project;
  worktree: Checkout;
}

/** Right panel of the Changes view: who is working here, the branch's PR and its checks. */
export function WorktreePanel({ repo, worktree }: WorktreePanelProps) {
  const { t } = useTranslation('code');
  const git = hasGit(repo);
  const { byId } = useAgents();
  const conversations = useConversationViews();
  const sessions = (conversations.data ?? []).filter((c) => c.worktreeId === worktree.id);

  return (
    <div className="flex flex-col gap-5 p-3">
      <PanelSection title={t(git ? 'panel.worktree' : 'folder.label')}>
        <div className="flex flex-col gap-1 px-1">
          <span className="flex items-center gap-2 text-sm text-fg">
            <StatusGlyph status={worktree.status} size={14} />
            <span className="min-w-0 truncate">{git ? worktree.name : repo.name}</span>
            <span className="ml-auto shrink-0 text-xs text-fg-muted">
              {t(`worktreeStatus.${worktree.status}`)}
            </span>
          </span>
          {worktree.displayPath ? (
            <span className="pl-5.5 font-mono text-xs break-all text-fg-muted">
              {worktree.displayPath}
            </span>
          ) : null}
        </div>
      </PanelSection>
      <PanelSection title={t('panel.sessions', { count: sessions.length })}>
        <div className="flex flex-col">
          {sessions.map((session) => {
            const agent = byId.get(session.agentIds[0] ?? '');
            return (
              <Link
                key={session.id}
                to={`/chat/${session.id}`}
                className="flex items-center gap-2.5 rounded-md px-1.5 py-1.5 hover:bg-hover"
              >
                {agent ? (
                  <AgentAvatar agent={agent} size="sm" />
                ) : (
                  <MessageSquare strokeWidth={1.75} className="size-4" />
                )}
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm text-fg">{session.title}</span>
                  <span className="truncate text-xs text-fg-muted">{session.preview}</span>
                </span>
              </Link>
            );
          })}
          {sessions.length === 0 ? (
            <p className="px-1 text-xs text-fg-muted">{t('panel.noSessions')}</p>
          ) : null}
        </div>
      </PanelSection>
      {git ? <WorktreePull repo={repo} worktree={worktree} /> : null}
    </div>
  );
}

function WorktreePull({ repo, worktree }: WorktreePanelProps) {
  const { t } = useTranslation('code');
  const { pull: pullRequest, unresolved } = useWorktreePull(worktree);
  const checks = pullRequest ? overallChecks(pullRequest.checks) : 'none';
  return (
    <PanelSection title={t('panel.pullRequest')}>
      {pullRequest ? (
        <Link
          to={`/code/${repo.id}/pulls/${pullRequest.number}`}
          className="flex items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-hover"
        >
          <PullStateIcon state={pullRequest.state} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm text-fg">{pullRequest.title}</span>
            <span className="flex items-center gap-1.5 text-xs text-fg-muted">
              #{pullRequest.number}
              {checks !== 'none' ? <CheckGlyph status={checks} size={12} /> : null}
              {checks !== 'none' ? t(`checksSummary.${checks}`) : null}
            </span>
          </span>
        </Link>
      ) : unresolved ? (
        <CodeQueryState query={unresolved} />
      ) : (
        <p className="flex items-center gap-1.5 px-1 text-xs text-fg-muted">
          <GitPullRequest strokeWidth={1.75} className="size-3.5" />
          {t('panel.noPullRequest')}
        </p>
      )}
    </PanelSection>
  );
}
