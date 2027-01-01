import { CircleCheck, CircleDot, ListChecks } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PullRequestView as PullRequest } from '@/services/code';
import { usePagedQuery } from '@/services';
import { projectInput, type Project } from '@/services/code';
import { AuthorAvatar } from '../shared/AuthorAvatar';
import { LabelTag } from '../shared/LabelTag';
import { PanelSection } from '../shared/PanelSection';
import { MergeBox } from './MergeBox';
import { ReviewerState } from './ReviewerState';

export interface PullSidebarProps {
  pr: PullRequest;
  repo: Project;
}

/** Right panel of a PR: merge box, reviewers, labels and linked work. */
export function PullSidebar({ pr, repo }: PullSidebarProps) {
  const { t } = useTranslation('code');
  const issues = usePagedQuery('code.listIssues', projectInput(repo.id));
  const issueState = (id: string) => issues.items.find((i) => String(i.number) === id)?.state;
  const linked = pr.linked ?? [];
  return (
    <div className="flex flex-col gap-5 p-3">
      <MergeBox pr={pr} host={repo.host} />
      <PanelSection title={t('sidebar.reviewers')}>
        <ul className="flex flex-col">
          {pr.reviewers.map((reviewer) => (
            <li key={reviewer.name} className="flex h-8 items-center gap-2 px-1">
              <AuthorAvatar author={{ name: reviewer.name, kind: 'human' }} size="sm" />
              <span className="min-w-0 flex-1 truncate text-sm text-fg">{reviewer.name}</span>
              <ReviewerState state={reviewer.state} />
            </li>
          ))}
          {pr.reviewers.length === 0 ? (
            <li className="px-1 text-xs text-fg-muted">{t('sidebar.noReviewers')}</li>
          ) : null}
        </ul>
      </PanelSection>
      {pr.labels.length > 0 && (
        <PanelSection title={t('sidebar.labels')}>
          <div className="flex flex-wrap gap-x-3 gap-y-1 px-1">
            {pr.labels.map((label) => (
              <LabelTag key={label} name={label} />
            ))}
          </div>
        </PanelSection>
      )}
      {linked.length > 0 && (
        <PanelSection title={t('sidebar.linked')}>
          <div className="flex flex-col">
            {linked.map((item) => (
              <Link
                key={`${item.kind}-${item.id}`}
                to={
                  item.kind === 'task'
                    ? `/tasks/${encodeURIComponent(item.id)}`
                    : `/code/${repo.id}/issues?issue=${encodeURIComponent(item.id)}`
                }
                className="flex items-center gap-2 rounded-md px-1.5 py-1.5 text-sm hover:bg-hover"
              >
                {item.kind === 'task' ? (
                  <ListChecks strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
                ) : issueState(item.id) === 'closed' ? (
                  <CircleCheck
                    strokeWidth={1.75}
                    className="size-3.5 shrink-0 text-fg-muted"
                    aria-label={t('sidebar.issueClosed')}
                  />
                ) : (
                  <CircleDot
                    strokeWidth={1.75}
                    className={
                      issueState(item.id)
                        ? 'size-3.5 shrink-0 text-success'
                        : 'size-3.5 shrink-0 text-fg-muted'
                    }
                    aria-label={issueState(item.id) ? t('sidebar.issueOpen') : t('tabs.issues')}
                  />
                )}
                <span className="shrink-0 font-mono text-xs text-fg-muted">
                  {item.kind === 'task' ? t('sidebar.task') : `#${item.id}`}
                </span>
                <span className="min-w-0 truncate text-fg-secondary">{item.title}</span>
              </Link>
            ))}
          </div>
        </PanelSection>
      )}
    </div>
  );
}
