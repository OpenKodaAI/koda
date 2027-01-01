import { useTranslation } from 'react-i18next';
import { Button, StatusDot } from '@/design-system/primitives';
import { useCommand } from '@/services';
import { clockNow } from '@/shared/live';
import { useDates } from '@/shared/preferences';
import type { ShellJob } from './job-log';

export interface JobRowProps {
  job: ShellJob;
  onOpen: () => void;
}

/** One background job: its command, how it stands, and Stop while it runs. */
export function JobRow({ job, onOpen }: JobRowProps) {
  const { t } = useTranslation('chat');
  const dates = useDates();
  const kill = useCommand('shellJobs.kill');
  const { command } = job;
  const running = job.status === 'running';
  const failed = job.status === 'exited' && job.exitCode !== 0;
  const ended = job.endedAt ? dates.relative(job.endedAt, clockNow()) : '';
  const state = running
    ? t('jobs.running', { since: dates.time(job.startedAt), until: dates.time(job.expiresAt) })
    : job.status === 'exited' && job.exitCode !== null
      ? t(failed ? 'jobs.failed' : 'jobs.done', { code: job.exitCode, when: ended })
      : t(`jobs.state.${job.status}`, { when: ended });
  return (
    <li className="flex items-center gap-2.5 rounded-md px-2 py-1.5">
      <StatusDot tone={running ? 'info' : failed ? 'danger' : 'neutral'} pulse={running} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-xs text-fg" title={command}>
          {command}
        </span>
        <span className="text-xs text-fg-muted tabular">{state.trim()}</span>
        {kill.error ? (
          <span role="alert" className="text-xs text-danger">
            {t('jobs.stopFailed')}
          </span>
        ) : null}
      </span>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('jobs.outputOf', { command })}
        onClick={onOpen}
      >
        {t('jobs.output')}
      </Button>
      {running ? (
        <Button
          size="sm"
          variant="secondary"
          aria-label={t('jobs.stopName', { command })}
          loading={kill.state === 'pending'}
          onClick={() => void kill.run({ jobId: job.id })}
        >
          {t('jobs.stop')}
        </Button>
      ) : null}
    </li>
  );
}
