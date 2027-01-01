import { legacyEntityId } from '@/services/legacy/fixture-ids';
import type { ID, Integration } from '@/domain';

/** Query parameters of a link into `/integrations`, e.g. `?integration=github&account=gh-acme`. */
export const DEEP_LINK_PARAMS = { integration: 'integration', account: 'account' } as const;

/** `/integrations` with an integration's detail open and, optionally, one account focused. */
export function integrationHref(integrationId: ID, accountId?: ID): string {
  const params = new URLSearchParams({ [DEEP_LINK_PARAMS.integration]: integrationId });
  if (accountId) params.set(DEEP_LINK_PARAMS.account, accountId);
  return `/integrations?${params.toString()}`;
}

export type DeepLinkTarget =
  { kind: 'drawer'; integrationId: ID; accountId?: ID } | { kind: 'connect'; integrationId: ID };

/**
 * What a deep link opens: the integration's detail with the account focused, the detail alone
 * when that account is gone, or the connect dialog when nothing is connected any more.
 */
export function deepLinkTarget(
  integrations: readonly Integration[],
  integrationId: string | null,
  accountId: string | null,
): DeepLinkTarget | null {
  const integration = integrationId
    ? integrations.find((item) => item.id === integrationId)
    : undefined;
  if (!integration) return null;
  if (integration.accounts.length === 0) return { kind: 'connect', integrationId: integration.id };
  const account = accountId
    ? integration.accounts.find(
        (item) => item.id === accountId || legacyEntityId(item.id) === accountId,
      )
    : undefined;
  return { kind: 'drawer', integrationId: integration.id, accountId: account?.id };
}
