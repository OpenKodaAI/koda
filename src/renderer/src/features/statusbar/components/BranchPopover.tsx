import { ArrowDown, ArrowRight, ArrowUp, GitCommitHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { useNavigate } from 'react-router';
import { Button, PopoverClose, StatusGlyph } from '@/design-system/primitives';
import { useProjects } from '@/services/code';
import { legacyEntityId, useQuery, type StatusSnapshotEntity } from '@/services';
import { PopoverSection } from './PopoverSection';
import { ciStatus } from '../lib/ci';
import { clockNow } from '@/shared/live';

export interface BranchPopoverProps {
  worktreeId: string;
  branch: string;
  ci?: StatusSnapshotEntity['ci'];
}

/** Ahead/behind, last commit and checks of the worktree on the current branch. */
export function BranchPopover({ worktreeId, branch, ci }: BranchPopoverProps) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const navigate = useNavigate();
  const scm = useQuery('code.sourceControl', { worktreeId });
  const id = legacyEntityId(worktreeId);
  const repo = useProjects().data?.find((row) => row.worktrees.some((tree) => tree.id === id));
  const worktree = repo?.worktrees.find((tree) => tree.id === id);
  const commit = scm.data?.recentCommits[0];

  return (
    <PopoverSection
      title={
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{worktree?.name ?? branch}</span>
          <span className="truncate font-mono text-2xs font-normal text-fg-muted">
            {repo ? `${repo.owner}/${repo.name} · ${branch}` : branch}
          </span>
        </span>
      }
      className="flex flex-col gap-2.5 text-xs"
      footer={
        <PopoverClose asChild>
          <Button
            size="sm"
            variant="ghost"
            iconRight={<ArrowRight strokeWidth={1.75} />}
            disabled={!repo}
            onClick={() => repo && navigate(`/code/${repo.id}/changes/${id}`)}
          >
            {t('branch.open')}
          </Button>
        </PopoverClose>
      }
    >
      <div className="flex items-center gap-3 text-fg-secondary tabular">
        <span className="flex items-center gap-1">
          <ArrowUp strokeWidth={1.75} className="size-3.5 text-fg-muted" />
          {scm.data ? t('branch.ahead', { count: scm.data.ahead }) : '—'}
        </span>
        <span className="flex items-center gap-1">
          <ArrowDown strokeWidth={1.75} className="size-3.5 text-fg-muted" />
          {scm.data ? t('branch.behind', { count: scm.data.behind }) : '—'}
        </span>
        {worktree ? (
          <span className="ml-auto">
            <span className="text-success">+{worktree.added}</span>{' '}
            <span className="text-danger">−{worktree.removed}</span>
          </span>
        ) : null}
      </div>
      {commit ? (
        <div className="flex items-start gap-2 rounded-md bg-inset px-2 py-1.5">
          <GitCommitHorizontal
            strokeWidth={1.75}
            className="mt-0.5 size-3.5 shrink-0 text-fg-muted"
          />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-fg">{commit.message}</span>
            <span className="truncate text-2xs text-fg-muted">
              <span className="font-mono">{commit.sha.slice(0, 7)}</span> · {commit.author} ·{' '}
              {dates.relative(commit.at, clockNow())}
            </span>
          </span>
        </div>
      ) : null}
      {ci ? (
        <div className="flex items-center gap-2 text-fg-secondary">
          <StatusGlyph status={ciStatus[ci]} size={14} />
          {t(`branch.ci.${ci}`)}
          {worktree?.pullRequestNumber ? (
            <span className="ml-auto font-mono text-fg-muted">#{worktree.pullRequestNumber}</span>
          ) : null}
        </div>
      ) : null}
    </PopoverSection>
  );
}
