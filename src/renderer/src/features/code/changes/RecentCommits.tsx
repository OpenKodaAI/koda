import { useTranslation } from 'react-i18next';
import { Timestamp, Tooltip } from '@/design-system/primitives';
import type { SourceControlView } from '@/services/code';

export interface RecentCommitsProps {
  commits: SourceControlView['recentCommits'];
}

/** The last three commits on the branch. */
export function RecentCommits({ commits }: RecentCommitsProps) {
  const { t } = useTranslation('code');
  return (
    <div className="flex flex-col gap-0.5">
      <h2 className="px-1 pb-1 text-2xs font-medium text-fg-muted">{t('commit.recent')}</h2>
      {commits.slice(0, 3).map((commit) => (
        <Tooltip
          key={commit.sha}
          content={`${commit.sha} · ${commit.author} · ${commit.message}`}
          side="right"
        >
          <div className="flex h-6 animate-fade-up items-center gap-2 rounded-sm px-1 text-xs">
            <span className="shrink-0 font-mono text-fg-muted">{commit.sha.slice(0, 7)}</span>
            <span className="min-w-0 flex-1 truncate text-fg-secondary">{commit.message}</span>
            <Timestamp date={commit.at} className="shrink-0 text-fg-muted tabular" />
          </div>
        </Tooltip>
      ))}
    </div>
  );
}
