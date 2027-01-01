import { GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { pipelineHref } from '@/services/code';
import type { PipelineView as Pipeline } from '@/services/code';
import { Timestamp } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { formatDuration } from '@/shared/lib/format';
import { CheckGlyph } from '../shared/CheckGlyph';
import { TriggerLabel } from './TriggerLabel';
import { PIPELINE_COLUMNS } from './columns';

export interface PipelineRowProps {
  pipeline: Pipeline;
}

/** Status, workflow, commit, branch, trigger, duration and start time. */
export function PipelineRow({ pipeline }: PipelineRowProps) {
  const { t } = useTranslation('code');
  const branch = (className: string) => (
    <span className={cn('min-w-0 items-center gap-1 font-mono text-xs text-fg-muted', className)}>
      <GitBranch aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
      <span className="truncate">{pipeline.branch}</span>
    </span>
  );
  const wide = 'hidden @3xl/code:inline-flex';
  return (
    <Link
      to={pipelineHref(pipeline.repoId, pipeline.id)}
      className={cn(
        PIPELINE_COLUMNS,
        'grid border-b border-line px-6 py-2.5 transition-colors duration-(--duration-fast) hover:bg-hover max-md:px-4',
      )}
    >
      <CheckGlyph status={pipeline.status} size={15} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-fg">{pipeline.commitMessage}</span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-fg-muted">
          <span className="shrink-0">{pipeline.name}</span>
          <span className="shrink-0 font-mono">{pipeline.commitSha.slice(0, 7)}</span>
          {branch('inline-flex @3xl/code:hidden')}
        </span>
      </span>
      {branch(wide)}
      <span className={wide}>
        <TriggerLabel trigger={pipeline.trigger} />
      </span>
      <span className="hidden text-right font-mono text-xs text-fg-muted tabular @3xl/code:inline">
        {pipeline.durationSeconds
          ? formatDuration(pipeline.durationSeconds)
          : t(`checkStatus.${pipeline.status}`)}
      </span>
      <Timestamp date={pipeline.startedAt} className="text-right text-xs text-fg-muted tabular" />
    </Link>
  );
}
