import type { McpAuthTarget } from '../ports';
import { KodaError } from '../../kernel';
import { channel, type Channel } from './channel';
import type { OAuthCallback } from '../../provider-net';
import type { clients, Client } from './clients';
import { discover, endpoint, invalid, sameSite, type Discovery } from './discovery';
import type { Flow } from './flow';
import type { grants } from './grants';
import type { McpAuthorizationDeps, OAuthMethod, DeviceMethod } from './ports';
import { indicator } from './microsoft';
import { authorizationUrl, callbackCode, formRequest, readTokens } from './protocol';
import { required } from './flow';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';

function matchesServer(entry: NonNullable<McpAuthTarget['entry']>, resource: URL) {
  const urls = [
    entry.mcp?.url,
    ...(entry.mcp?.servers ?? []),
    ...(entry.regions?.map((r) => r.mcpUrl) ?? []),
  ];
  return urls.some((url) => url && endpoint(url).href === resource.href);
}
export function checkTarget(t: McpAuthTarget, m?: OAuthMethod | DeviceMethod) {
  const { entry } = t;
  if ('serverId' in t.owner) {
    if (entry || m) throw invalid();
    return;
  }
  if (!entry || !m || !entry.auth.some((item) => item === m)) throw invalid();
  const resource = endpoint(t.resource);
  if (
    m.type === 'oauth-mcp' ||
    (m.type === 'byo-oauth' && entry.kind === 'remote-mcp' && !entry.native)
  ) {
    if (!matchesServer(entry, resource)) throw new KodaError('mcp.oauth_resource_mismatch');
  } else if (
    !entry.native?.apiHosts.includes(resource.host) &&
    !entry.regions?.some((r) => endpoint(r.apiBase).origin === resource.origin)
  )
    throw new KodaError('mcp.oauth_resource_mismatch');
}
async function descriptor(
  io: Channel,
  resource: string,
  scopes: string[],
  stepUp: boolean,
  method?: OAuthMethod,
) {
  let d: Discovery;
  if (method && method.type !== 'oauth-mcp' && method.authorizeUrl && method.tokenUrl) {
    if (!isOpenableExternalUrl(method.authorizeUrl, 'server')) throw invalid();
    await io.check(method.authorizeUrl);
    await io.check(method.tokenUrl);
    if (method.revokeUrl) await io.check(method.revokeUrl);
    d = {
      resource,
      scope: scopes.join(' '),
      extra: method.extraParams,
      metadata: {
        issuer: method.issuer ?? endpoint(method.authorizeUrl).origin,
        authorization_endpoint: method.authorizeUrl,
        token_endpoint: method.tokenUrl,
        revocation_endpoint: method.revokeUrl,
      },
    };
  } else {
    d = await discover(io, resource, scopes, method?.issuer, io.privateUrl);
    if (stepUp)
      d.scope = [...new Set([...scopes, ...d.scope.split(' ')].filter(Boolean))].join(' ');
  }
  return d;
}
async function exchange(
  deps: McpAuthorizationDeps,
  flow: Flow,
  io: Channel,
  store: ReturnType<typeof grants>['store'],
  d: Discovery,
  client: Client,
  callback: OAuthCallback,
  state: string,
  verifier: string,
) {
  const { metadata: m, resource } = d;
  const url = authorizationUrl(d, {
    clientId: client.client_id,
    state,
    verifier,
    redirect: callback.uri,
  });
  flow.notify({ state: 'awaiting-browser' });
  await flow.untilCancelled(deps.openExternal(url.href, 'server'));
  const params = await callback.callback;
  if (!params || params.getAll('state').length !== 1 || params.get('state') !== state)
    throw new KodaError('mcp.oauth_state_mismatch');
  const code = callbackCode(params, m);
  if (!code) {
    flow.finish({ state: 'denied' });
    return;
  }
  flow.notify({ state: 'exchanging' });
  const secret = client.client_secret_ref
    ? store.resolve(client.client_secret_ref, m.token_endpoint)
    : undefined;
  const methods = m.token_endpoint_auth_methods_supported;
  const response = await io.send(
    formRequest(
      m.token_endpoint,
      {
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code,
        ...indicator(resource),
        redirect_uri: callback.uri,
        code_verifier: verifier,
      },
      secret,
      !!methods?.includes('client_secret_post') && !methods.includes('client_secret_basic'),
    ),
  );
  return readTokens(response, resource, m.issuer);
}
function requestedScopes(
  store: ReturnType<typeof grants>['store'],
  target: McpAuthTarget,
  previous: boolean,
  attempt: Flow['attempt'],
  method?: OAuthMethod,
) {
  const stepUp = !!(target.scopes || attempt);
  const prior = previous && stepUp ? store.load(target.owner) : undefined;
  const granted = prior?.scope.split(' ') ?? [];
  const scopes = [
    ...new Set(
      [...granted, ...(target.scopes ?? method?.scopes ?? []), ...(attempt?.scopes ?? [])].filter(
        Boolean,
      ),
    ),
  ];
  return { scopes, stepUp, issuer: prior?.issuer };
}
function verifyScopes(flow: Flow, scopes: string[], actual: string, issuer: string) {
  if (!flow.attempt) return;
  const granted = new Set(actual.split(' '));
  if (scopes.some((scope) => !granted.has(scope))) throw required();
  flow.attempt.check(issuer);
}
function selection(target: McpAuthTarget, issuer: string, method?: OAuthMethod) {
  return {
    byo: method?.type === 'byo-oauth',
    clientId: method && method.type !== 'byo-oauth' ? method.clientId : undefined,
    catalogue: !!target.entry,
    bound: method?.type === 'oauth-pkce' || method?.issuer === issuer,
  };
}
async function confirmIssuer(flow: Flow, target: McpAuthTarget, resource: string, issuer: string) {
  const issuerOrigin = endpoint(issuer).origin;
  if (!target.entry && !sameSite(resource, issuer)) {
    await flow.wait({
      state: 'confirming-issuer',
      reason: 'cross_domain',
      serverOrigin: endpoint(resource).origin,
      issuerOrigin,
    });
  }
}
export async function authorize(
  deps: McpAuthorizationDeps,
  registry: ReturnType<typeof clients>,
  store: ReturnType<typeof grants>['store'],
  flow: Flow,
  target: McpAuthTarget,
  method?: OAuthMethod,
) {
  checkTarget(target, method);
  const resource = endpoint(target.resource).href;
  const io = await channel(deps, target, flow);
  const previous = store.find(target.owner);
  const { attempt } = flow;
  const { scopes, stepUp, issuer } = requestedScopes(store, target, !!previous, attempt, method);
  const d = await descriptor(io, resource, scopes, stepUp, method);
  const m = d.metadata;
  if (attempt) {
    if (issuer && issuer !== m.issuer) throw new KodaError('mcp.oauth_issuer_mismatch');
    attempt.check(m.issuer);
  }
  await confirmIssuer(flow, target, resource, m.issuer);
  flow.signal.throwIfAborted();
  flow.notify({ state: 'registering' });
  const state = Buffer.from(deps.random(32)).toString('base64url');
  const verifier = Buffer.from(deps.random(64)).toString('base64url');
  const callback = await deps.listen({
    signal: flow.signal,
    state,
    ephemeral: !!m.registration_endpoint && method?.type !== 'byo-oauth',
    ...(method?.type === 'byo-oauth' && method.redirectHost ? { host: method.redirectHost } : {}),
  });
  let client: Awaited<ReturnType<typeof registry.select>> | undefined;
  let keep = false;
  try {
    client = await registry.select(
      flow,
      d,
      io,
      io.policy,
      callback,
      selection(target, m.issuer, method),
    );
    flow.signal.throwIfAborted();
    const tokens = await exchange(deps, flow, io, store, d, client, callback, state, verifier);
    if (!tokens) return;
    flow.signal.throwIfAborted();
    verifyScopes(flow, scopes, tokens.scope ?? d.scope, m.issuer);
    const grant = await store.prepare(
      target.owner,
      d,
      client,
      io.policy,
      tokens,
      target.entry?.id ?? null,
    );
    try {
      flow.signal.throwIfAborted();
      if ('serverId' in target.owner) {
        const { serverId } = target.owner;
        store.publish(grant, previous?.id, (tx) => {
          const current = tx.conn
            .prepare('SELECT config_hash FROM mcp_servers WHERE id=?')
            .pluck()
            .get(serverId);
          if (current !== io.configHash) throw required();
          attempt?.commit(tx, grant.owner, grant.issuer);
        });
      } else {
        keep = true;
        return { grant, client, ephemeral: callback.ephemeral };
      }
    } catch (error) {
      deps.db.write((tx) => store.erase(tx, grant.id));
      throw error;
    }
    if (previous && previous.client_id !== client.id)
      await registry.cleanup(previous.client_id, flow.signal);
  } finally {
    callback.close();
    if (client && !keep) await registry.release(client, callback.ephemeral);
  }
}
