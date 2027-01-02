import { useTranslation } from 'react-i18next';
import type { Worktree } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { Collapse } from '@/design-system/motion';
import { StatusGlyph, Tag } from '@/design-system/primitives';
import { useSidebarContext } from '../hooks/sidebar-context';
import { useSidebarNav } from '../hooks/use-sidebar-nav';
import { useSidebarStore } from '../lib/sidebar-store';
import { SessionRow } from './SessionRow';
import { SidebarRow } from './SidebarRow';

export interface WorktreeRowProps {
  worktree: Worktree;
  /** The name of the folder, when the project has no Git: no branch and no lines to count. */
  folder?: string | undefined;
}

/** A worktree under a project: status, name, branch in mono, diff stat; expands to sessions. */
export function WorktreeRow({ worktree, folder }: WorktreeRowProps) {
  const { t } = useTranslation('sidebar');
  const { conversations } = useSidebarContext();
  const { go, pathname } = useSidebarNav();
  const key = `worktree:${worktree.id}`;
  const expanded = useSidebarStore((state) => Boolean(state.expanded[key]));
  const toggleExpanded = useSidebarStore((state) => state.toggleExpanded);
  const href = `/code/${worktree.repoId}/changes/${worktree.id}`;
  const active = pathname === href;
  const sessions = [...conversations.values()].filter(
    (row) => row.worktreeId === worktree.id && row.kind === 'session',
  );

  return (
    <SidebarRow
      active={active}
      aria-expanded={sessions.length ? expanded : undefined}
      className="h-11 gap-2 pl-6"
      onActivate={(event) => {
        if (sessions.length && (active || !expanded)) toggleExpanded(key);
        if (!active) go(href, event);
      }}
      trailingAlign="top"
      trailing={
        folder ? null : (
          <span className="flex items-center gap-1.5 text-2xs tabular">
            <span className="text-success">+{worktree.added}</span>
            <span className="text-danger">−{worktree.removed}</span>
            {worktree.checks === 'failing' ? (
              <span
                role="img"
                aria-label={t('row.checksFailing')}
                className="size-1.5 rounded-full bg-danger-mark"
              />
            ) : null}
          </span>
        )
      }
      below={
        sessions.length ? (
          <Collapse open={expanded} className="flex flex-col gap-px pt-px">
            {sessions.map((session) => (
              <SessionRow key={session.id} session={session} />
            ))}
          </Collapse>
        ) : null
      }
    >
      <StatusGlyph
        status={worktree.status}
        size={14}
        label={t(`status.${worktree.status}`)}
        className="mt-1 self-start"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{folder ?? worktree.name}</span>
          {worktree.primary && !folder ? <Tag size="sm">{t('row.primary')}</Tag> : null}
        </span>
        <span className={cn('truncate text-2xs text-fg-muted', !folder && 'font-mono')}>
          {folder ? t(`status.${worktree.status}`) : worktree.branch}
        </span>
      </span>
    </SidebarRow>
  );
}
