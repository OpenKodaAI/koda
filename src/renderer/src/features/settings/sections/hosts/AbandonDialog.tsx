import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Skeleton } from '@/design-system/primitives';
import { LastSync } from '@/features/hosts';
import { useCommand, useQuery, type OutputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { Away, OwedFacts } from './OwedFacts';

type Left = OutputOf<'hosts.abandon'>['value'];

/**
 * Gives up a host that nobody reaches. Before it says what is there, and after it says what only
 * the person can still end (L24b §5.23).
 */
export function AbandonDialog({
  id,
  name,
  onClose,
}: {
  id: string;
  name: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('hosts');
  const hostId = id as `hst_${string}`;
  const all = useQuery('hosts.owed', { id: hostId }).data?.[0];
  const abandon = useCommand('hosts.abandon');
  const [left, setLeft] = useState<Left>();
  const confirm = async () => setLeft(await abandon.run({ id: hostId, confirm: true }));
  const failed = left?.revoked.filter(({ ok }) => !ok).length ?? 0;
  return (
    <Dialog
      open
      onOpenChange={onClose}
      busy={abandon.state === 'pending'}
      title={t(left ? 'owed.doneTitle' : 'owed.abandonTitle', { name })}
      description={left ? undefined : t('owed.abandonText', { name })}
      closeLabel={t('common:actions.close')}
      footer={
        left ? (
          <Button variant="primary" onClick={onClose}>
            {t('common:actions.close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="danger"
              loading={abandon.state === 'pending'}
              onClick={() => void confirm()}
            >
              {t('owed.confirm')}
            </Button>
          </>
        )
      }
    >
      {left ? (
        <div role="status" className="flex flex-col gap-2 text-sm text-fg-secondary">
          <p>{t(left.manual.length > 0 ? 'owed.manual' : 'owed.nothingLeft')}</p>
          {left.manual.length > 0 ? (
            <ul className="flex list-disc flex-col gap-1 pl-4 text-xs">
              {left.manual.map(({ ref, rotateUrl }) => (
                <li key={ref}>
                  <span className="font-mono break-all">{ref}</span>
                  <Away url={rotateUrl} label={t('owed.change')} />
                </li>
              ))}
            </ul>
          ) : null}
          {failed > 0 ? <p>{t('owed.notRevoked', { count: failed })}</p> : null}
        </div>
      ) : all ? (
        <>
          <OwedFacts owed={all} />
          <LastSync at={all.lastSyncAt} lost />
        </>
      ) : (
        <Skeleton lines={3} />
      )}
      {abandon.error ? (
        <p role="alert" className="text-xs text-danger">
          {translateMessage(abandon.error.messageRef)}
        </p>
      ) : null}
    </Dialog>
  );
}
