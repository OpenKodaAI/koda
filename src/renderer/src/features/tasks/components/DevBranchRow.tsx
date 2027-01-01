import { GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TaskDevelopment } from '@/domain';
import { CopyIcon } from './CopyIcon';

export interface DevBranchRowProps {
  branch: NonNullable<TaskDevelopment['branch']>;
  onCopy: () => void;
}

/** Branch: mono name, repo and commit count, copy on the right. */
export function DevBranchRow({ branch, onCopy }: DevBranchRowProps) {
  const { t } = useTranslation('tasks');
  return (
    <div className="group/row flex min-h-10 items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover">
      <span className="flex size-6 shrink-0 items-center justify-center">
        <GitBranch strokeWidth={1.75} className="size-4 text-fg-muted" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-xs text-fg">{branch.name}</span>
        <span className="truncate text-xs text-fg-muted">
          {branch.repo}
          {branch.commits === null ? null : <> · {t('dev.commits', { count: branch.commits })}</>}
        </span>
      </div>
      <CopyIcon label={t('dev.copyBranch')} onCopy={onCopy} />
    </div>
  );
}
