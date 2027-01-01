import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button, Dialog, RadioGroup } from '@/design-system/primitives';
import { useCommand, useQuery, type InputOf } from '@/services';
import { SubscriptionSetup, type SubscriptionInfo } from './SubscriptionSetup';

type Target = Pick<InputOf<'eventSubscriptions.register'>, 'source' | 'accountId' | 'resource'>;
type Registration = InputOf<'eventSubscriptions.register'>['registration'];

export interface SubscriptionDialogProps extends Target {
  /** Name of the service. */
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Services where only the person can make the webhook skip the choice. */
  only?: Registration;
}

/** Sets up the webhook at the service: Koda makes it, or the person pastes it (L18 §5.16). */
export function SubscriptionDialog({
  source,
  accountId,
  resource,
  name,
  open,
  onOpenChange,
  only,
}: SubscriptionDialogProps) {
  const { t } = useTranslation('automations');
  const [choice, setChoice] = useState<Registration>(only ?? 'koda');
  const [made, setMade] = useState<SubscriptionInfo>();
  const { run, state, error } = useCommand('eventSubscriptions.register');
  const list = useQuery('eventSubscriptions.list', { accountId }, { enabled: open });
  // The state moves on with the first delivery; what was told once stays from the answer.
  const live = list.data?.find((row) => row.id === made?.id);
  const start = async () => {
    const answer = await run({ source, accountId, resource, registration: choice });
    if (answer) setMade(answer);
  };
  const close = (next: boolean) => {
    if (!next) setMade(undefined);
    onOpenChange(next);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title={t('subscription.title', { name })}
      description={t('subscription.description')}
      closeLabel={t('common:actions.close')}
      footer={
        made ? (
          <Button variant="primary" onClick={() => close(false)}>
            {t('common:actions.done')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={() => close(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button variant="primary" loading={state === 'pending'} onClick={() => void start()}>
              {t('subscription.start')}
            </Button>
          </>
        )
      }
    >
      {made ? (
        <SubscriptionSetup subscription={{ ...made, ...live }} />
      ) : (
        <div className="flex flex-col gap-3">
          {only ? null : (
            <RadioGroup
              value={choice}
              onValueChange={(next) => setChoice(next as Registration)}
              aria-label={t('subscription.who')}
              options={(['koda', 'manual'] as const).map((value) => ({
                value,
                label: t(`subscription.by.${value}`),
                description: t(`subscription.by.${value}Hint`, { name }),
              }))}
            />
          )}
          <Refusal code={error?.code} canPaste={choice === 'koda'} />
        </div>
      )}
    </Dialog>
  );
}

/** The way on after a refusal. The data layer already said what was refused. */
function Refusal({ code, canPaste }: { code: string | undefined; canPaste: boolean }) {
  const { t } = useTranslation('automations');
  if (!code) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {code === 'automation.no_reachable_address' ? (
        <>
          {t('needs.reachable-address')}{' '}
          <Link to="/settings/automations" className="font-medium underline underline-offset-2">
            {t('needs.openSettings')}
          </Link>
        </>
      ) : canPaste ? (
        t('subscription.tryManual')
      ) : (
        t('subscription.failed')
      )}
    </p>
  );
}
