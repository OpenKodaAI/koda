import { FileDiff, Folder, FolderGit2, GitPullRequest, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { BrandIcon } from '@/design-system/brands';
import { StatusGlyph, Tooltip } from '@/design-system/primitives';
import { hasGit, useOpenPulls, usePipelines, type Project } from '@/services/code';
import { changedLines, firstWorktrees } from '../lib/project-card';
import { runHistory } from '../lib/run-history';
import { DiffStat } from '../shared/DiffStat';
import { RunBars } from '../shared/RunBars';

export interface ProjectCardProps {
  repo: Project;
  to: string;
  /** Ask the service for pull requests and runs. Off for the tail of a long list. */
  live: boolean;
}

/** Worktree rows of a card; the rest are counted. */
const ROWS = 3;

/** A project at a glance: its worktrees and their state, open pull requests and the latest runs. */
export function ProjectCard({ repo, to, live }: ProjectCardProps) {
  const { t } = useTranslation('code');
  const lines = changedLines(repo.worktrees);
  const { shown, more } = firstWorktrees(repo.worktrees, ROWS);
  const served = live && repo.host !== 'local';
  const git = hasGit(repo);
  const Local = git ? FolderGit2 : Folder;
  return (
    <article className="flex h-full flex-col rounded-lg bg-surface">
      <Link
        to={to}
        className="flex flex-col gap-3 rounded-lg p-4 transition-colors duration-(--duration-fast) outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex items-center gap-3">
          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center">
            {repo.host === 'local' ? (
              <Local strokeWidth={1.75} className="size-6 text-fg-muted" />
            ) : (
              <BrandIcon brand={repo.host} size={26} label={null} color />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-base font-medium text-fg">{repo.name}</span>
            <span className="truncate text-xs text-fg-muted">
              {git ? repo.owner : t('folder.label')}
            </span>
          </span>
          {repo.trust === 'untrusted' ? (
            <Tooltip content={t('review.required')}>
              <ShieldAlert
                role="img"
                aria-label={t('review.required')}
                strokeWidth={1.75}
                className="size-4 shrink-0 text-warning"
              />
            </Tooltip>
          ) : null}
          {served ? <Runs repoId={repo.id} /> : null}
        </span>
        <span className="flex min-w-0 items-center gap-4 text-xs text-fg-muted">
          {served ? <OpenPulls repoId={repo.id} /> : null}
          {lines ? (
            <Fact icon={<FileDiff aria-hidden strokeWidth={1.75} />} label={t('tabs.changes')}>
              <DiffStat {...lines} />
            </Fact>
          ) : null}
        </span>
      </Link>
      <ul aria-label={t(git ? 'header.worktrees' : 'folder.label')} className="p-1.5">
        {shown.map((tree) => (
          <li key={tree.id}>
            <Link
              to={`/code/${repo.id}/changes/${tree.id}`}
              className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm text-fg-secondary transition-colors duration-(--duration-fast) outline-none hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
            >
              <StatusGlyph
                status={tree.status}
                size={14}
                label={git ? t(`worktreeStatus.${tree.status}`) : undefined}
              />
              <span className="min-w-0 flex-1 truncate">
                {git ? tree.name : t(`worktreeStatus.${tree.status}`)}
              </span>
              {tree.added || tree.removed ? (
                <DiffStat added={tree.added} removed={tree.removed} />
              ) : null}
            </Link>
          </li>
        ))}
        {more > 0 ? (
          <li className="px-2.5 py-1.5 text-xs text-fg-muted">
            {t('projects.moreWorktrees', { count: more })}
          </li>
        ) : null}
      </ul>
    </article>
  );
}

function Fact({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <span
      title={label}
      className="inline-flex shrink-0 items-center gap-1.5 tabular [&_svg]:size-3.5"
    >
      {icon}
      <span className="sr-only">{label}</span>
      {children}
    </span>
  );
}

/** Left out until the service answered: a number nobody gave is not a zero. */
function OpenPulls({ repoId }: { repoId: string }) {
  const { t } = useTranslation('code');
  const { open, draft, items } = useOpenPulls(repoId);
  if (open.status !== 'ready' || draft.status !== 'ready') return null;
  const count = items.length + (open.hasMore || draft.hasMore ? '+' : '');
  return (
    <Fact icon={<GitPullRequest aria-hidden strokeWidth={1.75} />} label={t('tabs.pulls')}>
      {count}
    </Fact>
  );
}

function Runs({ repoId }: { repoId: string }) {
  return <RunBars history={runHistory(usePipelines(repoId).items, 12)} />;
}
