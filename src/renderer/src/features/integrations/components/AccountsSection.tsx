import type {
  CatalogueItem as Integration,
  AccountView as IntegrationAccount,
} from '@/services/integrations';
import { changeIntegration, setMembers } from '../lib/commands';
import { GithubNotice } from './GithubNotice';
import { AccountDetails } from './AccountDetails';
import { Fragment } from 'react';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent, ID } from '@/domain';
import { Button, ConfirmDialog, toast } from '@/design-system/primitives';
import { changedList } from '@/shared/lib/edits';
import { useIntegrations } from '../store';
import { AccountAgentsDialog } from './AccountAgentsDialog';
import { AccountRow } from './AccountRow';
import { DrawerSection } from './DrawerSection';

export interface AccountsSectionProps {
  integration: Integration;
  agents: Agent[];
  /** Account a deep link pointed at: highlighted while the drawer stays open. */
  highlightedId?: ID | null;
}

/** Every signed-in account with its actions, and "Add account". */
export function AccountsSection({ integration, agents, highlightedId }: AccountsSectionProps) {
  const { t } = useTranslation('integrations');
  const openConnect = useIntegrations((state) => state.openConnect);

  const [agentsFor, setAgentsFor] = useState<IntegrationAccount | null>(null);
  const [removing, setRemoving] = useState<IntegrationAccount | null>(null);

  const disconnect = async (account: IntegrationAccount) => {
    const last = integration.accounts.length === 1;
    if (
      !(await changeIntegration('integrations.disconnectAccount', {
        id: integration.id,
        accountId: account.id,
      }))
    )
      return;

    toast({
      title: last
        ? t('toast.disconnected', { name: integration.name })
        : t('toast.accountRemoved', { account: account.handle }),
    });
  };

  return (
    <DrawerSection title={t('accounts.title')}>
      <ul className="flex flex-col divide-y divide-line">
        {integration.accounts.map((account) => (
          <Fragment key={account.id}>
            <AccountRow
              integration={integration}
              account={account}
              agents={agents}
              highlighted={account.id === highlightedId}
              onReconnect={() =>
                openConnect(integration.id, { kind: 'reconnect', accountId: account.id })
              }
              onSetDefault={async () => {
                if (
                  !(await changeIntegration('integrations.setDefaultAccount', {
                    id: integration.id,
                    accountId: account.id,
                  }))
                )
                  return;
                toast({ title: t('toast.defaultSet', { account: account.handle }) });
              }}
              onChooseAgents={() => setAgentsFor(account)}
              onDisconnect={() => setRemoving(account)}
            />
            <li>
              <AccountDetails integration={integration} account={account} />
            </li>
          </Fragment>
        ))}
      </ul>
      {integration.multiAccount && integration.available && integration.accounts.length < 10 ? (
        <Button
          size="sm"
          variant="ghost"
          icon={<Plus strokeWidth={1.75} />}
          className="self-start"
          onClick={() => openConnect(integration.id, { kind: 'add' })}
        >
          {t('accounts.add')}
        </Button>
      ) : null}
      <AccountAgentsDialog
        account={agentsFor}
        agents={agents}
        onClose={() => setAgentsFor(null)}
        onSave={async (agentIds: ID[]) => {
          if (!agentsFor) return;
          // An agent that lost the account in another window does not get it back (R5448).
          const { agentIds: opened, id } = agentsFor;
          const newest = integration.accounts.find((account) => account.id === id)?.agentIds;
          const picked = changedList(opened, agentIds, newest ?? opened);
          if (await setMembers(integration.id, id, picked)) setAgentsFor(null);
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t('accounts.disconnectTitle', { account: removing?.handle ?? '' })}
        description={
          <>
            {t('accounts.disconnectDescription')}{' '}
            {integration.id === 'github' ? <GithubNotice /> : null}
          </>
        }
        confirmLabel={t('common:actions.disconnect')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={() => {
          if (removing) return disconnect(removing);
        }}
      />
    </DrawerSection>
  );
}
