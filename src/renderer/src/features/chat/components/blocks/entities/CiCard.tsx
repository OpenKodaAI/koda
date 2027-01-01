import { FixChecks } from '@/features/code';
import { Link, useNavigate } from 'react-router';
import { Button } from '@/design-system/primitives';
import { usePipeline, pipelineHref } from '@/services/code';
import { formatDuration } from '@/shared/lib/format';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { CheckGlyph } from './CheckGlyph';
import { EntitySkeleton, EntityUnavailable } from './EntityState';
import { JobStrip } from './JobStrip';

export interface CiCardProps {
  repoId: string;
  pipelineId: string;
}

/** Pipeline reference: status, workflow, branch, duration; the failing job with actions. */
export function CiCard({ repoId, pipelineId }: CiCardProps) {
  const { t } = useBlocksT();
  const navigate = useNavigate();
  const resource = usePipeline(repoId, pipelineId);
  if (resource.status === 'loading') return <EntitySkeleton label={t('entity.loading')} />;
  const pipeline = resource.status === 'ready' ? resource.data : undefined;
  if (!pipeline) return <EntityUnavailable text={t('entity.ciUnavailable', { id: pipelineId })} />;

  const href = pipelineHref(repoId, pipelineId);
  const jobs = pipeline.stages.flatMap((stage) => stage.jobs);
  const failing = jobs.find((job) => job.status === 'failure');

  return (
    <BlockCard narrow className="flex flex-col gap-3 p-4">
      <div className="flex min-w-0 items-start gap-2.5">
        <CheckGlyph status={pipeline.status} className="mt-0.5 size-4" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Link to={href} className="flex min-w-0 items-baseline gap-2 rounded-xs hover:underline">
            <span className="truncate text-sm font-medium text-fg">{pipeline.commitMessage}</span>
          </Link>
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-fg-muted">
            <span>{pipeline.name}</span>
            <span aria-hidden>·</span>
            <span>{t(`ci.status.${pipeline.status}`)}</span>
            {pipeline.durationSeconds !== undefined ? (
              <>
                <span aria-hidden>·</span>
                <span className="tabular">{formatDuration(pipeline.durationSeconds)}</span>
              </>
            ) : null}
            <span aria-hidden>·</span>
            <span className="truncate font-mono">
              {pipeline.branch} @ {pipeline.commitSha.slice(0, 7)}
            </span>
          </p>
        </div>
      </div>
      <JobStrip jobs={jobs} />
      {failing ? (
        <div className="flex min-w-0 items-center gap-2 pl-6.5 max-md:flex-wrap">
          <p className="min-w-0 flex-1 truncate text-xs max-md:basis-full">
            <span className="font-medium text-danger">{failing.name}</span>
            <span className="text-fg-muted">
              {' '}
              · {t('ci.jobFailed')}
              {failing.durationSeconds ? ` · ${formatDuration(failing.durationSeconds)}` : ''}
            </span>
          </p>
          <Button size="sm" variant="ghost" onClick={() => navigate(href)}>
            {t('ci.viewLog')}
          </Button>
          <FixChecks
            key={repoId + pipelineId + failing.id}
            repoId={repoId}
            pipelineId={pipelineId}
            checkIds={[failing.id]}
          />
        </div>
      ) : null}
    </BlockCard>
  );
}
