import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Field } from '@/design-system/primitives';
import { ON_THIS_COMPUTER, runCommand, useCommand, type OutputOf } from '@/services';
import { useDates } from '@/shared/preferences';
import { CopyField } from './CopyField';
import { SecretField } from './SecretField';
import { VendorSecret } from './SenderSecret';

type Registered = OutputOf<'eventSubscriptions.register'>['value'];
/** A row of the list has no `events`, `secretId` or `needsSecret`: those come once, on register. */
export type SubscriptionInfo = Omit<Registered, 'events' | 'secretId' | 'needsSecret'> &
  Partial<Pick<Registered, 'events' | 'secretId' | 'needsSecret'>>;

const tone = { pending: 'neutral', verified: 'success', failing: 'danger' } as const;

export function SubscriptionStateBadge({ state }: Pick<SubscriptionInfo, 'state'>) {
  const { t } = useTranslation('automations');
  return <Badge tone={tone[state]}>{t(`subscription.state.${state}`)}</Badge>;
}

/** What a person pastes at the service, and the check that a delivery arrived (L18 §5.16). */
export function SubscriptionSetup({ subscription }: { subscription: SubscriptionInfo }) {
  const { t } = useTranslation('automations');
  const id = useId();
  const dates = useDates();
  const verify = useCommand('eventSubscriptions.verify');
  const { url, events, secretId, needsSecret, registration, state, lastDeliveryAt } = subscription;
  const manual = registration === 'manual';
  // Meta asks for a token of its own; it is the last part of the address (R4305).
  const verifyToken = subscription.source === 'whatsapp' ? url?.split('/').at(-1) : undefined;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-secondary">
        {t(manual ? 'subscription.pasteThis' : 'subscription.koda')}
      </p>
      {url === null ? (
        <p role="status" className="text-sm text-warning">
          {t('subscription.noAddress')}
        </p>
      ) : manual ? (
        <CopyField id={`${id}-url`} label={t('subscription.url')} value={url} />
      ) : null}
      {verifyToken ? (
        <CopyField
          id={`${id}-token`}
          label={t('subscription.verifyToken')}
          value={verifyToken}
          hint={t('subscription.verifyTokenHint')}
        />
      ) : null}
      {manual && events?.length ? (
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('subscription.events')}</span>
          <ul className="flex flex-wrap gap-1.5">
            {events.map((name) => (
              <li key={name} className="rounded-sm bg-inset px-1.5 py-0.5 font-mono text-xs">
                {name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {secretId && ON_THIS_COMPUTER ? (
        <Field label={t('form.secret')} hint={t('form.secretHint')} htmlFor={`${id}-secret`}>
          <SecretField
            id={`${id}-secret`}
            reveal={async () => (await runCommand('secrets.reveal', { id: secretId })).value}
          />
        </Field>
      ) : null}
      {needsSecret ? (
        <VendorSecret
          ownerId={subscription.id}
          claim={(secretFormId) =>
            runCommand('eventSubscriptions.setSecret', { id: subscription.id, secretFormId })
          }
        />
      ) : null}
      {lastDeliveryAt ? (
        <p className="text-xs text-fg-muted">
          {t('subscription.lastDelivery', { date: dates.dateTime(lastDeliveryAt) })}
        </p>
      ) : null}
      {state === 'verified' ? null : (
        <div className="flex flex-col items-start gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            loading={verify.state === 'pending'}
            onClick={() => void verify.run({ id: subscription.id })}
          >
            {t('subscription.verify')}
          </Button>
          <p role="status" className="text-xs text-fg-muted">
            {t(verify.state === 'pending' ? 'subscription.waiting' : 'subscription.verifyHint')}
          </p>
        </div>
      )}
    </div>
  );
}
