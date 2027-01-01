import { useTranslation } from 'react-i18next';
import { StatusDot, type StatusTone } from '@/design-system/primitives';
import type { RemoteStatus } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

const TONES: Record<RemoteStatus['state'], StatusTone> = {
  off: 'neutral',
  starting: 'warning',
  listening: 'success',
  stopping: 'warning',
  error: 'danger',
};

/** Whether devices can connect now, at which address, and what is wrong. */
export function RemoteState({ status }: { status: RemoteStatus }) {
  const { t } = useTranslation('remote');
  const busy = status.state === 'starting' || status.state === 'stopping';
  const lost = status.state === 'listening' && status.reach === 'relay' && status.relay;
  return (
    <div className="flex flex-col gap-1.5">
      <p role="status" className="flex items-center gap-2 text-xs text-fg-secondary">
        <StatusDot
          tone={lost && lost.state !== 'attached' ? 'warning' : TONES[status.state]}
          pulse={busy}
        />
        {t(`state.${status.state}`)}
        {status.state === 'listening'
          ? ` · ${t('connections', { count: status.connections })}`
          : null}
      </p>
      {lost && lost.state !== 'attached' ? (
        <p className="text-xs text-warning">{t(`relayState.${lost.state}`)}</p>
      ) : null}
      {status.urls.length > 0 ? (
        <ul aria-label={t('addresses')} className="flex flex-col gap-0.5">
          {status.urls.map((url) => (
            <li key={url} className="font-mono text-xs break-all text-fg-secondary">
              {url}
            </li>
          ))}
        </ul>
      ) : null}
      {status.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(status.error)}
        </p>
      ) : null}
    </div>
  );
}
