import type { ID, Integration, IntegrationAccount } from '@/domain';

import { summarizeAccounts } from '@/domain/integration-summary';

export function summarize(integration: Integration): Integration {
  return { ...integration, ...summarizeAccounts(integration.accounts) };
}

const update = (
  integration: Integration,
  change: (accounts: IntegrationAccount[]) => IntegrationAccount[],
) => summarize({ ...integration, accounts: change(integration.accounts) });

/** Adds an account. The first one becomes the default; `isDefault` on a later one takes over. */
export function addAccount(integration: Integration, account: IntegrationAccount): Integration {
  const first = integration.accounts.length === 0;
  const isDefault = first || account.isDefault;
  return update(integration, (accounts) => [
    ...accounts.map((item) => (isDefault ? { ...item, isDefault: false } : item)),
    { ...account, isDefault },
  ]);
}

/** Removes an account; if it was the default, the next healthy account takes over. */
export function removeAccount(integration: Integration, accountId: ID): Integration {
  return update(integration, (accounts) => accounts.filter((account) => account.id !== accountId));
}

export function setDefaultAccount(integration: Integration, accountId: ID): Integration {
  if (!integration.accounts.some((account) => account.id === accountId)) return integration;
  return update(integration, (accounts) =>
    accounts.map((account) => ({ ...account, isDefault: account.id === accountId })),
  );
}

/** A fresh sign-in for an expired or failing account. */
export function reconnectAccount(
  integration: Integration,
  accountId: ID,
  now = new Date().toISOString(),
): Integration {
  return update(integration, (accounts) =>
    accounts.map((account) =>
      account.id === accountId ? { ...account, status: 'connected', connectedAt: now } : account,
    ),
  );
}

/** Which agents may act through one account. */
export function setAccountAgents(
  integration: Integration,
  accountId: ID,
  agentIds: ID[],
): Integration {
  return update(integration, (accounts) =>
    accounts.map((account) =>
      account.id === accountId ? { ...account, agentIds: [...new Set(agentIds)] } : account,
    ),
  );
}

/** Takes an agent off every account (access set to Off). */
export function revokeAgent(integration: Integration, agentId: ID): Integration {
  return update(integration, (accounts) =>
    accounts.map((account) => ({
      ...account,
      agentIds: account.agentIds.filter((id) => id !== agentId),
    })),
  );
}

/** Lets an agent use the integration: through the default account unless it already has one. */
export function grantAgent(integration: Integration, agentId: ID): Integration {
  if (integration.agentIds.includes(agentId)) return integration;
  return update(integration, (accounts) =>
    accounts.map((account) =>
      account.isDefault ? { ...account, agentIds: [...account.agentIds, agentId] } : account,
    ),
  );
}

/** The single action a catalog row shows. */
export type RowAction =
  | { kind: 'connect' }
  | { kind: 'reconnect'; accountId: ID }
  | { kind: 'connected'; accounts: number };

export function rowAction(integration: Integration): RowAction {
  const broken = integration.accounts.find((account) => account.status !== 'connected');
  if (broken) return { kind: 'reconnect', accountId: broken.id };
  if (integration.accounts.length === 0) return { kind: 'connect' };
  return { kind: 'connected', accounts: integration.accounts.length };
}
