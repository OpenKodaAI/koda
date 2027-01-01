import { vi } from 'vitest';
import { createEventStore } from '../../db';
import type { Secrets } from '../../secrets';
import { createDomainBus, type FakeClock } from '../../kernel';
import { createIntegrationCatalogue, integrationViews } from '../catalogue';
import { createIntegrationHosts, type HostDelivery, type IntegrationHostDeps } from './index';

export const local = { principal: 'local-desktop', clientId: 'desktop' } as const;
export const signal = new AbortController().signal;
export const manageUrl = 'https://issuer.test/manage';

export async function buildFixture(
  t: Pick<IntegrationHostDeps, 'db' | 'feed' | 'ids'> & { clock: FakeClock; close(): void },
  secrets: Secrets,
) {
  await secrets.api.vaultSetup(
    { method: 'passphrase', passphrase: 'test-only-host-fixture' },
    local.principal,
  );
  const catalogue = createIntegrationCatalogue();
  const hostId = t.ids.next('hst');
  const scope = [t.ids.next('aut')];
  const runId = t.ids.next('run');
  const agentId = t.ids.next('agt');
  const request = { hostId, runId, agentId, tool: 'list' };
  const accountId = t.ids.next('acc');
  const input = { id: 'github', accountId };
  const { conn } = t.db;
  const secret = async (
    ownerId: string,
    value: string,
    kind: 'api-key' | 'oauth-token' | 'oauth-refresh',
  ) =>
    (
      await secrets.api.setSecret(
        {
          ownerId,
          ownerKind: kind === 'api-key' ? 'account' : 'mcp',
          kind,
          label: 'Fixture',
          value,
        },
        'system',
      )
    ).value.ref;
  const ref = await secret(accountId, 'fixture-pat', 'api-key');
  conn
    .prepare(
      "INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,secret_ref,connected_at) VALUES (?,'github','user','Test','@user','token',?,0)",
    )
    .run(accountId, ref);
  conn
    .prepare(
      `insert into integration_connection_details (account_id, method_index, fields_json)
       select id, 0, json_object('token', secret_ref) from integration_accounts`,
    )
    .run();
  const issuer = new Map<string, string>();
  function refresh(key: string) {
    const family = issuer.get(key);
    if (!family) return false;
    issuer.delete(key);
    issuer.set(key + '-new', family);
    return true;
  }
  const client = t.ids.next('oac');
  async function oauth(id = 'gitlab') {
    const resource = id === 'gitlab' ? 'https://gitlab.com' : 'https://mcp.linear.app/mcp';
    const grant = t.ids.next('ogr');
    issuer.set('desktop', 'desktop');
    const access = await secret(grant, 'desktop-access', 'oauth-token');
    const token = await secret(grant, 'desktop', 'oauth-refresh');
    const expires = t.clock.now() + 7200000;
    t.db.write(() => {
      conn
        .prepare(
          "INSERT INTO mcp_oauth_clients(id,issuer,method,client_id,redirect_uris_json,created_at) VALUES (?,'https://issuer.test','preregistered','public','[]',0)",
        )
        .run(client);
      conn
        .prepare(
          "INSERT INTO mcp_oauth_grants(id,integration_account_id,client_id,resource,issuer,access_token_ref,refresh_token_ref,token_type,expires_at,status,updated_at) VALUES (?,?,?,?,'https://issuer.test',?,?,'Bearer',?,'valid',0)",
        )
        .run(grant, accountId, client, resource, access, token, expires);
      conn
        .prepare(
          'UPDATE integration_accounts SET integration_id=?,auth_method=?,secret_ref=null,grant_id=?,client_id=?,expires_at=?',
        )
        .run(id, id === 'gitlab' ? 'device' : 'oauth-mcp', grant, client, expires);
    });
    return { id, accountId, hostId };
  }
  /** The separate API credential, as the person enters it or replaces it. */
  async function apiKey(value: string) {
    const at = await secret(accountId + ':api', value, 'api-key');
    conn.prepare("update integration_accounts set api_secret_ref = ?, api_scopes = 'read'").run(at);
    return at;
  }
  const state = {
    online: true,
    lost: false,
    ack: true,
    manual: false,
    granted: true,
    installed: true,
    identity: 'user',
  };
  const delivered: HostDelivery[] = [];
  const removed = vi.fn();
  const uses = vi.fn<NonNullable<NonNullable<IntegrationHostDeps['link']>['uses']>>(
    () => scope.length > 0,
  );
  let i = 0;
  const deps: IntegrationHostDeps = {
    ...t,
    domainBus: createDomainBus(),
    events: createEventStore(t),
    secrets,
    catalogue,
    random: (n) => Buffer.alloc(n, ++i),
    view(id) {
      return integrationViews(catalogue, new Map()).find((row) => row.id === id)!;
    },
    context: (id) => {
      const row = conn
        .prepare('select secret_ref, grant_id from integration_accounts where id = ?')
        .get(id) as { secret_ref: `secret://${string}`; grant_id: string | null };
      const token = row.grant_id ? 'desktop-access' : secrets.store.resolve(row.secret_ref);
      return Promise.resolve({ fields: { token }, token });
    },
    runAccess: () => state.granted,
    headers: async () => new Headers({ authorization: 'Bearer desktop-access' }),
    link: {
      inspect: (host) =>
        state.installed
          ? {
              ...{ hostId: host, encrypted: true, online: state.online },
              ...{ installed: scope.length > 0, scope },
              vault: state.lost ? 'host_key_mismatch' : 'ready',
            }
          : undefined,
      uses,
      async send(_host, payload) {
        delivered.push(payload);
        return { ok: state.ack };
      },
      queueDelete: removed,
    },
    authorization: {
      policy: () => ({
        revocation: state.manual ? 'manual' : 'endpoint',
        manageUrl,
        tokenUrl: 'https://issuer.test/token',
      }),
      async start(_target, _caller, accept) {
        const refreshToken = 'host-' + ++i;
        issuer.set(refreshToken, refreshToken);
        await accept(
          {
            externalId: state.identity,
            clientId: 'public',
            issuer: 'https://issuer.test',
            resource: 'https://gitlab.com',
            refreshToken,
            accessExpiresAt: t.clock.now() + 3600000,
          },
          signal,
        );
        return { flowId: 'flow_host' };
      },
      async revoke({ refreshToken }) {
        for (const [key, family] of issuer) if (family === refreshToken) issuer.delete(key);
        return true;
      },
    },
  };
  const hosts = createIntegrationHosts(deps);
  async function challenge() {
    const result = await hosts.setAllowOnHosts({ ...input, allow: true }, local);
    if (!('challenge' in result.value)) throw new Error('missing challenge');
    return result.value;
  }
  const allow = async () =>
    hosts.setAllowOnHosts(
      { ...input, allow: true, challenge: (await challenge()).challenge },
      local,
    );
  /** An automation of this host names the account now. */
  async function installed(to: string = hostId) {
    const named = hosts.lending.describe(input.id, accountId, to)?.credentials ?? [];
    hosts.settle(to, new Set(named.map((entry) => entry.ref)));
    await hosts.reconnect(to, signal);
  }
  return {
    t,
    hosts,
    installed,
    input,
    hostId,
    accountId,
    conn,
    deps,
    request,
    challenge,
    allow,
    delivered,
    state,
    oauth,
    apiKey,
    issuer,
    refresh,
    removed,
    uses,
    close() {
      secrets.close();
      t.close();
    },
  };
}
