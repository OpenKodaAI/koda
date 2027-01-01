import { useReducer } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@/design-system/primitives';
import { LogView } from '@/features/code';
import { useStream } from '@/services';
import { applyJobFrame, emptyJobLog, jobLines, type ShellJob } from './job-log';

/** What a job wrote, followed while it runs. */
export function JobOutput({ job }: { job: ShellJob }) {
  const { t } = useTranslation('chat');
  const [log, apply] = useReducer(applyJobFrame, emptyJobLog);
  useStream('shellJobs.output', { jobId: job.id }, apply);
  const lines = jobLines(log.text);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {log.failed ? (
        <p role="alert" className="text-sm text-danger">
          {t('jobs.outputFailed')}
        </p>
      ) : null}
      {log.clipped ? <p className="text-xs text-fg-muted">{t('jobs.clipped')}</p> : null}
      {lines.length > 0 ? (
        <LogView
          lines={lines}
          follow={!log.done}
          label={t('jobs.outputOf', { command: job.command })}
          className="max-h-[60vh] min-h-40"
        />
      ) : log.done || job.status !== 'running' ? (
        <p className="text-sm text-fg-muted">{log.failed ? null : t('jobs.noOutput')}</p>
      ) : (
        <p className="flex items-center gap-2 text-sm text-fg-muted">
          <Spinner size={14} />
          {t('jobs.waiting')}
        </p>
      )}
    </div>
  );
}
