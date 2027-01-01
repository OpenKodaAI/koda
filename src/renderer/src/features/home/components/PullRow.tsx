import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { HomePull as PullRequest } from '../lib/summary';
import { StatusGlyph, type AgentStatus } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { checksState, pullStatus, type ChecksState, type PullStatus } from '../lib/summary';
import { rowLink } from '../lib/styles';

export interface PullRowProps {
  pull: PullRequest;
  /** `owner/name` of its repository. */
  repo: string;
}

const statusText: Record<PullStatus, string> = {
  draft: 'text-fg-muted',
  'changes-requested': 'text-warning',
  // The normal case of an open pull request: heard, not drawn.
  'review-required': 'sr-only',
  approved: 'text-success',
};

const checkGlyph: Record<Exclude<ChecksState, 'none'>, AgentStatus> = {
  failure: 'failed',
  running: 'working',
  success: 'done',
};

/** `✕ Read pricing plans from config   Changes requested  #412`. The mark is its checks. */
export function PullRow({ pull, repo }: PullRowProps) {
  const { t } = useTranslation('home');
  const status = pullStatus(pull);
  const checks = checksState(pull);

  return (
    <Link
      to={`/code/${pull.repoId}/pulls/${pull.number}`}
      title={`${repo} · ${pull.author.name}`}
      className={rowLink}
    >
      <StatusGlyph
        status={checks === 'none' ? 'idle' : checkGlyph[checks]}
        size={16}
        label={checks === 'none' ? undefined : t(`git.checks.${checks}`)}
      />
      <span className="min-w-0 flex-1 truncate text-fg">{pull.title}</span>
      <span className={cn('shrink-0 text-xs', statusText[status])}>{t(`git.pull.${status}`)}</span>
      <span className="shrink-0 font-mono text-[11px] text-fg-muted">#{pull.number}</span>
    </Link>
  );
}
