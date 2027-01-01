import { useEffect, useMemo, useState } from 'react';
import type { IntegrationView } from '@koda/contracts/entities/integrations';
import type { McpServerView } from '@koda/contracts/entities/mcp';
import type { McpServer } from '@/domain';
import { useDataLayer, useQuery, usePagedQuery } from './data/hooks';
import { queryKey } from './data/keys';
import { legacyEntityId } from './legacy/fixture-ids';

export type CatalogueItem = Omit<IntegrationView, 'agentIds' | 'accounts'> & {
  agentIds: string[];
  accounts: AccountView[];
};
export type AccountView = Omit<IntegrationView['accounts'][number], 'agentIds'> & {
  agentIds: string[];
};

export function toCatalogueItem(row: IntegrationView): CatalogueItem {
  return {
    ...row,
    agentIds: row.agentIds.map(legacyEntityId),
    accounts: row.accounts.map((account) => ({
      ...account,
      agentIds: account.agentIds.map(legacyEntityId),
    })),
  };
}
const catalogue = (rows: IntegrationView[]) => rows.map(toCatalogueItem);

export function useIntegrationViews() {
  return useQuery('integrations.list', {}, { select: catalogue });
}

/** Git profile editors send the canonical account id back to the Core. */
export function useGitIntegrations() {
  const query = useIntegrationViews();
  const data = useMemo(
    () =>
      query.data?.map((item) => ({
        ...item,
        accounts: item.accounts.map((account) => ({
          ...account,
          avatarUrl: account.avatarBlobId ? 'koda-blob://' + account.avatarBlobId : undefined,
        })),
      })),
    [query.data],
  );
  return { ...query, data };
}

function serverView(server: McpServerView) {
  const {
    id,
    name,
    endpoint,
    transport,
    tools,
    toolCount,
    enabled,
    attention,
    scope,
    origin,
    accountId,
    sandboxed,
    status,
    error,
  } = server;
  return {
    id,
    name,
    endpoint,
    transport,
    tools,
    toolCount,
    enabled,
    attention,
    scope,
    origin,
    accountId,
    sandboxed,
    // The row of a server carries its place in what a person said yes to.
    ...(server.consentSummary?.host ? { hostId: server.consentSummary.host } : {}),
    starting: status === 'starting',
    status: status === 'starting' ? ('stopped' as const) : status,
    errorRef: error,
  } satisfies McpServer &
    Partial<
      Pick<McpServerView, 'enabled' | 'attention' | 'scope' | 'origin' | 'accountId' | 'sandboxed'>
    > & {
      hostId?: string;
      starting: boolean;
      errorRef?: McpServerView['error'];
    };
}

export function useMcpEditQuery(id: string) {
  const { cache } = useDataLayer();
  const query = useQuery('mcp.getServer', { id });
  // A new form must not bind to the prior value shown during refresh. Once open,
  // it keeps its inputs when a status change invalidates the same query.
  const [opened, setOpened] = useState(false);
  if (!opened && query.status === 'ready') {
    if (query.refetching || cache.peek(queryKey('mcp.getServer', { id }))?.stale)
      return { ...query, status: 'loading' as const, data: undefined };
    setOpened(true);
  }
  return query;
}

export function useMcpServers() {
  const { items, status, error, hasMore, refetching, fetchNext, refetch } = usePagedQuery(
    'mcp.listServers',
    { limit: 100 },
  );
  useEffect(() => {
    if (status === 'ready' && hasMore && !refetching && !error) void fetchNext();
  }, [status, hasMore, refetching, error, fetchNext, items]);
  const data = useMemo(() => items.map(serverView), [items]);
  return { status: error ? ('error' as const) : status, data, error, refetch, hasMore };
}

export type {
  IntegrationGrantView,
  IntegrationHostGrant,
  IntegrationActivityView,
  ConnectMethod,
  ConnectMode,
  ConnectionOptions,
  IntegrationAccountView,
} from '@koda/contracts/entities/integrations';
export type { IntegrationConnectEvent } from '@koda/contracts/entities/connection-flows';
export type { McpServerView } from '@koda/contracts/entities/mcp';
export { KodaError, toKodaError, type MessageRef } from '@koda/contracts/errors';
