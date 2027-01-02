import { useTranslation } from 'react-i18next';
import { Progress } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import type { LocalModel } from '../lib/use-local-model';

/** How far the speech model has come, or why it stopped. */
export function LocalModelProgress({ local }: { local: LocalModel }) {
  const { t } = useTranslation('voice');
  const { model, progress } = local;
  if (model?.state === 'downloading')
    return (
      <div className="flex flex-col gap-1.5">
        <Progress value={progress} aria-label={t('model.download')} />
        <p className="text-xs text-fg-muted tabular-nums">
          {t('model.progress', {
            received: formatBytes(model.received),
            total: formatBytes(model.bytes),
          })}
        </p>
      </div>
    );
  const reason = model?.state === 'failed' ? (model.problem ?? 'network') : undefined;
  if (!reason && !local.failed) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {t(reason ? `model.problem.${reason}` : 'model.commandFailed')}
    </p>
  );
}
