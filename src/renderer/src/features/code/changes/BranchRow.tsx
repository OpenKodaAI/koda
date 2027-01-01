import { ArrowRight, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Tooltip } from '@/design-system/primitives';
import { DiffStat } from '../shared/DiffStat';

export interface BranchRowProps {
  branch: string;
  baseBranch: string;
  ahead: number;
  behind: number;
  added: number;
  removed: number;
}

/** `feature/checkout-flow-v2 → main  ↑2 ↓0  +36 −3` */
export function BranchRow({ branch, baseBranch, ahead, behind, added, removed }: BranchRowProps) {
  const { t } = useTranslation('code');
  return (
    <div className="flex flex-col gap-1 border-b border-line px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
        <GitBranch strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
        <Tooltip content={branch}>
          <span className="truncate text-fg">{branch}</span>
        </Tooltip>
        <ArrowRight strokeWidth={1.75} className="size-3 shrink-0 text-fg-faint" />
        <span className="shrink-0 text-fg-muted">{baseBranch}</span>
      </div>
      <div className="flex items-center gap-3 pl-5 font-mono text-xs text-fg-muted tabular">
        <Tooltip content={t('changes.aheadBehind', { ahead, behind })}>
          <span>
            ↑{ahead} ↓{behind}
          </span>
        </Tooltip>
        <DiffStat added={added} removed={removed} />
      </div>
    </div>
  );
}
