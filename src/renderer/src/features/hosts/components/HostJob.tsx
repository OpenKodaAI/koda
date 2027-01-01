import { useTranslation } from 'react-i18next';
import { Progress } from '@/design-system/primitives';
import { useStream, type HostJobProgress } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

interface HostJobProps {
  jobId: string;
  said: HostJobProgress | undefined;
  hear: (said: HostJobProgress) => void;
  /** What is true once it ended well. */
  done: string;
}

/** What the job is at. When it failed, the step and the reason stay. */
export function HostJob({ jobId, said, hear, done }: HostJobProps) {
  const { t, i18n } = useTranslation('hosts');
  useStream('hosts.job', { jobId: jobId as `job_${string}` }, (frame) => {
    const last = frame.type === 'items' ? frame.items.at(-1) : undefined;
    if (last) hear(last as HostJobProgress);
  });
  if (!said) return null;
  const known = i18n.exists(`core.steps.${said.step}`, { ns: 'hosts' });
  const step = known ? t(`core.steps.${said.step}`) : said.step;
  if (said.error) {
    // The reasons of an installation say more than its error, which is the same for all of them.
    const reason = `core.reasons.${String(said.error.params?.['reason'])}`;
    return (
      <p role="alert" className="text-xs text-danger">
        {t('core.failedAt', { step })}{' '}
        {i18n.exists(reason, { ns: 'hosts' })
          ? t(reason as never)
          : translateMessage({ ...said.error, key: said.error.code })}
      </p>
    );
  }
  if (said.done)
    return (
      <p role="status" className="text-xs text-fg-secondary">
        {done}
      </p>
    );
  return (
    <div className="flex w-full max-w-80 flex-col gap-1">
      <p role="status" className="text-xs text-fg-secondary">
        {step}
      </p>
      {said.pct === null ? null : <Progress aria-label={step} value={said.pct / 100} />}
    </div>
  );
}
