import type { MessageRef } from './errors';
import { KODA_CIMD_URL } from './oauth';
import type {
  IntegrationAuthMethod,
  IntegrationCatalogue,
  IntegrationEntry,
} from './integration-catalogue';
import { credentialShape, moreWork, setupSteps, type SetupEntry } from './integration-setup';

export interface ConnectField {
  name: string;
  secret: boolean;
  required: boolean;
  label: MessageRef;
  shape?: string;
}
function field(name: string, secret = true): ConnectField {
  return { name, secret, required: true, label: { key: 'integrations.field', params: { name } } };
}
export function integrationFields(id: string, auth: IntegrationAuthMethod): ConnectField[] {
  return fieldsOf(id, auth).map((entry) => {
    const shape = credentialShape(id, auth.type, entry.name);
    return shape ? { ...entry, shape } : entry;
  });
}

/**
 * The fields that Koda can take from what the person copies (L16 §5.1.1). One Secure Form holds all
 * the secrets of a method and is answered once, so a method with two of them is filled in by hand.
 */
export function copiedFields(id: string, auth: IntegrationAuthMethod): ConnectField[] {
  const fields = integrationFields(id, auth);
  return fields.filter((entry) => entry.secret).length > 1
    ? []
    : fields.filter((entry) => entry.shape);
}

/** What the dialog shows of a method beside its fields. */
export function setupOf(row: SetupEntry, auth: IntegrationAuthMethod) {
  const { id } = row;
  const steps = setupSteps(row, auth);
  return {
    ...(moreWork(id, auth.type) ? { last: true as const } : {}),
    ...(steps
      ? {
          setup: steps.map(({ text, page, copy }) => ({
            text: { key: 'integrations.setup.' + text },
            ...(page ? { page } : {}),
            ...(copy ? { copy: [...copy] } : {}),
          })),
        }
      : {}),
    ...(steps && copiedFields(id, auth).length ? { takesCopied: true as const } : {}),
  };
}

function fieldsOf(id: string, auth: IntegrationAuthMethod): ConnectField[] {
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
    const { id, kind, regions, multiAccount, delivery, native, auth } = row;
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
        ...setupOf(row, method),
        guideUrl: method.guideUrl,
        ...('manifest' in method && method.manifest ? { manifest: method.manifest } : {}),
        ...('scopes' in method && method.scopes ? { scopes: [...method.scopes] } : {}),
        missingClient: missingClient(id, method),
      })),
    };
  });
}
