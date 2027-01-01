import { GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AgentAvatar } from '@/design-system/mascots';
import { Tooltip } from '@/design-system/primitives';
import { usePageBar } from '@/shared/layout';
import { useChat } from '../chat-context';
import { StatusLine } from './StatusLine';
import { useLiveStatus } from './use-live-status';

/** Session title and one chip with the branch and its diff stat, which opens the changes. */
export function SessionTitle() {
  const { t } = useTranslation('chat');
  const { conversation, lead, worktree } = useChat();
  const status = useLiveStatus();
  const bar = usePageBar() !== null;
  if (bar)
    return (
      <>
        {lead ? <AgentAvatar agent={lead} mood={status.mood} size="md" label={lead.name} /> : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <h1 className="truncate text-base leading-tight font-medium text-fg">
            {conversation.title}
          </h1>
          {worktree ? (
            <Link
              to={`/code/${worktree.repoId}/changes/${worktree.id}`}
              className="touch-target relative flex min-w-0 items-center gap-1.5 font-mono text-2xs text-fg-muted tabular"
            >
              <span className="sr-only">{t('header.openChanges')}</span>
              <span className="truncate">{worktree.branch}</span>
              <span className="shrink-0 text-success">+{worktree.added}</span>
              <span className="shrink-0 text-danger">−{worktree.removed}</span>
            </Link>
          ) : null}
        </div>
      </>
    );
  return (
    <>
      {lead ? <AgentAvatar agent={lead} mood={status.mood} size="sm" label={lead.name} /> : null}
      <h1 className="min-w-24 truncate text-base font-medium text-fg">{conversation.title}</h1>
      {worktree ? (
        <Tooltip content={`${t('header.openChanges')} · ${worktree.branch}`}>
          <Link
            to={`/code/${worktree.repoId}/changes/${worktree.id}`}
            className="relative flex h-control-sm max-w-72 min-w-0 shrink-0 items-center gap-1.5 rounded-md bg-hover px-2 font-mono text-xs text-fg-secondary tabular transition-colors duration-(--duration-fast) hover:bg-active hover:text-fg @lg:shrink"
          >
            {/* Words before the branch and its numbers, so that a screen reader hears them all. */}
            <span className="sr-only">{t('header.openChanges')}</span>
            <GitBranch aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
            <span className="hidden truncate @lg:inline">{worktree.branch}</span>
            <span className="shrink-0 text-success">+{worktree.added}</span>
            <span className="shrink-0 text-danger">−{worktree.removed}</span>
          </Link>
        </Tooltip>
      ) : null}
      {status.live ? <StatusLine line={status.line} live className="lg:hidden 2xl:flex" /> : null}
    </>
  );
}
