import {
  GitMerge,
  GitPullRequest,
  GitPullRequestArrow,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from 'lucide-react';
import type { PullStage, TaskDevelopment } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { stageTone } from '../lib/development';

export interface PullGlyphProps {
  pull: Pick<NonNullable<TaskDevelopment['pull']>, 'stage' | 'checks'>;
  /** Accessible description; decorative when omitted. */
  label?: string;
  className?: string;
}

const icons: Record<PullStage, typeof GitPullRequest> = {
  draft: GitPullRequestDraft,
  open: GitPullRequest,
  'review-requested': GitPullRequest,
  'changes-requested': GitPullRequestArrow,
  approved: GitPullRequest,
  merged: GitMerge,
  closed: GitPullRequestClosed,
};

/** A pull request's stage as a small coloured Git mark, with a red dot when checks fail. */
export function PullGlyph({ pull, label, className }: PullGlyphProps) {
  const Icon = icons[pull.stage];
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-stage={pull.stage}
      className={cn('relative inline-flex shrink-0', stageTone[pull.stage], className)}
    >
      <Icon strokeWidth={1.75} className="size-3.5" aria-hidden />
      {pull.checks === 'failing' ? (
        <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-danger-mark ring-2 ring-surface" />
      ) : null}
    </span>
  );
}
