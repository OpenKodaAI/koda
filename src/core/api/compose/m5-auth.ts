import { randomBytes } from 'node:crypto';
import { expireAccountGrant, type IntegrationCataloguePort } from '../../integrations';
import { KodaError } from '../../kernel';
import { createMcpAuthorization, type LaunchManager, type McpAuthorizationDeps } from '../../mcp';
import { createConnectionTransport, listenOAuth, type OAuthTransport } from '../../provider-net';
import type { Secrets } from '../../secrets';
import type { CorePorts, Kernel } from './types';

type AuthKernel = Pick<
  Kernel,
  'db' | 'clock' | 'events' | 'feed' | 'ids' | 'domainBus' | 'logger' | 'overrides'
> & {
  ports: Pick<CorePorts, 'network'>;
};
interface AuthDeps {
  secrets: Secrets;
  launcher(): Pick<LaunchManager, 'oauthServer' | 'confirmOAuthOrigin'>;
  catalogue: IntegrationCataloguePort;
  signIn?: McpAuthorizationDeps['signIn'];
  suppliedSecret?: McpAuthorizationDeps['suppliedSecret'];
  accountDraft: NonNullable<McpAuthorizationDeps['accountDraft']>;
}

function isolatedTransport(fixture?: OAuthTransport, registries = false): OAuthTransport {
  return {
    async checkOAuth(url, policy, signal) {
      if (!fixture) throw new KodaError('net.unreachable');
      return fixture.checkOAuth(url, policy, signal);
    },
    async send(request, policy) {
      const kept = (policy.kind === 'registry' && !registries) || policy.kind === 'runtime';
      if (!fixture || kept) throw new KodaError('net.unreachable');
      return fixture.send(request, policy);
    },
  };
}

function authority(
  { db }: AuthKernel,
  deps: AuthDeps,
): Pick<McpAuthorizationDeps, 'oauthServer' | 'confirmOAuthOrigin' | 'accountDraft'> {
  function reviewed(id: string) {
    if (
      db.conn
        .prepare('SELECT 1 FROM mcp_servers WHERE id=? AND integration_account_id IS NOT NULL')
        .get(id)
    )
      throw new KodaError('rpc.forbidden');
    return deps.launcher();
  }
  return {
    async oauthServer(id) {
      return reviewed(id).oauthServer(id);
    },
    async confirmOAuthOrigin(id, hash, origin) {
      return reviewed(id).confirmOAuthOrigin(id, hash, origin);
    },
    async accountDraft(input, caller) {
      const entry = deps.catalogue.get(input.integrationId);
      const target = await deps.accountDraft(input, caller);
      if (!('accountId' in target.owner) || target.entry?.id !== entry.id)
        throw new KodaError('rpc.forbidden');
      const { accountId } = target.owner;
      const current = db.conn
        .prepare('SELECT integration_id FROM integration_accounts WHERE id=?')
        .pluck()
        .get(accountId);
      if (input.accountId !== undefined && (input.accountId !== accountId || current !== entry.id))
        throw new KodaError('rpc.forbidden');
      if (current !== undefined && current !== entry.id) throw new KodaError('rpc.forbidden');
      return { ...target, entry };
    },
  };
}

export function buildMcpAuth(k: AuthKernel, deps: AuthDeps) {
  const { db, clock, events, feed, ids, logger } = k;
  const fixture = __KODA_TEST_HOOKS__ ? k.overrides.connections : undefined;
  const network = k.ports.network;
  const live = __KODA_TEST_HOOKS__
    ? undefined
    : createConnectionTransport({
        clock,
        proxy: network?.proxy,
        resolver: network?.resolver,
      });
  const transport = live ?? isolatedTransport(fixture?.transport, fixture?.registries);
  const auth = createMcpAuthorization({
    db,
    clock,
    events,
    feed,
    ids,
    logger,
    expireAccount: (tx, accountId, grantId) => expireAccountGrant(k, tx, accountId, grantId),
    secrets: deps.secrets,
    net: transport,
    listen: fixture?.listen ?? listenOAuth,
    random: randomBytes,
    testCimdUrl: fixture?.testCimdUrl,
    async openExternal(url) {
      if (!__KODA_TEST_HOOKS__) return deps.secrets.openExternal(url, 'server');
      if (!fixture?.openExternal) throw new KodaError('core.no_host');
      return fixture.openExternal(url, 'server');
    },
    ...(deps.signIn ? { signIn: deps.signIn } : {}),
    ...(deps.suppliedSecret ? { suppliedSecret: deps.suppliedSecret } : {}),
    ...authority(k, deps),
  });
  return {
    auth,
    transport,
    async close() {
      try {
        await auth.close();
      } finally {
        live?.close();
      }
    },
  };
}
