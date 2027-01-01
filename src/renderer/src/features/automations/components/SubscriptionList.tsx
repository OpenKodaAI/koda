import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { Button, ConfirmDialog, Dialog, Skeleton } from '@/design-system/primitives';
import { runCommand, useQuery, type EventSubscription } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { SubscriptionSetup, SubscriptionStateBadge } from './SubscriptionSetup';

/** Every webhook that services send events to, with its state and "Remove" (L18 §9). */
export function SubscriptionList() {
  const { t } = useTranslation('automations');
  const { data, status, refetch } = useQuery('eventSubscriptions.list', {});
  const [removing, setRemoving] = useState<EventSubscription>();
  const [shown, setShown] = useState<EventSubscription['id']>();
  const open = data?.find((row) => row.id === shown);
  if (status === 'loading') return <Skeleton className="my-3 h-8 w-full" />;
  if (status !== 'ready' || !data)
    return (
      <div role="alert" className="flex items-center gap-2 py-3 text-sm text-fg-secondary">
        {t('subscription.loadFailed')}
        <Button size="sm" variant="secondary" onClick={() => void refetch()}>
          {t('common:actions.retry')}
        </Button>
      </div>
    );
  if (data.length === 0)
    return <p className="py-3 text-sm text-fg-muted">{t('subscription.none')}</p>;
  return (
    <>
      <ul aria-label={t('subscription.listLabel')} className="flex flex-col divide-y divide-line">
        {data.map((row) => (
          <li key={row.id} className="flex items-center gap-3 py-3">
            <BrandIcon brand={row.source} label={null} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-sm">
                {brandLabel(row.source)} · <span className="font-mono text-xs">{row.resource}</span>
              </span>
              <span className="text-xs text-fg-muted">
                {row.lastError
                  ? translateMessage({ key: row.lastError })
                  : t('subscription.usedBy', {
                      count: row.usedBy.automationIds.length + row.usedBy.taskLinkIds.length,
                    })}
              </span>
            </div>
            <SubscriptionStateBadge state={row.state} />
            <Button size="sm" variant="ghost" onClick={() => setShown(row.id)}>
              {t('subscription.show')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRemoving(row)}>
              {t('common:actions.remove')}
            </Button>
          </li>
        ))}
      </ul>
      <Dialog
        open={open !== undefined}
        onOpenChange={(next) => !next && setShown(undefined)}
        title={open ? brandLabel(open.source) : ''}
        closeLabel={t('common:actions.close')}
      >
        {open ? <SubscriptionSetup subscription={open} /> : null}
      </Dialog>
      <ConfirmDialog
        open={removing !== undefined}
        onOpenChange={(next) => !next && setRemoving(undefined)}
        title={t('subscription.removeTitle')}
        description={t(
          removing?.registration === 'manual'
            ? 'subscription.removeManual'
            : 'subscription.removeKoda',
        )}
        confirmLabel={t('common:actions.remove')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={async () => {
          if (removing)
            await runCommand('eventSubscriptions.remove', { id: removing.id }).catch(
              () => undefined,
            );
        }}
      />
    </>
  );
}
