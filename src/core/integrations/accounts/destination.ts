import type {
  IntegrationEntry,
  IntegrationAuthMethod,
} from '@koda/contracts/integration-catalogue';
import type { ConnectionOptions } from '@koda/contracts/entities/integrations';
import type { IntegrationAccountDeps } from './ports';
import { invalid, unavailable } from './flow';

export const forge = (id: string) => id === 'github' || id === 'gitlab';
export const isMcp = (row: IntegrationEntry, method: IntegrationAuthMethod) =>
  row.kind === 'local-mcp' ||
  (row.kind === 'remote-mcp' && (!row.native || method.type === 'oauth-mcp'));
export function originOf(raw: string) {
  const url = URL.parse(raw);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw invalid();
  return url.origin;
}
type Region = NonNullable<IntegrationEntry['regions']>[number];
function resourceFor(
  entry: IntegrationEntry,
  method: IntegrationAuthMethod,
  region: Region | undefined,
  configuredOrigin: string | undefined,
) {
  if (isMcp(entry, method)) {
    if (region && !region.mcpUrl) throw unavailable();
    return region?.mcpUrl ?? entry.mcp?.url;
  }
  if (configuredOrigin) return configuredOrigin;
  if (region) return region.apiBase;
  const host = entry.native?.apiHosts[0];
  if (!host) throw unavailable();
  return 'https://' + host;
}
function endpointFor(resource: string | undefined) {
  if (!resource) return { resource: '', origin: undefined };
  const endpoint = URL.parse(resource);
  if (!endpoint) throw invalid();
  return { resource: endpoint.href, origin: endpoint.origin };
}
export function destination(
  entry: IntegrationEntry,
  method: IntegrationAuthMethod,
  input: ConnectionOptions,
  policy: Pick<IntegrationAccountDeps['policy'], 'scopeEnabled'>,
) {
  if (input.baseUrl && !forge(entry.id)) throw invalid();
  const region = entry.regions?.find((r) => r.id === input.region);
  if (input.region && !region) throw invalid();
  if (entry.id === 'shopify') {
    if (!input.account || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(input.account))
      throw invalid();
    const base = 'https://' + input.account + '.myshopify.com';
    return { ...endpointFor(base), base, configuredOrigin: base };
  }
  if (entry.regions && !region && !isMcp(entry, method)) throw invalid();
  const configuredOrigin = input.baseUrl ? originOf(input.baseUrl) : undefined;
  if (configuredOrigin && !['cli', 'token', 'device'].includes(method.type)) throw unavailable();
  const destination = endpointFor(resourceFor(entry, method, region, configuredOrigin));
  if (entry.id === 'supabase' && isMcp(entry, method)) {
    const target = new URL(destination.resource);
    target.searchParams.set('read_only', String(!policy.scopeEnabled(entry.id, 'write')));
    destination.resource = target.href;
  }
  return {
    ...destination,
    base: configuredOrigin ?? region?.apiBase ?? null,
    configuredOrigin,
  };
}
export function configureDevice(
  entry: IntegrationEntry,
  method: IntegrationAuthMethod,
  input: ConnectionOptions,
) {
  if (method.type !== 'device') return;
  if (input.clientId) method.clientId = input.clientId;
  if (!input.baseUrl) return;
  if (!input.clientId || !forge(entry.id) || !entry.native) throw unavailable();
  const base = originOf(input.baseUrl);
  const rebase = (url: string) => base + new URL(url).pathname;
  entry.native.apiHosts = [new URL(base).host];
  method.issuer = base;
  method.deviceUrl = rebase(method.deviceUrl);
  method.tokenUrl = rebase(method.tokenUrl);
  if (method.revokeUrl) method.revokeUrl = rebase(method.revokeUrl);
}
