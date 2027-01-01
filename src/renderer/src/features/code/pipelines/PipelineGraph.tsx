import { useTranslation } from 'react-i18next';
import type { PipelineView as Pipeline } from '@/services/code';
import { rollUp } from '../lib/pipeline';
import { CheckGlyph } from '../shared/CheckGlyph';
import { JobPill } from './JobPill';

export interface PipelineGraphProps {
  pipeline: Pipeline;
  selectedJobId?: string;
  onSelectJob: (id: string) => void;
}

/** Stages as columns, left to right, joined by bracket connectors. */
export function PipelineGraph({ pipeline, selectedJobId, onSelectJob }: PipelineGraphProps) {
  const { t } = useTranslation('code');
  const last = pipeline.stages.length - 1;
  return (
    <div className="overflow-x-auto px-6 py-5" role="group" aria-label={t('pipelines.graph')}>
      <div className="flex w-max gap-6">
        {pipeline.stages.map((stage, index) => (
          <div key={stage.name} className="flex flex-col">
            <div className="mb-2.5 flex h-5 items-center gap-1.5 pl-1 text-xs font-medium text-fg-muted">
              <CheckGlyph status={rollUp(stage.jobs)} size={12} />
              {t(`pipelines.stage.${stage.name}`, { defaultValue: stage.name })}
            </div>
            <div className="relative flex flex-col gap-2">
              {index > 0 ? (
                <span
                  aria-hidden
                  className="absolute top-[18px] bottom-[18px] -left-3 w-px bg-line-strong"
                />
              ) : null}
              {index < last ? (
                <span
                  aria-hidden
                  className="absolute top-[18px] -right-3 bottom-[18px] w-px bg-line-strong"
                />
              ) : null}
              {stage.jobs.map((job) => (
                <JobPill
                  key={job.id}
                  job={job}
                  selected={job.id === selectedJobId}
                  linkLeft={index > 0}
                  linkRight={index < last}
                  onSelect={() => onSelectJob(job.id)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
