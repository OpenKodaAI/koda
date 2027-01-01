import type { PipelineJob } from '@/domain';
import { Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../use-blocks-t';

const tone: Record<PipelineJob['status'], string> = {
  success: 'bg-success-mark',
  failure: 'bg-danger-mark',
  running: 'bg-warning-mark animate-pulse-soft',
  queued: 'bg-fg-faint/50',
  skipped: 'bg-fg-faint/30',
  cancelled: 'bg-fg-faint/30',
};

/** One small segment per job, in pipeline order. */
export function JobStrip({ jobs }: { jobs: PipelineJob[] }) {
  const { t } = useBlocksT();
  if (jobs.length === 0) return null;
  return (
    <ul className="ml-6.5 flex gap-0.5" aria-label={t('ci.jobs')}>
      {jobs.map((job) => (
        <li key={job.id} className="flex-1">
          <Tooltip content={`${job.name} · ${t(`ci.status.${job.status}`)}`}>
            <span
              role="img"
              tabIndex={-1}
              className={cn('block h-1 rounded-full', tone[job.status])}
              aria-label={`${job.name}: ${t(`ci.status.${job.status}`)}`}
            />
          </Tooltip>
        </li>
      ))}
    </ul>
  );
}
