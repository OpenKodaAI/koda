import { GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/shared/lib/format';
import { Link } from 'react-router';
import type { SourceControlState } from '@/domain';
import type { HomePull, HomePipeline } from '../lib/summary';
import { conceptIcons } from '@/design-system/icons';
import { Button } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { capRows, changeTotals, type CurrentWorktree } from '../lib/summary';
import { rowLink } from '../lib/styles';
import { MoreLink } from './MoreLink';
import { PipelineRow } from './PipelineRow';
import { PullRow } from './PullRow';
import { SectionHeading } from './SectionHeading';
import { SubHeading } from './SubHeading';

export interface GitSectionProps {
  current?: CurrentWorktree;
  sourceControl?: Pick<SourceControlState, 'changes' | 'branch'> & { truncated?: boolean };
  partialActivity?: boolean;
  /** Open and draft pull requests across repositories, in reading order. */
  pulls: HomePull[];
  /** Runs of the current repository, newest first. */
  pipelines: HomePipeline[];
  /** `owner/name` of a repository id. */
  repoLabel: (repoId: string) => string;
  maxPulls: number;
  maxPipelines: number;
  now: Date;
}

/** Where the code stands: the branch and its uncommitted work, pull requests, pipeline runs. */
export function GitSection({
  current,
  sourceControl,
  partialActivity,
  pulls,
  pipelines,
  repoLabel,
  maxPulls,
  maxPipelines,
  now,
}: GitSectionProps) {
  const { t, i18n } = useTranslation('home');
  const number = (value: number) => formatNumber(value, i18n.language);
  const to = current ? `/code/${current.repo.id}` : '/code';

  if (!current) {
    return (
      <section aria-labelledby="home-git" className="flex min-w-0 flex-col gap-1">
        <SectionHeading id="home-git" title={t('git.title')} to={to} />
        <div className="flex flex-col items-start gap-3 py-2">
          <p className="max-w-96 text-sm text-fg-secondary">{t('git.empty')}</p>
          <Button asChild size="sm">
            <Link to="/integrations">{t('git.connect')}</Link>
          </Button>
        </div>
      </section>
    );
  }

  const { repo, worktree } = current;
  const totals = changeTotals(sourceControl?.changes ?? []);
  const branch = sourceControl?.branch ?? worktree.branch;
  const pullRows = capRows(pulls, maxPulls);
  const pipelineRows = capRows(pipelines, maxPipelines);

  return (
    <section aria-labelledby="home-git" className="flex min-w-0 flex-col gap-1">
      <SectionHeading id="home-git" title={t('git.title')} to={to} />
      {partialActivity && <p className="text-xs text-fg-muted">{t('git.partial')}</p>}
      <Link to={`/code/${repo.id}/changes/${worktree.id}`} className={rowLink}>
        <GitBranch aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
        <span className="sr-only">{t('git.changes')}: </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2 font-mono text-xs">
          <span className="shrink-0 text-fg-muted">
            {repo.owner}/{repo.name}
          </span>
          <span className="truncate text-fg">{branch}</span>
        </span>
        <span
          className={cn('shrink-0 text-xs', totals.files ? 'text-fg-secondary' : 'text-fg-muted')}
        >
          {!sourceControl
            ? '—'
            : sourceControl.truncated
              ? t('git.filesAtLeast', { count: totals.files })
              : totals.files
                ? t('git.files', { count: totals.files })
                : t('git.clean')}
        </span>
        {totals.files && !sourceControl?.truncated ? (
          <span className="shrink-0 font-mono text-xs tabular">
            <span className="text-success">+{number(totals.added)}</span>{' '}
            <span className="text-danger">−{number(totals.removed)}</span>
          </span>
        ) : null}
      </Link>

      <div className="flex flex-col">
        <SubHeading icon={conceptIcons.pullRequest} count={pulls.length}>
          {t('git.pulls')}
        </SubHeading>
        {pullRows.shown.length ? (
          <ul className="flex flex-col">
            {pullRows.shown.map((pull) => (
              <li key={`${pull.repoId}-${pull.number}`}>
                <PullRow pull={pull} repo={repoLabel(pull.repoId)} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex h-7 items-center text-sm text-fg-muted">{t('git.noPulls')}</p>
        )}
        {pullRows.more > 0 ? (
          <MoreLink to={`/code/${repo.id}/pulls`}>{t('more', { count: pullRows.more })}</MoreLink>
        ) : null}
      </div>

      <div className="flex flex-col">
        <SubHeading icon={conceptIcons.pipeline}>{t('git.pipelines')}</SubHeading>
        {pipelineRows.shown.length ? (
          <ul className="flex flex-col">
            {pipelineRows.shown.map((pipeline) => (
              <li key={pipeline.id}>
                <PipelineRow pipeline={pipeline} now={now} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex h-7 items-center text-sm text-fg-muted">{t('git.noCi')}</p>
        )}
      </div>
    </section>
  );
}
