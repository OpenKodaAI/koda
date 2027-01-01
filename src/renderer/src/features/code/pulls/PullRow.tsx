import { GitBranch, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PullRequestView as PullRequest } from '@/services/code';
import { Timestamp, Tooltip } from '@/design-system/primitives';
import { legacyEntityId } from '@/services';
import { overallChecks } from '../lib/merge-state';
import { AuthorAvatar } from '../shared/AuthorAvatar';
import { CheckGlyph } from '../shared/CheckGlyph';
import { LabelTag } from '../shared/LabelTag';
import { PullStateIcon } from './PullStateIcon';
import { ReviewState } from './ReviewState';

export interface PullRowProps {
  pr: PullRequest;
}

/** One pull request in the list. */
export function PullRow({ pr }: PullRowProps) {
  const { t } = useTranslation('code');

  const checks = overallChecks(pr.checks);
  const comments = pr.commentCount;
  return (
    <Link
      to={`/code/${legacyEntityId(pr.repoId)}/pulls/${pr.number}`}
      className="group flex items-start gap-3 border-b border-line px-6 py-2.5 transition-colors duration-(--duration-fast) last:border-b-0 hover:bg-hover max-md:px-4"
    >
      <PullStateIcon state={pr.state} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="line-clamp-2 text-sm font-medium text-fg">{pr.title}</span>
          {pr.labels.map((label) => (
            <LabelTag key={label} name={label} />
          ))}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
          <span className="tabular">#{pr.number}</span>
          <span aria-hidden>·</span>
          <AuthorAvatar author={pr.author} size="xs" />
          <span className="truncate max-md:sr-only">
            {t('pulls.openedBy', { name: pr.author.name })}
          </span>
          <span aria-hidden className="max-md:hidden">
            ·
          </span>
          <GitBranch strokeWidth={1.75} className="size-3 shrink-0" />
          <span className="truncate font-mono">{pr.sourceBranch}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3 pt-0.5 text-xs text-fg-muted max-md:w-24 max-md:flex-wrap-reverse max-md:justify-end max-md:gap-x-2 max-md:gap-y-1">
        {checks !== 'none' ? (
          <Tooltip content={t(`checksSummary.${checks}`)}>
            <span className="inline-flex">
              <CheckGlyph status={checks} size={14} />
            </span>
          </Tooltip>
        ) : null}
        <ReviewState decision={pr.reviewDecision} />
        <span className="inline-flex w-8 items-center gap-1 tabular">
          {comments !== 0 ? (
            <>
              <MessageSquare strokeWidth={1.75} className="size-3.5" />
              {comments ?? '—'}
            </>
          ) : null}
        </span>
        <Timestamp date={pr.updatedAt} className="min-w-16 text-right tabular" />
      </div>
    </Link>
  );
}
