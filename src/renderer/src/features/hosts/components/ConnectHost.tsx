import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useConnection } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { useRemoteHost } from '../hooks/use-hosts';
import { connectHost } from '../lib/questions';

/** Connects a host that is away, and says why when it stays away. Nothing for one that is there. */
export function ConnectHost({ id }: { id: string }) {
  const { t } = useTranslation('hosts');
  const { capabilities } = useConnection();
  const host = useRemoteHost(id);
  const [pending, setPending] = useState(false);
  const [ended, setEnded] = useState<string>();
  if (!host || host.status === 'online' || capabilities?.has('hosts.connect') === false)
    return null;
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        loading={pending}
        aria-label={t('connectOf', { name: host.name })}
        onClick={async () => {
          setPending(true);
          setEnded(await connectHost(id));
          setPending(false);
        }}
      >
        {t('connect')}
      </Button>
      {ended ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage({ key: ended })}
        </p>
      ) : null}
    </div>
  );
}
