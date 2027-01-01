import { CircleDot, FileDiff, GitPullRequest, SquareTerminal, CirclePlay } from 'lucide-react';
import { pageCount } from '../lib/page-count';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Tabs } from '@/design-system/primitives';
import { usePagedQuery } from '@/services';
import { projectInput, usePipelines } from '@/services/code';
import { useOpenPulls } from '@/services/code';
import { CheckGlyph } from './CheckGlyph';

export type CodeTab = 'changes' | 'pulls' | 'issues' | 'pipelines' | 'terminal';

export interface CodeTabsProps {
  repoId: string;
  worktreeId?: string;
  value: CodeTab;
}

/** Changes · Pull requests (n) · Issues (n) · Pipelines (CI glyph) · Terminal. */
export function CodeTabs({ repoId, worktreeId, value }: CodeTabsProps) {
  const { t } = useTranslation('code');
  const navigate = useNavigate();
  const pulls = useOpenPulls(repoId);
  const issues = usePagedQuery('code.listIssues', { ...projectInput(repoId), state: 'open' });
  const pipelines = usePipelines(repoId);

  const latest = pipelines.items[0];

  const paths: Record<CodeTab, string> = {
    changes: worktreeId ? `/code/${repoId}/changes/${worktreeId}` : `/code/${repoId}`,
    pulls: `/code/${repoId}/pulls`,
    issues: `/code/${repoId}/issues`,
    pipelines: `/code/${repoId}/pipelines`,
    terminal: worktreeId
      ? `/code/${repoId}/terminal?worktree=${encodeURIComponent(worktreeId)}`
      : `/code/${repoId}/terminal`,
  };

  return (
    <Tabs
      label={t('tabs.label')}
      value={value}
      onValueChange={(next) => navigate(paths[next as CodeTab])}
      items={[
        { value: 'changes', label: t('tabs.changes'), icon: <FileDiff strokeWidth={1.75} /> },
        {
          value: 'pulls',
          ...pageCount(t('tabs.pulls'), pulls.items.length, pulls.open, pulls.draft),
          icon: <GitPullRequest strokeWidth={1.75} />,
        },
        {
          value: 'issues',
          ...pageCount(t('tabs.issues'), issues.items.length, issues),
          icon: <CircleDot strokeWidth={1.75} />,
        },
        {
          value: 'pipelines',
          label: (
            <span className="inline-flex items-center gap-1.5">
              {t('tabs.pipelines')}
              {latest ? <CheckGlyph status={latest.status} size={12} /> : null}
            </span>
          ),
          icon: <CirclePlay strokeWidth={1.75} />,
        },
        {
          value: 'terminal',
          label: t('tabs.terminal'),
          icon: <SquareTerminal strokeWidth={1.75} />,
        },
      ]}
    />
  );
}
