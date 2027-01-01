import type { PipelineJob } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { formatDuration } from '@/shared/lib/format';
import { CheckGlyph } from '../shared/CheckGlyph';

export interface JobPillProps {
  job: PipelineJob;
  selected: boolean;
  /** Draw the connector ticks to the previous / next stage. */
  linkLeft: boolean;
  linkRight: boolean;
  onSelect: () => void;
}

/** A job in the pipeline graph: glyph, name, duration. */
export function JobPill({ job, selected, linkLeft, linkRight, onSelect }: JobPillProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'relative flex h-9 w-48 items-center gap-2 rounded-full border bg-surface px-3 text-left text-sm transition-[background-color,border-color,box-shadow] duration-(--duration-fast)',
        'before:absolute before:top-1/2 before:right-full before:h-px before:w-3 before:bg-line-strong',
        'after:absolute after:top-1/2 after:left-full after:h-px after:w-3 after:bg-line-strong',
        !linkLeft && 'before:hidden',
        !linkRight && 'after:hidden',
        selected
          ? 'border-line-strong bg-raised shadow-sm ring-2 ring-line'
          : 'border-line hover:bg-hover',
      )}
    >
      <CheckGlyph status={job.status} size={14} />
      <span className={cn('min-w-0 flex-1 truncate', selected ? 'text-fg' : 'text-fg-secondary')}>
        {job.name}
      </span>
      <span className="shrink-0 font-mono text-xs text-fg-muted tabular">
        {job.durationSeconds ? formatDuration(job.durationSeconds) : ''}
      </span>
    </button>
  );
}
