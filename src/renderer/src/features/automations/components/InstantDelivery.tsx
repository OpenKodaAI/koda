import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useQuery, type InputOf } from '@/services';
import { SubscriptionDialog } from './SubscriptionDialog';
import { SubscriptionStateBadge } from './SubscriptionSetup';

export interface InstantDeliveryProps {
  source: string;
  name: string;
  accountId: string;
  /** What the trigger watches, each with its own webhook at the service. */
  watched: { resource: string; label: string }[];
}

/** "Receive instantly": one webhook for each thing that the trigger watches (L18 §9). */
export function InstantDelivery({ source, name, accountId, watched }: InstantDeliveryProps) {
  const { t } = useTranslation('automations');
  const [open, setOpen] = useState<string>();
  const account = accountId as InputOf<'eventSubscriptions.register'>['accountId'];
  const { data, status, refetch } = useQuery('eventSubscriptions.list', { accountId: account });
  if (status === 'loading' || watched.length === 0) return null;
  if (!data)
    return (
      <div role="alert" className="flex items-center gap-2 text-sm text-fg-secondary">
        {t('subscription.loadFailed')}
        <Button size="sm" variant="secondary" onClick={() => void refetch()}>
          {t('common:actions.retry')}
        </Button>
      </div>
    );
  return (
    <ul className="flex flex-col gap-2" aria-label={t('subscription.listLabel')}>
      {watched.map(({ resource, label }) => {
        const row = data.find((item) => item.resource === resource);
        return (
          <li key={resource} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate text-fg-secondary">{label}</span>
            {row ? (
              <SubscriptionStateBadge state={row.state} />
            ) : (
              <Button size="sm" variant="secondary" onClick={() => setOpen(resource)}>
                {t('subscription.receive')}
              </Button>
            )}
          </li>
        );
      })}
      {open === undefined ? null : (
        <SubscriptionDialog
          open
          onOpenChange={() => setOpen(undefined)}
          source={source as InputOf<'eventSubscriptions.register'>['source']}
          accountId={account}
          resource={open}
          name={name}
        />
      )}
    </ul>
  );
}
