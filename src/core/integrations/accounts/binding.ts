import type {
  IntegrationEntry,
  IntegrationAuthMethod,
} from '@koda/contracts/integration-catalogue';
import type { AccountBinding } from '../../mcp';
import { KodaError } from '../../kernel';
import type { AccountContext, IntegrationAccountDeps } from './ports';
import { isMcp, destination } from './destination';
import { unavailable } from './flow';

const invalid = () => new KodaError('integrations.method_unavailable');
type Deps = Pick<IntegrationAccountDeps, 'catalogue'> & {
  policy: Pick<IntegrationAccountDeps['policy'], 'scopeEnabled'>;
};
function required(value?: string) {
  if (!value || /\p{Cc}/u.test(value)) throw invalid();
  return value;
}
function http(method: IntegrationAuthMethod, ctx: AccountContext, url: string): AccountBinding {
  const headers = new Headers();
  const draft = {
    name: 'account',
    transport: 'http' as const,
    scope: { kind: 'workspace' as const },
    url,
  };
  switch (method.type) {
    case 'token': {
      if (!('header' in method)) throw unavailable();
      headers.set(method.header, method.prefix + required(ctx.token));
      for (const [name, field] of Object.entries(method.extraHeaders ?? {})) {
        headers.set(name, required(ctx.fields?.[field]));
      }
      const names: string[] = [];
      headers.forEach((_v, name) => names.push(name));
      return {
        draft: { ...draft, authKind: 'headers', headers: names.map((name) => ({ name })) },
        env: {},
        headers,
      };
    }
    case 'secret-url': {
      const secretUrl = required(ctx.fields?.url);
      const parsed = URL.parse(secretUrl);
      if (
        !parsed ||
        parsed.protocol !== 'https:' ||
        parsed.origin !== new URL(url).origin ||
        parsed.username ||
        parsed.password ||
        parsed.hash
      )
        throw new KodaError('integrations.host_not_allowed');
      return { draft, env: {}, headers, secretUrl };
    }
    case 'oauth-mcp':
    case 'byo-oauth':
    case 'oauth-pkce':
      headers.set('Authorization', 'Bearer ' + required(ctx.token));
      return { draft: { ...draft, authKind: 'oauth' }, env: {}, headers };
    case 'none':
      return { draft, env: {}, headers };
    default:
      throw unavailable();
  }
}
function local(
  entry: IntegrationEntry,
  method: IntegrationAuthMethod,
  ctx: AccountContext,
): AccountBinding {
  const item = entry.mcp?.launch;
  if (!item) throw unavailable();
  const base = {
    name: 'account',
    transport: 'stdio' as const,
    scope: { kind: 'workspace' as const },
    args: [...item.args],
  };
  if (item.kind === 'system' && method.type === 'none')
    return {
      draft: { ...base, launch: { kind: 'binary', command: item.name } },
      env: {},
      headers: new Headers(),
    };
  if (item.kind === 'system' || item.kind === 'binary') throw unavailable();
  const launch = { kind: item.kind, name: item.name, version: item.version };
  const pinned = {
    headers: new Headers(),
    integrity: item.integrity,
    ...(item.settings && { settings: item.settings }),
  };
  // A program that talks to an app on this computer needs no credential.
  if (method.type === 'none' && !item.envKey)
    return { ...pinned, draft: { ...base, launch }, env: {} };
  if (method.type !== 'connection-string' || !item.envKey || item.envKey !== method.envKey)
    throw unavailable();
  return {
    ...pinned,
    draft: { ...base, launch, env: [{ key: item.envKey }] },
    env: { [item.envKey]: required(ctx.fields?.connectionString) },
  };
}
export function accountBinding(d: Deps, ctx: AccountContext, expected?: string) {
  const entry = d.catalogue.get(ctx.integrationId);
  const method = entry.auth[ctx.methodIndex];
  if (!method || !isMcp(entry, method)) throw unavailable();
  const { resource } = destination(entry, method, { region: ctx.region }, d.policy);
  if (expected !== undefined && expected !== resource)
    throw new KodaError('integrations.host_not_allowed');
  if (entry.mcp?.launch) return local(entry, method, ctx);
  if (!resource) throw unavailable();
  return http(method, ctx, resource);
}
