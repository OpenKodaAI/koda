import { isId } from '@koda/contracts/ids';
import type {
  ConnectMethod,
  IntegrationView,
  IntegrationGrantView,
  IntegrationActivityView,
  IntegrationAccountView,
} from '@koda/contracts/entities/integrations';
import { summarizeAccounts } from '../../../domain/integration-summary';
import { integrations } from '../../../mocks/integrations';
import { fixtureId, fail } from '../kernel';

import type { connectionChoices } from '@koda/contracts/integration-fields';
declare const __KODA_MOCK_CONNECTIONS__: ReturnType<typeof connectionChoices>;
const bundled = new Map(__KODA_MOCK_CONNECTIONS__.map((row) => [row.id, row]));
export function metadata(id: string) {
  return bundled.get(id) ?? fail('integrations.not_found');
}
/** Entries that are connected before the milestone of their row, as `READY_CONNECTORS` of the Core. */
const READY: ReadonlySet<string> = new Set(['discord', 'telegram', 'webhook', 'whatsapp']);

export type Entry = {
  view: IntegrationView;
  grants: IntegrationGrantView[];
  methods: ConnectMethod[];
  activity: IntegrationActivityView[];
};
export function seedCatalogue(demo: boolean) {
  const entries = new Map<string, Entry>();
  const rows: typeof integrations = [
    ...integrations,
    {
      id: 'microsoft',
      brand: 'microsoft',
      name: 'Microsoft',
      category: 'productivity',
      description: 'OneDrive and SharePoint',
      accounts: [],
      scopes: [],
      status: 'available',
      agentIds: [],
    },
  ];
  for (const row of rows) {
    const { id, name, brand, category, description } = row;
    const { kind, auth, regions, multiAccount, delivery: stage } = metadata(id);
    const delivery = stage === 'm5' ? 'M5' : stage === 'm6' ? 'M6' : 'M7';
    const available = delivery !== 'M7' || READY.has(id);
    const accounts: IntegrationAccountView[] = !demo
      ? []
      : row.accounts.map((a) => ({
          id: fixtureId('acc', a.id),
          name: a.name,
          handle: a.handle,
          status: a.status,
          connectedAt: a.connectedAt,
          isDefault: a.isDefault,
          agentIds: a.agentIds.map((slug) => fixtureId('agt', slug)),
          method: auth.find((t) => t.type !== 'cli')?.type ?? 'none',
          allowOnHosts: false,
          apiCredentialSet: false,
          apiScopes: [],
        }));
    const summary = summarizeAccounts(accounts);
    const view: IntegrationView = {
      id,
      name,
      brand,
      category,
      description,
      ...summary,
      agentIds: summary.agentIds.filter((id) => isId('agt', id)),
      kind,
      delivery,
      available,
      verification: 'unverified',
      multiAccount,
      ...(regions ? { regions: regions.map(({ id, label }) => ({ id, label })) } : {}),
      scopes: structuredClone(row.scopes),
      recommended: row.recommended,
    };
    const first = view.accounts[0];
    const activity: IntegrationActivityView[] = first
      ? (row.activity ?? []).map((a) => ({
          id: fixtureId('iac', a.id),
          accountId: first.id,
          integrationId: id,
          agentId: fixtureId('agt', a.agentId),
          action: { key: 'agent.activity.tool', params: { tool: a.action } },
          at: a.at,
          result: a.result,
        }))
      : [];
    entries.set(id, {
      view,
      activity,
      methods: auth.map(({ missingClient, ...method }) => ({
        ...method,
        available: available && !missingClient,
        ...(!available
          ? { reason: { key: 'integrations.delivery_pending' } }
          : missingClient
            ? { reason: { key: 'integrations.registration_missing' } }
            : {}),
      })),
      grants: view.agentIds.map((agentId) => ({
        agentId,
        access: 'read',
        askFirst: true,
        replyInPlace: false,
      })),
    });
  }
  return entries;
}
export function account(entry: Entry, id: string) {
  return (
    entry.view.accounts.find((item) => item.id === id) ?? fail('integrations.account_not_found')
  );
}
