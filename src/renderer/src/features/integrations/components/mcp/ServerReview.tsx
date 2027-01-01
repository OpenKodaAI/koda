import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Button } from '@/design-system/primitives';
import { useQuery, type OutputOf } from '@/services';
import { integrationHref } from '../../lib/deep-link';
import { isManaged, useServerOwner } from '../../lib/managed';
import { McpQueryState } from './McpQueryState';
import { McpTools } from './McpTools';
import { McpReview } from './McpReview';

interface Props {
  id: string;
  managed?: boolean;
  onManage?: () => void;
  accountId?: string;
}

export function ServerReview({ id, managed, accountId, onManage }: Props) {
  const details = useQuery('mcp.getServer', { id });
  const server = details.data;
  if (details.status !== 'ready' || !server?.config || server.id !== id)
    return <McpQueryState query={details} />;
  if (!managed && !isManaged(server)) return <McpReview id={id} />;
  if (!server.accountId || (accountId && accountId !== server.accountId))
    return <McpQueryState query={details} />;
  return <AccountReview server={server} onManage={onManage} />;
}

function AccountReview({
  server,
  onManage,
}: {
  server: OutputOf<'mcp.getServer'>;
  onManage?: () => void;
}) {
  const { t } = useTranslation('integrations');
  const { owner, query } = useServerOwner(server.accountId);
  if (query.status !== 'ready') return <McpQueryState query={query} />;
  if (!owner)
    return (
      <div role="alert">
        {t('mcpManage.missingAccount')}{' '}
        <Button size="sm" onClick={() => void query.refetch()}>
          {t('common:actions.retry')}
        </Button>
      </div>
    );
  const { integration, account } = owner;
  const needsAccount = server.attention === 'consent' || server.attention === 'auth';
  return (
    <section className="flex flex-col gap-3 py-3 text-sm">
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium wrap-anywhere">
          {integration.name} · {account.handle}
        </h3>
        <span className="text-fg-muted">
          {t(
            account.status === 'connected'
              ? 'status.connected'
              : 'accounts.status.' + account.status,
          )}
        </span>
        <Button asChild size="sm" className="ml-auto">
          <Link onClick={onManage} to={integrationHref(integration.id, account.id)}>
            {t('mcpManage.manageAccount')}
          </Link>
        </Button>
      </header>
      {needsAccount && <p className="text-warning">{t('mcpManage.restoreAccount')}</p>}
      <strong className="wrap-anywhere">{server.name}</strong>
      <AccountTools id={server.id} readOnly={server.attention === 'consent'} />
    </section>
  );
}

function AccountTools({ id, readOnly }: { id: string; readOnly: boolean }) {
  const list = useQuery('mcp.listTools', { serverId: id });
  if (list.status !== 'ready' || !list.data) return <McpQueryState query={list} />;
  return <McpTools id={id} list={list.data} preview={readOnly} refresh={list.refetch} />;
}
