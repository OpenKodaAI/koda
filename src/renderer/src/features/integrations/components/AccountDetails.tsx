import { useTranslation } from 'react-i18next';
import { useQuery } from '@/services/data/hooks';
import type { CatalogueItem, AccountView } from '@/services/integrations';
import { KODA_TARGET } from '@/services/target';
import { Button } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { changeIntegration } from '../lib/commands';
import { httpsLink } from '../lib/connection';
import { EventKeyForm } from './EventKeyForm';
import { PostgresStatus } from './PostgresStatus';
import { HostGrants } from './HostGrants';

interface Props {
  integration: CatalogueItem;
  account: AccountView;
}
export function AccountDetails({ integration, account }: Props) {
  const { t } = useTranslation('integrations');
  const { id } = integration;
  const { data } = useQuery('integrations.get', { id });
  const guide = httpsLink(data?.methods.find((method) => method.type === 'token')?.guideUrl);
  const eventKey =
    account.apiCredentialSet ||
    integration.kind === 'remote-mcp' ||
    integration.kind === 'local-mcp';
  return (
    <div className="flex flex-col gap-2 pb-3 text-xs text-fg-secondary">
      <PostgresStatus postgres={account.postgres} />
      {account.statusReason ? <p>{translateMessage(account.statusReason)}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {account.site} {account.region}
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void changeIntegration('integrations.checkAccount', { id, accountId: account.id })
          }
        >
          {t('core.check')}
        </Button>
      </div>
      {account.uncoveredTools?.length ? (
        <p>
          {t('core.uncovered')} · {account.uncoveredTools.join(', ')}
        </p>
      ) : null}
      {eventKey && KODA_TARGET !== 'pwa' ? (
        <EventKeyForm id={id} account={account} guide={guide} />
      ) : null}
      <HostGrants id={id} account={account} />
    </div>
  );
}
