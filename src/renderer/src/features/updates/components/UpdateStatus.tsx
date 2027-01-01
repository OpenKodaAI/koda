import { CircleCheck, CircleX, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Progress } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { formatBytes } from '@/shared/lib/format';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useUpdates, type UpdateState } from '../lib/store';

const ICON = 'mt-px size-3.5 shrink-0';

/** What the updater does now, in words (L26 §5.10, L29 §9). */
export function UpdateStatus({ version }: { version: string }) {
  const { t, i18n } = useTranslation('updates');
  const { update, waiting } = useUpdates();
  if (!update) return null;
  const ready = update.state === 'ready' ? update.version : undefined;
  const line = {
    off: () => t('status.off'),
    idle: () => t('status.idle'),
    checking: () => t('status.checking'),
    'up-to-date': () => t('status.current', { version }),
    available: (at: Extract<UpdateState, { state: 'available' }>) =>
      at.sizeBytes === undefined
        ? t('status.available', { version: at.version })
        : t('status.availableSize', {
            ...{ version: at.version, size: formatBytes(at.sizeBytes, i18n.language) },
          }),
    downloading: (at: Extract<UpdateState, { state: 'downloading' }>) =>
      t('status.downloading', { version: at.version, pct: at.pct }),
    ready: () => t(waiting === ready ? 'status.waiting' : 'status.ready', { version: ready }),
    error: (at: Extract<UpdateState, { state: 'error' }>) => failure(at.error.code),
  }[update.state] as (at: UpdateState) => string;
  const failure = (code: string) => {
    if (code === 'update.network') return t('status.checkFailed');
    if (code === 'update.verify_failed') return t('status.verifyFailed');
    return update.state === 'error' ? translateMessage(update.error.message) : '';
  };
  const notes = update.state === 'off' ? undefined : update;
  return (
    <div className="flex flex-col gap-1.5 text-xs text-fg-muted">
      <p role="status" className="flex items-start gap-1.5">
        {update.state === 'up-to-date' ? (
          <CircleCheck strokeWidth={1.75} aria-hidden className={`${ICON} text-success`} />
        ) : update.state === 'error' ? (
          <CircleX strokeWidth={1.75} aria-hidden className={`${ICON} text-danger`} />
        ) : null}
        <span>{line(update)}</span>
      </p>
      {update.state === 'downloading' ? (
        <Progress
          size="sm"
          value={update.pct / 100}
          aria-label={t('status.downloading', { version: update.version, pct: update.pct })}
          className="max-w-60"
        />
      ) : null}
      {notes?.stale ? <Note text={t('status.stale')} /> : null}
      {notes?.rolledBack ? (
        <Note text={t('status.rolledBack', { version: notes.rolledBack })} />
      ) : null}
      {update.state === 'available' && update.mode === 'notify' ? <FirstStart /> : null}
    </div>
  );
}

function Note({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-1.5">
      <Info strokeWidth={1.75} aria-hidden className={`${ICON} text-warning`} />
      <span>{text}</span>
    </p>
  );
}

/** What the system asks at the first start of a copy that nobody signed (L29 §5.4). */
function FirstStart() {
  const { t } = useTranslation('updates');
  const { data } = useQuery('app.about', {});
  if (!data || !('signingTrack' in data) || data.signingTrack === 'signed') return null;
  const system = (['darwin', 'win32'] as const).find((name) => data.os.startsWith(name));
  return system ? <Note text={t(`firstStart.${system}`)} /> : null;
}
