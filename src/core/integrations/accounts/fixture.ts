import { vi } from 'vitest';
import { f, caller } from '../../../../test/fixtures/mcp-oauth/harness';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { IntegrationConnectEvent } from '@koda/contracts/entities/connection-flows';
import { createDomainBus } from '../../kernel';
import { createIntegrationCatalogue } from '../catalogue';
import {
  createIntegrationAccounts,
  type IntegrationAccountDeps,
  type AccountManager,
} from './index';

export const who = { externalId: '77', name: 'Ada', handle: 'ada' };
export function fixture() {
  const catalogue = createIntegrationCatalogue({ cliAvailable: async () => true });
  const identity = vi.fn<IntegrationAccountDeps['native']['identity']>(async () => who);
  const revoke = vi.fn<IntegrationAccountDeps['native']['revoke']>(async () => 'revoked');
  const notify = vi.fn<IntegrationAccountDeps['notify']>();
  const stage = vi.fn<IntegrationAccountDeps['mcp']['stage']>(async () => ({
    tools: [],
    commit: vi.fn(),
    close: async () => {},
  }));
  const deps: IntegrationAccountDeps = {
    ...f.deps,
    domainBus: createDomainBus(),
    catalogue,
    notify,
    media: { fetchImage: async () => ({ status: 'blocked', host: 'fixture.invalid' }) },
    blobs: { put: vi.fn(), removeRef: vi.fn() },
    auth: { ...f.auth, detach: vi.fn(), revokeOnly: async () => true },
    cliToken: async () => 'fixture-cli-credential',
    native: { identity, test: async () => {}, revoke },
    mcp: { stage, test: async () => {}, stop: async () => {} },
    policy: {
      grants: () => [],
      scopeEnabled: () => true,
      requestedScopes: () => [],
      removeAccount: async (_id, _acc, _actor, commit) => f.t.db.write(commit),
    },
    revokeHost: async () => false,
    onAccountRemoving: () => {},
  };
  const accounts = createIntegrationAccounts(deps);
  return { accounts, deps, stage, identity, revoke, notify };
}
export async function form(
  value = 'fixture-token-alpha',
  id = 'github',
  purposeKey = 'integrations.connect',
) {
  const api = f.deps.secrets.api;
  const {
    value: { requestId },
  } = await api.createForm(
    {
      purposeKey,
      target: { kind: 'integration-connect', id },
      fields: [
        { name: 'token', label: 'token', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
    },
    caller.principal,
  );
  await api.submitForm({ requestId, value }, caller.principal);
  return requestId;
}
export async function readFlow(
  accounts: AccountManager,
  flowId: string,
  until?: IntegrationConnectEvent['state'],
  client: ConnectionCaller = caller,
) {
  const events: IntegrationConnectEvent[] = [];
  for await (const frame of await accounts.connectFlow({ flowId }, client)) {
    if (frame.type !== 'items') continue;
    events.push(...frame.items);
    if (until && events.some((e) => e.state === until)) break;
  }
  return events.at(-1);
}
export async function run(
  accounts: AccountManager,
  input: KodaInputs['integrations']['startConnect'],
) {
  const {
    value: { flowId },
  } = await accounts.startConnect(input, caller);
  return readFlow(accounts, flowId);
}
export async function token(accounts: AccountManager, value?: string, accountId?: string) {
  return run(accounts, {
    id: 'github',
    method: 'token',
    mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'add' },
    input: { secretFormId: await form(value) },
  });
}
export async function add(accounts: AccountManager) {
  const result = await token(accounts);
  if (result?.state !== 'completed') throw new Error(JSON.stringify(result));
  return result.accountId;
}
