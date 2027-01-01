import { FileCode2, GitBranch, Timer } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip, Timestamp } from '@/design-system/primitives';
import type { PipelineView as Pipeline } from '@/services/code';
import { formatDuration } from '@/shared/lib/format';
import { TriggerLabel } from './TriggerLabel';

/** Workflow, commit, branch, trigger, start and duration of a run, on one line. */
export function PipelineFacts({ pipeline, github }: { pipeline: Pipeline; github: boolean }) {
  const { t } = useTranslation('code');
  const name = (
    <span className="inline-flex items-center gap-1 font-medium">
      <FileCode2 aria-hidden strokeWidth={1.75} className="size-3.5" />
      {pipeline.name}
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
      <span className="inline-flex items-center gap-1 text-fg-secondary">
        {pipeline.workflowUrl ? (
          <a
            target="_blank"
            rel="noreferrer"
            href={pipeline.workflowUrl}
            aria-label={`${pipeline.name}, ${t('pipelines.workflow')}`}
            title={t('pipelines.workflow')}
            className="underline-offset-2 hover:text-fg hover:underline"
          >
            {name}
          </a>
        ) : (
          name
        )}
        {github && pipeline.stagesInferred && <InfoTip>{t('pipelines.inferred')}</InfoTip>}
      </span>
      <span className="inline-flex max-w-80 min-w-0 items-center gap-1 font-mono">
        <GitBranch aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
        <span className="truncate">{pipeline.branch}</span>
      </span>
      <span className="font-mono">{pipeline.commitSha.slice(0, 7)}</span>
      <TriggerLabel trigger={pipeline.trigger} />
      <Timestamp date={pipeline.startedAt} />
      {pipeline.durationSeconds ? (
        <span className="inline-flex items-center gap-1 tabular">
          <Timer aria-hidden strokeWidth={1.75} className="size-3.5" />
          {formatDuration(pipeline.durationSeconds)}
        </span>
      ) : null}
    </div>
  );
}
