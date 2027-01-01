import type { IntegrationAccount } from '@koda/contracts';

export function accountSummaryFixture(sharedAgent: string, otherAgent: string) {
  const oldest: IntegrationAccount = {
    id: 'acc_01J0000000000000000000000A',
    name: 'West',
    handle: '@west',
    status: 'connected',
    connectedAt: '2026-01-01T00:00:00.000Z',
    agentIds: [sharedAgent, otherAgent].sort(),
    isDefault: false,
  };
  const expired: IntegrationAccount = {
    id: 'acc_01J0000000000000000000000C',
    name: 'Archive',
    handle: '@archive',
    status: 'expired',
    connectedAt: '2026-01-15T00:00:00.000Z',
    agentIds: [],
    isDefault: false,
  };
  const primary: IntegrationAccount = {
    id: 'acc_01J0000000000000000000000B',
    name: 'East',
    handle: '@east',
    status: 'connected',
    connectedAt: '2026-02-01T00:00:00.000Z',
    agentIds: [sharedAgent],
    isDefault: true,
  };
  return {
    accounts: [expired, oldest, primary],
    expected: {
      accounts: [primary, oldest, expired],
      status: 'needs-attention',
      account: 'East · @east',
      agentIds: [sharedAgent, otherAgent],
      connectedAt: oldest.connectedAt,
    },
  };
}
