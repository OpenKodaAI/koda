import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useAllowOnHosts } from './use-allow-on-hosts';

/** The same right as in the details of the account, where another dialog needs it. */
export function AllowOnHosts({
  id,
  accountId,
  label,
}: {
  id: string;
  accountId: string;
  /** Whose account it is, for a screen reader. */
  label: string;
}) {
  const { t } = useTranslation('integrations');
  const { allow, question } = useAllowOnHosts(id, accountId);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button
        size="sm"
        loading={asking}
        aria-label={`${t('core.allow')} · ${label}`}
        onClick={() => {
          setAsking(true);
          void allow(true).finally(() => setAsking(false));
        }}
      >
        {t('core.allow')}
      </Button>
      {question}
    </>
  );
}
