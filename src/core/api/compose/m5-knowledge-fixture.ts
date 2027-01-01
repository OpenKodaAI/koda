import { vi, onTestFinished } from 'vitest';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import {
  createIntegrationAccounts,
  createIntegrationCatalogue,
  createIntegrationPolicy,
  createNativeConnectors,
  type IntegrationAccountDeps,
} from '../../integrations';
import { KodaError } from '../../kernel';
import type { McpPort } from '../../mcp';
import type { ConnectionTransport } from '../../provider-net';
import * as compose from './knowledge';
import { desktopFixture } from './m4-fixture';
import type { Kernel } from './types';

const desktop = desktopFixture(() => startVisionProvider());
export const local = { principal: 'local-desktop', clientId: 'desk' } as const;
export async function knowledgeDesktop() {
  const catalogue = createIntegrationCatalogue();
  const callInternal = vi.fn<McpPort['callInternal']>();
  const send = vi.fn<ConnectionTransport['send']>();
  const probeApi = vi.fn<Parameters<typeof createIntegrationPolicy>[0]['probeApi']>();
  const test = vi.fn<IntegrationAccountDeps['mcp']['test']>(async () => {
    throw new KodaError('mcp.auth_required');
  });
  const notify = vi.fn<IntegrationAccountDeps['notify']>();
  const build = compose.buildKnowledge;
  function adapters(k: Kernel, d: Parameters<typeof build>[1]) {
    const { secrets } = d;
    const transport = { send };
    const native = createNativeConnectors({ catalogue, clock: k.clock, transport });
    const policy = createIntegrationPolicy({
      ...k,
      catalogue,
      bus: k.domainBus,
      view: vi.fn(),
      secrets: secrets.store,
      probeApi,
      untrusted: (text) => text,
      signing: {
        unlocked: () => true,
        prepare: vi.fn(),
        effective: vi.fn(),
        macOf: vi.fn(),
        narrowLocked: vi.fn(),
        remove: async (_keys, _actor, commit) => k.db.write(commit),
      },
    });
    const accounts = createIntegrationAccounts({
      ...k,
      catalogue,
      native,
      secrets,
      notify,
      policy,
      net: { send, checkOAuth: vi.fn() },
      cliToken: vi.fn(),
      blobs: d.storage.blobs,
      media: { fetchImage: vi.fn() },
      revokeHost: vi.fn(),
      onAccountRemoving: vi.fn(),
      mcp: { stage: vi.fn(), test, stop: vi.fn() },
      auth: {
        authorizeAccount: vi.fn(),
        provideAuthClient: vi.fn(),
        stageDevice: vi.fn(),
        pendingHeaders: vi.fn(),
        authFlow: vi.fn(),
        cancelAuth: vi.fn(),
        adopt: vi.fn(),
        discard: vi.fn(),
        headers: vi.fn(),
        refresh: vi.fn(),
        revoke: vi.fn(),
        detach: vi.fn(),
        revokeOnly: vi.fn(),
      },
    });
    return { k, secrets, accounts, native, policy, mcp: { callInternal }, catalogue, transport };
  }
  let state!: ReturnType<typeof adapters>;
  const hook = vi.spyOn(compose, 'buildKnowledge').mockImplementation((k, d, e) => {
    state = adapters(k, d);
    return build(k, { ...d, integrations: state }, e);
  });
  onTestFinished(() => hook.mockRestore());
  const t = await desktop();
  onTestFinished(async () => {
    state.native.close();
    await state.accounts.close();
  });
  const { agent } = await t.chat();
  function add(id = 'notion', tools: string[] = ['notion-search', 'notion-fetch']) {
    const accountId = state.k.ids.next('acc');
    const server = state.k.ids.next('mcp');
    const hash = 'a'.repeat(64);
    t.db
      .prepare(
        "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values(?,?,?,'Ada','ada','oauth-mcp',0)",
      )
      .run(accountId, id, accountId);
    t.db
      .prepare(
        "insert into integration_connection_details(account_id,method_index,fields_json) values(?,0,'{}')",
      )
      .run(accountId);
    t.db
      .prepare(
        "insert into mcp_servers(id,name,transport,origin,integration_account_id,url,enabled,config_hash,consented_hash,created_at,updated_at) values(?,?,'http','integration',?,?,1,?,?,0,0)",
      )
      .run(
        server,
        server.toLowerCase(),
        accountId,
        catalogue.get(id).mcp?.url ?? 'https://fixture.invalid',
        hash,
        hash,
      );
    for (const name of tools) {
      t.db
        .prepare(
          `insert into mcp_tools(server_id,name,exposed_name,input_schema_json,annotations_json,def_hash,approved_hash,state,risk_json,seen_at) values(?,?,?,'{}','{"readOnlyHint":true}',?,?,'approved','[]',0)`,
        )
        .run(server, name, name, hash, hash);
    }
    return accountId;
  }
  async function tokenForm(brand: 'github' | 'notion' | 'gitlab' | 'bitbucket') {
    const { api } = state.secrets;
    const {
      value: { requestId },
    } = await api.createForm(
      {
        purposeKey: brand === 'notion' ? 'integrations.apiCredential' : 'integrations.connect',
        target: { kind: 'integration-connect', id: brand },
        fields: [
          { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
          ...(brand === 'bitbucket'
            ? [
                {
                  name: 'email',
                  label: 'Email',
                  kind: 'secret' as const,
                  required: true,
                  secretKind: 'api-key' as const,
                },
              ]
            : []),
        ],
      },
      'local-desktop',
    );
    const synthetic = state.k.ids.ulid();
    await api.submitForm(
      {
        requestId,
        values: {
          token: synthetic,
          ...(brand === 'bitbucket' ? { email: 'forge@example.invalid' } : {}),
        },
      },
      'local-desktop',
    );
    return { requestId, synthetic };
  }
  return {
    tokenForm,
    t,
    agentId: agent.id,
    k: t.client.knowledge,
    state,
    add,
    send,
    callInternal,
    probeApi,
    notify,
  };
}
