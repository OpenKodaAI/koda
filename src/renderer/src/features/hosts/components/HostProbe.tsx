import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Timestamp } from '@/design-system/primitives';
import { errorCode, runCommand, useDataLayer, type HostDetailView } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/** When Koda last looked at what is on a host, and looks again: a person may just have installed Git. */
export function HostProbe({ host }: { host: HostDetailView }) {
  const { t } = useTranslation('hosts');
  const { target } = useDataLayer();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const at = host.capabilities?.probedAt;
  if (!at) return null;
  const look = async () => {
    setPending(true);
    setError(undefined);
    await runCommand(
      'hosts.probe',
      { id: host.id as `hst_${string}` },
      { failNotice: false },
    ).catch((cause: unknown) => setError(errorCode(cause) ?? 'core.internal'));
    setPending(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
      <span>
        {t('probe.at')} <Timestamp date={at} />
      </span>
      {target === 'pwa' ? null : (
        <Button
          size="sm"
          variant="ghost"
          disabled={host.linkState !== 'online'}
          loading={pending}
          onClick={() => void look()}
        >
          {t('probe.again')}
        </Button>
      )}
      {error ? (
        <p role="alert" className="text-danger">
          {translateMessage({ key: error })}
        </p>
      ) : null}
    </div>
  );
}
