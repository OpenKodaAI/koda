import { useTranslation } from 'react-i18next';
import type { PullRequestView as PullRequest } from '@/services/code';
import { StatusGlyph, type AgentStatus } from '@/design-system/primitives';
import { summarizeChecks } from '../lib/merge-state';

export interface MergeChecklistProps {
  pr: PullRequest;
}

/** What a merge needs, one glyph a line: reviews, checks, and no conflicts once that is known. */
export function MergeChecklist({ pr }: MergeChecklistProps) {
  const { t } = useTranslation('code');
  const summary = summarizeChecks(pr.checks);
  const review: AgentStatus =
    pr.reviewDecision === 'approved'
      ? 'done'
      : pr.reviewDecision === 'changes-requested'
        ? 'failed'
        : 'needs-you';
  const checks: AgentStatus =
    summary.failed > 0 ? 'failed' : summary.running > 0 ? 'working' : 'done';
  const rows: { status: AgentStatus; label: string }[] = [
    { status: review, label: t(`reviewDecision.${pr.reviewDecision}`) },
    {
      status: checks,
      label:
        summary.failed > 0
          ? t('merge.checksFailing', { count: summary.failed, total: summary.total })
          : summary.running > 0
            ? t('merge.checksRunning', { count: summary.running, total: summary.total })
            : t('merge.checksPassed', { count: summary.passed }),
    },
  ];
  if (pr.mergeable === 'clean')
    rows.push({ status: 'done', label: t('merge.noConflicts', { branch: pr.targetBranch }) });
  return (
    <ul className="flex flex-col gap-1.5 border-t border-line pt-2.5">
      {rows.map((row) => (
        <li key={row.label} className="flex items-center gap-2 text-xs text-fg-secondary">
          <StatusGlyph status={row.status} size={13} />
          {row.label}
        </li>
      ))}
    </ul>
  );
}
