import { ArrowLeft, FileCode2, GitCommitHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Project, PullRequestView as PullRequest } from '@/services/code';
import { legacyEntityId } from '@/services';
import { Timestamp } from '@/design-system/primitives';
import { AuthorAvatar } from '../shared/AuthorAvatar';
import { DiffStat } from '../shared/DiffStat';
import { PullActions } from './PullActions';
import { PullStateBadge } from './PullStateBadge';

export interface PullHeaderProps {
  pr: PullRequest;
  repo: Project;
}

function BranchChip({ name }: { name: string }) {
  return (
    <span className="inline-flex h-5 max-w-56 min-w-0 items-center rounded-sm bg-hover px-1.5 font-mono text-xs text-fg-secondary">
      <span className="truncate">{name}</span>
    </span>
  );
}

/** Title block of a pull request: state, title, branches, author and size. */
export function PullHeader({ pr, repo }: PullHeaderProps) {
  const { t } = useTranslation('code');
  return (
    <div className="flex flex-col gap-2.5 px-6 pt-4 pb-3">
      <Link
        to={`/code/${legacyEntityId(pr.repoId)}/pulls`}
        className="inline-flex w-fit items-center gap-1 text-xs text-fg-muted hover:text-fg"
      >
        <ArrowLeft strokeWidth={1.75} className="size-3.5" />
        {t('pulls.back')}
      </Link>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <h2 className="min-w-60 flex-1 text-xl font-medium text-fg">
          {pr.title} <span className="font-normal text-fg-muted tabular">#{pr.number}</span>
        </h2>
        <PullActions pr={pr} repo={repo} />
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-fg-secondary">
        <PullStateBadge state={pr.state} />
        <AuthorAvatar author={pr.author} size="sm" />
        <span className="font-medium text-fg">{pr.author.name}</span>
        <span className="text-fg-muted">
          {pr.state === 'merged' ? t('pulls.merged') : t('pulls.wantsToMerge')}
        </span>
        <BranchChip name={pr.sourceBranch} />
        <span className="text-fg-muted">→</span>
        <BranchChip name={pr.targetBranch} />
        <span aria-hidden className="text-fg-faint">
          ·
        </span>
        <Timestamp date={pr.createdAt} className="text-fg-muted" />
        <span className="flex-1" />
        <span className="inline-flex items-center gap-3 text-xs text-fg-muted">
          <span className="inline-flex items-center gap-1">
            <GitCommitHorizontal strokeWidth={1.75} className="size-3.5" />
            {pr.commits === null ? '—' : t('pulls.commits', { count: pr.commits })}
          </span>
          <span className="inline-flex items-center gap-1">
            <FileCode2 strokeWidth={1.75} className="size-3.5" />
            {pr.filesChanged === null ? '—' : t('pulls.filesCount', { count: pr.filesChanged })}
          </span>
          <DiffStat added={pr.added} removed={pr.removed} />
        </span>
      </div>
    </div>
  );
}
