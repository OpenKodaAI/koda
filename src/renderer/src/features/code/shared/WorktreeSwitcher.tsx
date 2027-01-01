import { Check, ChevronDown, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { Repo, Worktree } from '@/domain';
import { Menu, MenuItem, MenuLabel, StatusGlyph } from '@/design-system/primitives';
import { DiffStat } from './DiffStat';

export interface WorktreeSwitcherProps {
  repo: Repo;
  current: Worktree;
}

/** Dropdown of the repo's worktrees; picking one opens its changes. */
export function WorktreeSwitcher({ repo, current }: WorktreeSwitcherProps) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  return (
    <Menu
      align="end"
      contentClassName="w-80"
      trigger={
        <button
          type="button"
          aria-label={t('header.switchWorktreeLabel', { name: current.name })}
          className="inline-flex h-control-md max-w-56 min-w-0 items-center gap-2 rounded-md px-2 text-sm text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          <StatusGlyph status={current.status} size={13} />
          <span className="truncate font-medium text-fg">{current.name}</span>
          <ChevronDown strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
        </button>
      }
    >
      <MenuLabel>{t('header.worktrees')}</MenuLabel>
      {repo.worktrees.map((worktree) => (
        <MenuItem
          key={worktree.id}
          icon={
            <StatusGlyph
              status={worktree.status}
              size={14}
              label={t(`worktreeStatus.${worktree.status}`)}
            />
          }
          onSelect={() => navigate(`/code/${repo.id}/changes/${worktree.id}`)}
          className="h-auto py-1.5"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2">
              <span className="truncate">{worktree.name}</span>
              {worktree.primary ? (
                <span className="text-2xs text-fg-muted">{t('header.primary')}</span>
              ) : null}
            </span>
            <span className="flex items-center gap-1 font-mono text-xs text-fg-muted">
              <GitBranch strokeWidth={1.75} className="size-3" />
              <span className="truncate">{worktree.branch}</span>
            </span>
          </span>
          <DiffStat added={worktree.added} removed={worktree.removed} />
          {worktree.id === current.id ? (
            <Check strokeWidth={1.75} className="size-3.5 text-fg-secondary" />
          ) : (
            <span className="size-3.5" />
          )}
        </MenuItem>
      ))}
    </Menu>
  );
}
