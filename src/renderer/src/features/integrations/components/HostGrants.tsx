import { useTranslation } from 'react-i18next';
import type { AccountView, IntegrationHostGrant } from '@/services/integrations';
import { KODA_TARGET } from '@/services/target';
import { Button, Switch } from '@/design-system/primitives';
import { HostName } from '@/features/hosts';
import { changeIntegration } from '../lib/commands';
import { httpsLink } from '../lib/connection';
import { useIntegrations } from '../store';
import { useAllowOnHosts } from './use-allow-on-hosts';

export type OwedGrant = IntegrationHostGrant & { accountLabel: string; integrationId: string };
interface Props {
  id: string;
  account?: AccountView;
  owed?: OwedGrant[];
}
function hasHostSetting(account?: AccountView) {
  return (
    KODA_TARGET !== 'pwa' &&
    account &&
    (!account.expiresAt || account.apiCredentialSet) &&
    !['cli', 'none'].includes(account.method)
  );
}

export function HostGrants({ id, account, owed }: Props) {
  const { t } = useTranslation('integrations');
  const grants = account?.grantsOnHosts ?? owed ?? [];
  const openConnect = useIntegrations((state) => state.openConnect);
  const local = KODA_TARGET !== 'pwa';
  const localOnly = id === 'postgres';
  const { allow, question } = useAllowOnHosts(id, account?.id);
  const offer = hasHostSetting(account);
  const canAuthorize = local && !localOnly;
  if (!offer && !grants.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium">{t('core.hosts')}</h4>
      {offer && account ? (
        <label className="flex items-center justify-between gap-3">
          <span className="flex flex-col gap-1">
            {t('core.allow')}
            {localOnly ? (
              <span className="text-xs text-fg-muted">{t('database.local')}</span>
            ) : null}
            {account.expiresAt ? (
              <span className="text-xs text-fg-muted">{t('core.onlyEvents')}</span>
            ) : null}
          </span>
          <Switch
            size="sm"
            checked={account.allowOnHosts}
            disabled={localOnly && !account.allowOnHosts}
            onCheckedChange={(next) => (next && localOnly ? undefined : void allow(next))}
          />
        </label>
      ) : null}
      {grants.map((grant) => {
        const url = httpsLink(grant.revokeUrl);
        const label = 'accountLabel' in grant ? String(grant.accountLabel) : undefined;
        return (
          <div key={grant.id} className="flex flex-wrap items-center gap-2">
            <span className="break-all">
              {label} <HostName id={grant.hostId} />
              {grant.credential === 'api' ? ` · ${t('core.events')}` : null} ·{' '}
              {t(`core.status.${grant.status}`)}
            </span>
            {canAuthorize && account && grant.status === 'needs_reauthorize' ? (
              <Button
                size="sm"
                onClick={async () => {
                  const flow = await changeIntegration('integrations.authorizeHost', {
                    id,
                    accountId: account.id,
                    hostId: grant.hostId,
                  });
                  if (flow)
                    openConnect(id, { kind: 'reconnect', accountId: account.id }, flow.flowId);
                }}
              >
                {t('core.authorize')}
              </Button>
            ) : null}
            {local && account && grant.status !== 'revoked' && grant.status !== 'revoke_owed' ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void changeIntegration('integrations.revokeHostGrant', {
                    id,
                    accountId: account.id,
                    grantId: grant.id,
                  })
                }
              >
                {t('core.revoke')}
              </Button>
            ) : null}
            {local && grant.status === 'revoke_owed' && url ? (
              <>
                <Button asChild size="sm">
                  <a href={url.href} target="_blank" rel="noreferrer">
                    {t('core.manual')}
                  </a>
                </Button>
                <Button
                  size="sm"
                  onClick={() =>
                    void changeIntegration('integrations.confirmHostGrantRevoked', {
                      grantId: grant.id,
                    })
                  }
                >
                  {t('core.revoked')}
                </Button>
              </>
            ) : null}
          </div>
        );
      })}
      {question}
    </div>
  );
}
