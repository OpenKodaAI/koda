import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PullRequest } from '@/domain';
import { cn } from '@/shared/lib/cn';

const config = {
  open: { Icon: GitPullRequest, tone: 'text-success' },
  draft: { Icon: GitPullRequestDraft, tone: 'text-fg-muted' },
  merged: { Icon: GitMerge, tone: 'text-ai' },
  closed: { Icon: GitPullRequestClosed, tone: 'text-danger' },
} as const;

export interface PullStateIconProps {
  state: PullRequest['state'];
  className?: string;
}

/** Shape + color for a pull request's state. */
export function PullStateIcon({ state, className }: PullStateIconProps) {
  const { t } = useTranslation('code');
  const { Icon, tone } = config[state];
  return (
    <Icon
      strokeWidth={1.75}
      role="img"
      aria-label={t(`pullState.${state}`)}
      className={cn('mt-0.5 size-4 shrink-0', tone, className)}
    />
  );
}
