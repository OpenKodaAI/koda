import { KODA_CIMD_URL, KODA_OAUTH_REDIRECTS } from './oauth';
import type { ConnectMethod } from './entities/integrations';
import type {
  IntegrationAuthMethod,
  IntegrationCatalogue,
  IntegrationEntry,
} from './integration-catalogue';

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
      return auth.registration === 'cimd' && !KODA_CIMD_URL;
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

type Redirecting = { redirectHost?: 'localhost' | undefined };
/** The addresses the browser comes back to, in the spelling that the vendor accepts. */
export function redirectsOf(auth: Redirecting): string[] {
  return KODA_OAUTH_REDIRECTS.map((uri) =>
    auth.redirectHost ? uri.replace('127.0.0.1', auth.redirectHost) : uri,
  );
}

type Scopes = IntegrationEntry['scopes'];
function copyOf(
  copy: 'redirects' | 'redirect' | 'scopes' | 'manifest',
  auth: IntegrationAuthMethod,
  scopes: Scopes,
) {
  switch (copy) {
    case 'redirects':
      return redirectsOf('redirectHost' in auth ? auth : {});
    case 'redirect':
      return redirectsOf('redirectHost' in auth ? auth : {}).slice(0, 1);
    case 'scopes': {
      const all = [
        ...('scopes' in auth ? (auth.scopes ?? []) : []),
        ...scopes.flatMap((scope) => scope.oauthScopes ?? []),
      ];
      return [[...new Set(all)].join(' ')];
    }
    case 'manifest':
      return undefined;
  }
}

/** The steps to an app of one's own, with the values of this method filled in (L16 §5.2.1). */
export function setupSteps(auth: IntegrationAuthMethod, scopes: Scopes): ConnectMethod['setup'] {
  if (!('setup' in auth) || ('clientId' in auth && auth.clientId)) return undefined;
  return auth.setup?.map(({ text, link, copy }) => {
    const values = copy && copyOf(copy, auth, scopes);
    return {
      text: { key: 'integrations.setup.' + text },
      ...(link ? { link } : {}),
      ...(values ? { copy: values } : {}),
      ...(copy === 'manifest' ? { manifest: true as const } : {}),
    };
  });
}

/** The sites of an entry. One without an MCP server of the vendor says so. */
export function regionChoices(row: Pick<IntegrationEntry, 'regions' | 'mcp'>) {
  return row.regions?.map(({ id, label, mcpUrl }) => ({
    id,
    label,
    ...(row.mcp && !mcpUrl ? { mcp: false as const } : {}),
  }));
}

/** Only the site choices and public method metadata needed by the web demo cross this boundary. */
export function connectionChoices(catalogue: IntegrationCatalogue) {
  return catalogue.entries.map((row) => {
    const { id, kind, regions, multiAccount, delivery, native, auth, scopes } = row;
    return {
      id,
      kind,
      multiAccount,
      delivery,
      native: !!native,
      regions: regions?.map(({ id, label, apiBase, mcpUrl }) => ({ id, label, apiBase, mcpUrl })),
      sites: regionChoices(row),
      auth: auth.map((method) => ({
        type: method.type,
        fields: integrationFields(id, method),
        setup: setupSteps(method, scopes),
        guideUrl: method.guideUrl,
        ...('manifest' in method && method.manifest ? { manifest: method.manifest } : {}),
        ...('scopes' in method && method.scopes ? { scopes: [...method.scopes] } : {}),
        missingClient: missingClient(id, method),
      })),
    };
  });
}
