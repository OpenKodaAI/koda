import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Badge, Button } from '@/design-system/primitives';
import { SubscriptionDialog } from '@/features/automations';
import type { AccountView } from '@/services/integrations';
import type { OutputOf } from '@/services/procedures';

type Bridge = OutputOf<'bridge.pairings'>;

const tone = {
  off: 'neutral',
  connecting: 'neutral',
  online: 'success',
  conflict: 'danger',
  'no-address': 'warning',
  failed: 'danger',
} as const;

interface Props {
  vendor: string;
  account: AccountView;
  bridge: Bridge;
}

/** What the connection last saw, with the way out of a state that needs the person (R4301). */
export function BridgeState({ vendor, account, bridge }: Props) {
  const { t } = useTranslation('integrations');
  const { state } = bridge;
  const why = state === 'off' && account.agentIds.length === 0 ? 'noAgent' : state;
  return (
    <div className="flex flex-col gap-2">
      <Badge tone={tone[state]} dot className="self-start">
        {t(`bridge.state.${state}`)}
      </Badge>
      {state === 'online' || state === 'connecting' ? null : (
        <p role="status" className="text-fg-secondary">
          {t(`bridge.wayOut.${why}`)}
        </p>
      )}
      {vendor === 'telegram' && bridge.readsGroupMessages === false ? (
        <p className="text-xs text-fg-muted">{t('bridge.privacyMode')}</p>
      ) : null}
      {vendor === 'whatsapp' ? <WhatsappAddress account={account} state={state} /> : null}
    </div>
  );
}

/** Without an address WhatsApp only sends. There are three ways to get one (§5.14). */
function WhatsappAddress({ account, state }: { account: AccountView; state: Bridge['state'] }) {
  const { t } = useTranslation('integrations');
  const [open, setOpen] = useState(false);
  return (
    <>
      {state === 'no-address' ? (
        <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-fg-secondary">
          <li>
            {t('bridge.address.tunnel')}{' '}
            <Link to="/settings/automations" className="underline underline-offset-2">
              {t('bridge.address.settings')}
            </Link>
          </li>
          <li>{t('bridge.address.relay')}</li>
          <li>{t('bridge.address.host')}</li>
        </ul>
      ) : null}
      <Button size="sm" variant="secondary" className="self-start" onClick={() => setOpen(true)}>
        {t('bridge.address.setUp')}
      </Button>
      {open ? (
        <SubscriptionDialog
          open
          only="manual"
          onOpenChange={setOpen}
          name="WhatsApp"
          source="whatsapp"
          accountId={account.id}
          resource="messages"
        />
      ) : null}
    </>
  );
}
