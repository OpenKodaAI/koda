import { useState } from 'react';
import { RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PipelineView } from '@/services/code';
type PipelineJob = PipelineView['stages'][number]['jobs'][number];
import { Button, Spinner } from '@/design-system/primitives';
import { formatDuration } from '@/shared/lib/format';
import { CheckGlyph } from '../shared/CheckGlyph';
import { LogView } from '../shared/LogView';
import { useStreamedLog } from './use-streamed-log';

export interface JobLogPanelProps {
  job: PipelineJob;
  repoId: string;
  github: boolean;
  busy: boolean;
  stage: string;
  onRerun: () => void;
}

/** The selected job's log, following new lines while it runs. */
export function JobLogPanel({ job, stage, onRerun, repoId, github, busy }: JobLogPanelProps) {
  const { t } = useTranslation('code');
  const running = job.status === 'running';
  const [retry, setRetry] = useState(0);
  const steps = github && running;
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-2 px-6 pb-5"
      aria-label={t('pipelines.logOf', { name: job.name })}
    >
      <div className="flex h-9 shrink-0 items-center gap-2">
        <CheckGlyph status={job.status} size={14} />
        <h3 className="text-sm font-medium text-fg">{job.name}</h3>
        <span className="text-xs text-fg-muted">
          {t(`pipelines.stage.${stage}`, { defaultValue: stage })}
          {job.durationSeconds ? ` · ${formatDuration(job.durationSeconds)}` : ''}
        </span>
        {running && !github ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-warning">
            <Spinner size={12} />
            {t('pipelines.following')}
          </span>
        ) : null}
        <span className="flex-1" />
        <Button
          size="sm"
          variant="secondary"
          icon={<RotateCw strokeWidth={1.75} />}
          disabled={busy || running || job.status === 'queued'}
          onClick={onRerun}
        >
          {t('pipelines.rerunJob')}
        </Button>
      </div>

      {steps ? (
        <div className="space-y-2 overflow-auto text-sm">
          <p className="text-fg-muted">{t('pipelines.afterCompletion')}</p>
          {job.steps?.map((step, i) => (
            <div className="flex items-center gap-2" key={i}>
              <CheckGlyph status={step.status} />
              {step.name}
            </div>
          ))}
        </div>
      ) : job.status === 'queued' ? (
        <p className="text-sm text-fg-muted">{t('pipelines.waiting')}</p>
      ) : (
        <StreamedJob key={retry} repoId={repoId} job={job} retry={() => setRetry((v) => v + 1)} />
      )}
    </section>
  );
}
function StreamedJob({
  repoId,
  job,
  retry,
}: {
  repoId: string;
  job: PipelineJob;
  retry: () => void;
}) {
  const { t } = useTranslation('code');
  const state = useStreamedLog(repoId, job.id);
  const text = state.text || job.log;
  return (
    <>
      {state.failed && (
        <div className="flex items-center gap-2 text-sm text-danger" role="alert">
          {t('load.failed')}
          <Button size="sm" onClick={retry}>
            {t('common:actions.retry')}
          </Button>
        </div>
      )}
      {state.truncated && <p className="text-xs text-fg-muted">{t('pipelines.tail')}</p>}
      {text ? (
        <LogView
          lines={text.split('\n')}
          follow={!state.done}
          className="min-h-40 flex-1"
          label={job.name}
        />
      ) : state.done ? (
        <p className="text-sm text-fg-muted">{t('checks.noLog')}</p>
      ) : (
        <Spinner size={16} />
      )}
    </>
  );
}
