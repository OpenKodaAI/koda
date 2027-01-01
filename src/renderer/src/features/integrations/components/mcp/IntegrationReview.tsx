import { useTranslation } from 'react-i18next';
import { useIntegrationViews, useMcpServers } from '@/services/integrations';
import { McpQueryState } from './McpQueryState';
import { ServerReview } from './ServerReview';

export function IntegrationReview({ integrationId }: { integrationId: string }) {
  const { t } = useTranslation('integrations');
  const catalogue = useIntegrationViews();
  const inventory = useMcpServers();
  if (catalogue.status !== 'ready') return <McpQueryState query={catalogue} />;
  if (inventory.status !== 'ready') return <McpQueryState query={inventory} />;
  if (inventory.hasMore) return <p role="status">{t('loading')}</p>;
  const integration = catalogue.data?.find((item) => item.id === integrationId);
  const servers = inventory.data.filter((server) =>
    integration?.accounts.some((account) => account.id === server.accountId),
  );
  if (!servers.length) return <p>{t('mcpManage.noServers')}</p>;
  return (
    <div className="divide-y divide-line">
      {servers.map((server) => (
        <ServerReview key={server.id} id={server.id} managed accountId={server.accountId} />
      ))}
    </div>
  );
}
