import { providerCredentialHandlers } from './providers-credentials';
import { registerProviderAgent } from '../runtimes/acp';
import { command, drop, sameName } from './providers-shared';
import { KodaError } from '@koda/contracts/errors';
import type { ProviderBrand } from '@koda/contracts/entities/provider';
import { BRANDS, catalogApiBrand } from '@koda/contracts/providers/brands';
import { fail, result, str } from '../kernel';
import { LIMITS, limitReached, pinnedAgents, reresolveDefaults, unpin } from '../providers-ops';
import { assertKeyAllowed, checkBaseUrl } from '../provider-urls';
import { catalogueEntries } from '../providers-seed';
import type { MockConnection, MockProviders } from '../providers-state';
import type { MockContext, MockHandlers } from './types';

/**
 * `providers.*` connections and credentials (L04 §3, §5.1, §5.2, §5.12) on the mock Core. Keys
 * arrive only as `secretFormId` (the Secure Form of `handlers/secrets.ts`); views carry `masked`.
 */

function addConnection(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const kind = str(input, 'kind');
  if (kind === 'acp') return registerProviderAgent(input, ctx);
  if (providers.connections.length >= LIMITS.connections) limitReached('connections');
  const name = str(input, 'name').trim();
  if (providers.connections.some((row) => sameName(row.name, name))) fail('provider.name_taken');
  const brand = (
    kind === 'catalog'
      ? str(input, 'brand')
      : typeof input.brand === 'string'
        ? input.brand
        : 'custom'
  ) as ProviderBrand;
  if (!Object.hasOwn(BRANDS, brand) || (kind === 'catalog' && !catalogApiBrand(brand)))
    fail('rpc.invalid_input', 'brand');
  const baseUrl = input.baseUrl === undefined ? null : checkBaseUrl(input.baseUrl);
  if (kind !== 'catalog' && baseUrl === null) fail('provider.invalid_url', 'baseUrl');
  const connection: MockConnection = {
    id: ctx.kernel.newId('prv'),
    brand,
    name,
    baseUrl,
    enabled: true,
    removable: true,
    maxInFlight: 4,
    maxConcurrentRuns: null,
    defaultCredentialId: null,
    modelsSyncedAt: null,
    usage: [],
  };
  providers.connections.push(connection);
  return result(providers.providerView(connection), providers.touch(connection.id));
}

function updateConnection(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const connection = providers.connection(input.id);
  if (typeof input.name === 'string') {
    const name = input.name.trim();
    if (providers.connections.some((row) => row !== connection && sameName(row.name, name)))
      fail('provider.name_taken');
    connection.name = name;
  }
  if (input.baseUrl !== undefined) moveBaseUrl(providers, connection, input.baseUrl);
  if (typeof input.enabled === 'boolean') connection.enabled = input.enabled;
  if (typeof input.maxInFlight === 'number') connection.maxInFlight = input.maxInFlight;
  if (input.maxConcurrentRuns === null || typeof input.maxConcurrentRuns === 'number')
    connection.maxConcurrentRuns = input.maxConcurrentRuns;
  return result(providers.providerView(connection), providers.touch(connection.id));
}

/**
 * L04 §3, §7: a stored API key is bound to its connection's origin. Moving the effective base URL
 * to another origin while an `api-key` credential exists fails `provider.key_origin_changed`;
 * any move of the effective URL makes the tested credentials `untested` (§4.1).
 */
function moveBaseUrl(providers: MockProviders, connection: MockConnection, raw: unknown): void {
  if (raw === null && connection.brand === 'custom') fail('provider.invalid_url', 'missing');
  const next = raw === null ? null : checkBaseUrl(raw);
  const effective = (url: string | null) => url ?? BRANDS[connection.brand].defaultBaseUrl;
  const keyed = providers.credentialsOf(connection.id).some((row) => row.kind === 'api-key');
  const to = effective(next);
  if (keyed && to !== null) {
    assertKeyAllowed(to);
    if (originOf(to) !== originOf(effective(connection.baseUrl)))
      fail('provider.key_origin_changed');
  }
  if (to !== effective(connection.baseUrl)) {
    for (const row of providers.credentialsOf(connection.id))
      if (row.status === 'ok' || row.status === 'error') row.status = 'untested';
  }
  connection.baseUrl = next;
}

function originOf(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function removeConnection(input: Record<string, unknown>, ctx: MockContext) {
  const providers = ctx.state.providers;
  const connection = providers.connection(input.id);
  if (!connection.removable) fail('provider.not_removable');
  const credentialIds = providers.credentialsOf(connection.id).map((row) => row.id);
  const pinned = pinnedAgents(ctx.state, credentialIds);
  if (pinned.length > 0 && input.force !== true)
    throw new KodaError('provider.in_use', {
      params: { agents: pinned.map((a) => a.name).join(', ') },
    });
  const unpinnedAgents = unpin(ctx.state, credentialIds);
  for (const [id, agent] of ctx.state.runtimes.agents) {
    if (agent.connectionId !== connection.id) continue;
    ctx.state.runtimes.agents.delete(id);
    ctx.state.runtimes.detected.delete(`acp:${agent.id}`);
  }
  drop(providers.credentials, (row) => row.connectionId === connection.id);
  drop(providers.models, (row) => row.connectionId === connection.id);
  drop(providers.connections, (row) => row.id === connection.id);
  reresolveDefaults(providers);
  return result({ ok: true, unpinnedAgents }, providers.touch(connection.id));
}

export const providerConnectionHandlers: MockHandlers = {
  'providers.list': (_input, ctx) =>
    ctx.state.providers.connections.map((row) => ctx.state.providers.providerView(row)),
  'providers.addConnection': command('providers.addConnection', addConnection),
  'providers.updateConnection': command('providers.updateConnection', updateConnection),
  'providers.removeConnection': command('providers.removeConnection', removeConnection),
  ...providerCredentialHandlers,
  'providers.refreshUsage': command('providers.refreshUsage', (input, ctx) => {
    const connection = ctx.state.providers.connection(input.connectionId);
    return result(
      connection.usage.map((window) => ({ ...window })),
      ctx.kernel.head,
    );
  }),
  'providers.discoverLocal': command('providers.discoverLocal', (_input, ctx) =>
    result(
      {
        found: ctx.state.providers.localServers.map((server) => ({
          brand: server.brand,
          baseUrl: server.baseUrl,
          models: server.slugs.length,
        })),
      },
      ctx.kernel.head,
    ),
  ),
};

/** Models a brand would list: the onboarding card's "Connected · N models" (L26 §5.9). */
export function listedCount(ctx: MockContext, brand: ProviderBrand): number {
  if (brand === 'ollama')
    return ctx.state.providers.localServers.find((row) => row.brand === brand)?.slugs.length ?? 0;
  return catalogueEntries(brand).length;
}
