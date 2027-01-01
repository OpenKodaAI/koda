import * as z from 'zod';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import { ConnectMethodTypeSchema } from '@koda/contracts/entities/integrations';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import type { IntegrationHostDeps } from './ports';

export function forbidden(): never {
  throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
}
export function unsupported(): never {
  throw new KodaError('integrations.host_grant_unsupported');
}
export function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new KodaError('rpc.cancelled');
}
export function local(caller: ConnectionCaller) {
  if (caller.principal !== 'local-desktop' || !caller.clientId) forbidden();
  check(caller.signal);
}
export interface AccountKey {
  id: string;
  accountId: string;
}
const schema = z.strictObject({
  external_id: z.string(),
  name: z.string(),
  handle: z.string(),
  auth_method: ConnectMethodTypeSchema,
  secret_ref: SecretRefSchema.nullable(),
  rev: z.int().nullable(),
  grant_id: z.string().nullable(),
  allow_on_hosts: z.int(),
  status: z.string(),
  expires_at: z.int().nullable(),
  client: z.string().nullable(),
  resource: z.string().nullable(),
  oauthStatus: z.string().nullable(),
  oauthExpiry: z.int().nullable(),
  issuer: z.string().nullable(),
  hasRefresh: z.int().nullable(),
  base_url: z.string().nullable(),
  region: z.string().nullable(),
  api_secret_ref: SecretRefSchema.nullable(),
  apiRev: z.int().nullable(),
  api_scopes: z.string(),
  apiOrigins: z.string().nullable(),
});
export function account(deps: IntegrationHostDeps, key: AccountKey) {
  const entry = deps.catalogue.get(key.id);
  const parsed = schema.safeParse(
    deps.db.conn
      .prepare(
        `SELECT
 a.external_id,a.name,a.handle,a.auth_method,a.secret_ref,s.rev,a.grant_id,
 a.allow_on_hosts,a.status,a.expires_at,c.client_id AS client,g.resource,
 g.status AS oauthStatus,g.expires_at AS oauthExpiry,g.issuer,
 g.refresh_token_ref IS NOT NULL AS hasRefresh,a.base_url,a.region,
 a.api_secret_ref,p.rev AS apiRev,a.api_scopes,p.allowed_origins AS apiOrigins
 FROM integration_accounts a
 LEFT JOIN secrets s ON 'secret://'||s.id=a.secret_ref AND s.owner_kind='account' AND s.owner_id=a.id AND s.status='ok'
 LEFT JOIN secrets p ON 'secret://'||p.id=a.api_secret_ref AND p.owner_kind='account' AND p.owner_id=a.id||':api' AND p.status='ok'
 LEFT JOIN mcp_oauth_grants g ON a.grant_id=g.id AND a.id=g.integration_account_id
 LEFT JOIN mcp_oauth_clients c ON c.id=g.client_id AND c.id=a.client_id
 WHERE a.id=? AND a.integration_id=?`,
      )
      .get(key.accountId, key.id),
  );
  if (!parsed.success) throw new KodaError('integrations.account_not_found');
  const row = parsed.data;
  const generation = JSON.stringify([
    key.id,
    key.accountId,
    row.external_id,
    row.auth_method,
    row.secret_ref,
    row.rev,
    row.grant_id,
    row.client,
    row.base_url,
  ]);
  const method = entry.auth.find((m) => m.type === row.auth_method);
  const eligible =
    !!method &&
    entry.id !== 'postgres' &&
    entry.kind !== 'local-mcp' &&
    entry.kind !== 'link' &&
    row.auth_method !== 'cli' &&
    row.auth_method !== 'none';
  return { ...row, entry, generation, eligible, accountId: key.accountId };
}
export type Account = ReturnType<typeof account>;
export function connected(row: Account) {
  if (row.status !== 'connected') throw new KodaError('integrations.account_expired');
}
export function canCopy(row: Account) {
  return (
    row.eligible &&
    row.expires_at === null &&
    !row.hasRefresh &&
    (row.grant_id
      ? row.oauthStatus === 'valid' && row.oauthExpiry === null
      : row.rev !== null &&
        [
          'token',
          'secret-url',
          'authorize-token',
          'client-credentials',
          'connection-string',
        ].includes(row.auth_method))
  );
}
/** The separate API credential of the account, when it can be read. It has no end that Koda knows. */
export function apiCredential(row: Account) {
  const { api_secret_ref: ref, apiRev: rev } = row;
  if (!row.eligible || ref === null || rev === null) return undefined;
  const origins = z.array(z.string()).parse(JSON.parse(row.apiOrigins ?? '[]'));
  return { ref, rev, scopes: row.api_scopes.split(' ').filter(Boolean), origins };
}
export function reviews(deps: IntegrationHostDeps) {
  const pending = new Map<
    string,
    { clientId: string; accountId: string; generation: string; expires: number; challenge: string }
  >();
  const forget = (accountId: string) => {
    for (const [k, v] of pending) if (v.accountId === accountId) pending.delete(k);
  };
  /** The person says yes to what the account has now, and that may be more than its sign-in. */
  const subject = (row: Account) => {
    const api = apiCredential(row);
    return api ? JSON.stringify([row.generation, api.ref, api.rev]) : row.generation;
  };
  function review(row: Account, clientId: string, challenge?: string) {
    connected(row);
    if (!canCopy(row) && !apiCredential(row)) unsupported();
    const key = JSON.stringify([clientId, row.accountId]);
    const now = deps.clock.now();
    for (const [k, v] of pending) if (v.expires <= now) pending.delete(k);
    if (challenge !== undefined) {
      const item = pending.get(key);
      pending.delete(key);
      if (!item || item.challenge !== challenge || item.generation !== subject(row)) forbidden();
      forget(row.accountId);
      return;
    }
    const nonce = Buffer.from(deps.random(32)).toString('base64url');
    pending.set(key, {
      clientId,
      accountId: row.accountId,
      generation: subject(row),
      expires: now + 300000,
      challenge: nonce,
    });
    return {
      confirmationRequired: true as const,
      message: { key: 'integrations.host_token_risk' },
      challenge: nonce,
    };
  }
  return {
    review,
    forget,
    clear: () => pending.clear(),
    cancelClient(clientId: string) {
      for (const [k, v] of pending) if (v.clientId === clientId) pending.delete(k);
    },
  };
}
