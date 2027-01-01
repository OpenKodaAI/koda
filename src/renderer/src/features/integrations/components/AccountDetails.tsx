import { useTranslation } from 'react-i18next';
import { useQuery } from '@/services/data/hooks';
import type { CatalogueItem, AccountView } from '@/services/integrations';
import { KODA_TARGET } from '@/services/target';
import { translateMessage } from '@/shared/i18n/translate-message';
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
    <div className="flex flex-col gap-2 pb-3 pl-12 text-sm text-fg-muted empty:hidden">
      <PostgresStatus postgres={account.postgres} />
      {account.statusReason ? <p>{translateMessage(account.statusReason)}</p> : null}
      {account.site || account.region ? (
        <p>{[account.site, account.region].filter(Boolean).join(' · ')}</p>
      ) : null}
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
