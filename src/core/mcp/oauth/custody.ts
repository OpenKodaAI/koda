import * as z from 'zod';
import { SecretRefSchema, type SecretRef } from '@koda/contracts/entities/vault';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { OAuthPolicy } from '../../provider-net';
import type { AuthOwner } from '../ports';
import { endpoint, resourceMatches, type Discovery } from './discovery';
import { slackApi, slackUserToken } from './slack';
import { required, sameOwner } from './flow';
import type { Client } from './clients';
import { clientAuth } from './client-secret';
import { grantedScope } from './granted';
import type { Tokens } from './protocol';
import type { McpAuthorizationDeps, AdoptedGrant } from './ports';

const binding = z.strictObject({
  id: z.string(),
  owner: z.union([
    z.strictObject({ serverId: z.string() }),
    z.strictObject({ accountId: z.string() }),
  ]),
  client: z.string(),
  clientId: z.string(),
  secret: SecretRefSchema.nullable(),
  resource: z.string(),
  /** What `resource` is called in a request. A grant from before R5831 sends its address. */
  indicator: z.string().nullish(),
  privateUrl: z.string().nullable(),
  issuer: z.string(),
  token: z.string(),
  revoke: z.string().nullable(),
  post: z.boolean(),
  policy: z.strictObject({
    kind: z.literal('mcp-oauth'),
    serverOrigin: z.string().optional(),
    allowedOrigins: z.array(z.string()),
  }),
  access: SecretRefSchema,
  refresh: SecretRefSchema.nullable(),
  scope: z.string(),
  expiresAt: z.int().nullable(),
  integration: z.string().nullable(),
});
export type Binding = z.infer<typeof binding>;
export interface Generation extends Binding {
  metadata: SecretRef;
}
const row = z.object({
  id: z.string(),
  endpoint_metadata_ref: SecretRefSchema.nullable(),
  status: z.enum(['valid', 'refreshing', 'revoked', 'expired']),
  resource: z.string(),
  issuer: z.string(),
  client_id: z.string(),
  access_token_ref: SecretRefSchema,
  refresh_token_ref: SecretRefSchema.nullable(),
});
export function ownerArgs(owner: AuthOwner) {
  return 'serverId' in owner
    ? ([owner.serverId, null] as const)
    : ([null, owner.accountId] as const);
}
export function match(b: Binding, target: string) {
  if (b.privateUrl ? endpoint(target).href !== b.privateUrl : !resourceMatches(b.resource, target))
    throw new KodaError('mcp.oauth_resource_mismatch');
}
export function custody(deps: McpAuthorizationDeps) {
  const { db, secrets, clock } = deps;
  function find(owner: AuthOwner) {
    const value = db.conn
      .prepare('SELECT * FROM mcp_oauth_grants WHERE server_id=? OR integration_account_id=?')
      .get(...ownerArgs(owner));
    return value ? row.parse(value) : undefined;
  }
  function load(owner: AuthOwner) {
    const record = find(owner);
    if (!record?.endpoint_metadata_ref) throw required();
    const raw = secrets.store.resolve(record.endpoint_metadata_ref);
    let b: Binding;
    try {
      b = binding.parse(JSON.parse(raw));
    } catch {
      throw required();
    }
    if (
      !sameOwner(owner, b.owner) ||
      record.id !== b.id ||
      record.client_id !== b.client ||
      (b.privateUrl ? endpoint(b.resource).origin : b.resource) !== record.resource ||
      b.issuer !== record.issuer ||
      record.access_token_ref !== b.access ||
      record.refresh_token_ref !== b.refresh
    )
      throw required();
    return b;
  }
  function erase(tx: WriteTx, id: string) {
    secrets.store.deleteOwned(tx, 'mcp', id, 'system');
  }
  function resolve(ref: SecretRef, url: string) {
    return secrets.store.resolve(ref, { targetOrigin: endpoint(url).origin });
  }
  function headers(b: Binding, resource: string) {
    match(b, resource);
    return new Headers({ authorization: 'Bearer ' + resolve(b.access, resource) });
  }
  async function seal(b: Binding): Promise<Generation> {
    const metadata = (
      await secrets.api.setSecret(
        {
          kind: 'generic',
          label: 'OAuth destinations',
          ownerKind: 'mcp',
          ownerId: b.id,
          value: JSON.stringify(b),
        },
        'system',
      )
    ).value.ref;
    return { ...b, metadata };
  }
  async function stage(
    input: Omit<Binding, 'id' | 'access' | 'refresh' | 'expiresAt'>,
    tokens: Tokens,
  ) {
    const id = deps.ids.next('ogr');
    const revoke = input.revoke ? [endpoint(input.revoke).origin] : [];
    const slack = slackUserToken(input.integration, input.resource);
    async function put(value: string, kind: 'oauth-token' | 'oauth-refresh', url: string) {
      const origins = [endpoint(url).origin, ...revoke];
      if (slack && kind === 'oauth-token') origins.push(slackApi);
      return (
        await secrets.api.setSecret(
          {
            kind,
            ownerKind: 'mcp',
            ownerId: id,
            value,
            label: 'OAuth',
            allowedOrigins: origins,
          },
          'system',
        )
      ).value.ref;
    }
    try {
      const access = await put(tokens.access_token, 'oauth-token', input.resource);
      const refresh = tokens.refresh_token
        ? await put(tokens.refresh_token, 'oauth-refresh', input.token)
        : null;
      return await seal({
        ...input,
        id,
        access,
        refresh,
        scope: grantedScope(tokens, input.scope),
        expiresAt: tokens.expires_in ? clock.now() + 1000 * tokens.expires_in : null,
      });
    } catch (error) {
      db.write((tx) => erase(tx, id));
      throw error;
    }
  }
  function prepare(
    owner: AuthOwner,
    d: Discovery,
    c: Client,
    policy: OAuthPolicy,
    tokens: Tokens,
    integration: string | null,
  ) {
    const m = d.metadata;
    return stage(
      {
        owner,
        integration,
        client: c.id,
        clientId: c.client_id,
        ...clientAuth(c, m),
        issuer: m.issuer,
        token: m.token_endpoint,
        revoke: m.revocation_endpoint ?? null,
        resource: d.resource,
        indicator: d.indicator ?? null,
        privateUrl: d.privateUrl ?? null,
        scope: d.scope,
        policy: { ...policy, allowedOrigins: [...policy.allowedOrigins] },
      },
      tokens,
    );
  }
  function changed(
    tx: WriteTx,
    owner: AuthOwner,
    name?: 'mcp.auth_required' | 'mcp.auth_completed',
  ) {
    const [serverId, accountId] = ownerArgs(owner);
    deps.feed.append(tx, [
      { topic: serverId ? 'mcp' : 'integrations', entityId: serverId, op: 'invalidate' },
      ...(accountId ? [{ topic: 'mcp' as const, entityId: null, op: 'invalidate' as const }] : []),
    ]);
    if (name)
      deps.events.append(tx, {
        name,
        principal: 'system',
        payload: serverId ? { serverId } : { integrationAccountId: accountId },
      });
  }
  function publish<T>(
    g: Generation,
    expected: string | undefined,
    commit: (tx: WriteTx, grant: AdoptedGrant) => T,
    refresh = false,
  ) {
    return db.write((tx) => {
      const previous = find(g.owner);
      if (previous?.id !== expected || previous?.status === 'revoked') throw required();
      const [server, account] = ownerArgs(g.owner);
      const result = commit(tx, {
        grantId: g.id,
        clientId: g.client,
        scope: g.scope,
        expiresAt: g.expiresAt,
      });
      if (previous) {
        tx.conn.prepare('DELETE FROM mcp_oauth_grants WHERE id=?').run(previous.id);
        erase(tx, previous.id);
      }
      tx.conn
        .prepare(
          "INSERT INTO mcp_oauth_grants(id,server_id,integration_account_id,client_id,resource,issuer,access_token_ref,refresh_token_ref,token_type,scope,expires_at,status,updated_at,endpoint_metadata_ref) VALUES (?,?,?,?,?,?,?,?,'Bearer',?,?,'valid',?,?)",
        )
        .run(
          g.id,
          server,
          account,
          g.client,
          g.privateUrl ? endpoint(g.resource).origin : g.resource,
          g.issuer,
          g.access,
          g.refresh,
          g.scope,
          g.expiresAt,
          clock.now(),
          g.metadata,
        );
      if (account) {
        const updated = tx.conn
          .prepare(
            'UPDATE integration_accounts SET grant_id=?,client_id=?,granted_scopes=?,expires_at=? WHERE id=? AND integration_id=?',
          )
          .run(g.id, g.client, g.scope, g.expiresAt, account, g.integration);
        if (!updated.changes) throw required();
      }
      changed(tx, g.owner, refresh ? undefined : 'mcp.auth_completed');
      return result;
    });
  }
  return { find, load, resolve, headers, stage, prepare, publish, erase, changed, seal };
}
