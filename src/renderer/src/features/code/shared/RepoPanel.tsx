import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Repo } from '@/domain';
import { StatusGlyph, Timestamp } from '@/design-system/primitives';
import { usePipelines, pipelineHref } from '@/services/code';
import { CheckGlyph } from './CheckGlyph';
import { DiffStat } from './DiffStat';
import { PanelSection } from './PanelSection';

export interface RepoPanelProps {
  repo: Repo;
  /** Off on the page that lists the runs itself. */
  runs?: boolean;
}

/** Right panel for the list pages: worktrees and the latest pipeline runs. */
export function RepoPanel({ repo, runs = true }: RepoPanelProps) {
  const { t } = useTranslation('code');
  const pipelines = usePipelines(repo.id);
  return (
    <div className="flex flex-col gap-5 p-3">
      <PanelSection title={t('header.worktrees')}>
        <div className="flex flex-col">
          {repo.worktrees.map((worktree) => (
            <Link
              key={worktree.id}
              to={`/code/${repo.id}/changes/${worktree.id}`}
              className="flex items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-hover"
            >
              <StatusGlyph
                status={worktree.status}
                size={13}
                label={t(`worktreeStatus.${worktree.status}`)}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm text-fg">{worktree.name}</span>
                <span className="truncate font-mono text-xs text-fg-muted">{worktree.branch}</span>
              </span>
              <DiffStat added={worktree.added} removed={worktree.removed} />
            </Link>
          ))}
        </div>
      </PanelSection>
      {runs && pipelines.items.length > 0 && (
        <PanelSection title={t('panel.recentRuns')}>
          <div className="flex flex-col">
            {pipelines.items.slice(0, 4).map((pipeline) => (
              <Link
                key={pipeline.id}
                to={pipelineHref(repo.id, pipeline.id)}
                className="flex items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-hover"
              >
                <CheckGlyph status={pipeline.status} size={13} />
                <span className="min-w-0 flex-1 truncate text-sm text-fg-secondary">
                  {pipeline.commitMessage}
                </span>
                <Timestamp
                  date={pipeline.startedAt}
                  className="shrink-0 text-xs text-fg-muted tabular"
                />
              </Link>
            ))}
          </div>
        </PanelSection>
      )}
    </div>
  );
}
