import { KODA_CIMD_URL } from './oauth';
import type { IntegrationAuthMethod, IntegrationCatalogue } from './integration-catalogue';

function field(name: string, secret = true) {
  return { name, secret, required: true, label: { key: 'integrations.field', params: { name } } };
}
export function integrationFields(id: string, auth: IntegrationAuthMethod) {
  switch (auth.type) {
    case 'client-credentials':
      return [
        ...auth.fields.map((name) => field(name)),
        ...(id === 'shopify' ? [field('account', false)] : []),
      ];
    case 'byo-oauth':
      return [field('clientId', false), ...(auth.confidential ? [field('clientSecret')] : [])];
    case 'device':
      return auth.clientId ? [] : [field('clientId', false)];
    case 'authorize-token':
      return [...(auth.keyOwner === 'byo' ? [field('apiKey')] : []), field('token')];
    case 'connection-string':
      return [field('connectionString')];
    case 'secret-url':
      return [field('url')];
    case 'token':
      return tokenFields(id, auth);
    default:
      return [];
  }
}

function tokenFields(id: string, auth: Extract<IntegrationAuthMethod, { type: 'token' }>) {
  const result = [field('token')];
  if (id === 'whatsapp') result.push(field('phoneNumberId'), field('appSecret'));
  if (id === 'shopify') result.push(field('account', false));
  if (id === 'bitbucket') result.push(field('email'));
  for (const name of Object.values('extraHeaders' in auth ? (auth.extraHeaders ?? {}) : {}))
    result.push(field(name));
  return result;
}

export function missingClient(id: string, auth: IntegrationAuthMethod) {
  if ('clientId' in auth && auth.clientId) return false;
  switch (auth.type) {
    case 'oauth-mcp':
      return id === 'supabase' || (id === 'pagerduty' && !KODA_CIMD_URL);
    case 'device':
      return id !== 'github' && id !== 'gitlab';
    case 'oauth-pkce':
      return true;
    case 'authorize-token':
      return auth.keyOwner === 'koda';
    default:
      return false;
  }
}

/** Only the site choices and public method metadata needed by the web demo cross this boundary. */
export function connectionChoices(catalogue: IntegrationCatalogue) {
  return catalogue.entries.map(({ id, kind, regions, multiAccount, delivery, native, auth }) => ({
    id,
    kind,
    multiAccount,
    delivery,
    native: !!native,
    regions: regions?.map(({ id, label, apiBase, mcpUrl }) => ({ id, label, apiBase, mcpUrl })),
    auth: auth.map((method) => ({
      type: method.type,
      fields: integrationFields(id, method),
      guideUrl: method.guideUrl,
      ...('manifest' in method && method.manifest ? { manifest: method.manifest } : {}),
      ...('scopes' in method && method.scopes ? { scopes: [...method.scopes] } : {}),
      missingClient: missingClient(id, method),
    })),
  }));
}
