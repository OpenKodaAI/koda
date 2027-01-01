import { GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { StatusSnapshotEntity } from '@/services';
import { StatusGlyph } from '@/design-system/primitives';
import { ciStatus } from '../lib/ci';
import { BranchPopover } from './BranchPopover';
import { Hidden, StatusItem } from './StatusItem';

export interface BranchItemProps {
  branch: string;
  worktreeId?: string | undefined;
  ci?: StatusSnapshotEntity['ci'];
  measure?: boolean;
}

/** Current worktree branch in mono with its CI glyph. */
export function BranchItem({ branch, ci, measure, worktreeId }: BranchItemProps) {
  const { t } = useTranslation('statusbar');
  return (
    <StatusItem
      measure={measure}
      align="end"
      popover={
        worktreeId ? <BranchPopover worktreeId={worktreeId} branch={branch} ci={ci} /> : undefined
      }
    >
      <GitBranch strokeWidth={1.75} />
      {measure ? null : <Hidden space="after">{t('branch.prefix')}</Hidden>}
      <span className="max-w-44 truncate font-mono text-2xs">{branch}</span>
      {ci ? <StatusGlyph status={ciStatus[ci]} size={12} label={t(`branch.ci.${ci}`)} /> : null}
    </StatusItem>
  );
}
