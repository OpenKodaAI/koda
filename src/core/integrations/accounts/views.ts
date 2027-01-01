import { transportView } from './postgres';
import * as z from 'zod';
import {
  IntegrationAccountViewSchema,
  type IntegrationAccountView,
  ConnectMethodTypeSchema,
} from '@koda/contracts/entities/integrations';
import type { Db } from '../../db';
import { toIso, KodaError } from '../../kernel';
import { integrationViews } from '../catalogue';
import type { IntegrationAccountDeps } from './ports';
const optional = z.string().nullable();
const timestamp = z.number().nullable();
const schema = z.object({
  id: IntegrationAccountViewSchema.shape.id,
  integration_id: z.string(),
  external_id: z.string(),
  name: z.string(),
  handle: z.string(),
  avatar_blob_id: optional,
  base_url: optional,
  region: optional,
  auth_method: ConnectMethodTypeSchema,
  grant_id: optional,
  client_id: optional,
  secret_ref: optional,
  status: IntegrationAccountViewSchema.shape.status,
  status_reason: optional,
  expires_at: timestamp,
  allow_on_hosts: z.number(),
  api_secret_ref: optional,
  api_scopes: z.string(),
  is_default: z.number(),
  connected_at: z.number(),
  checked_at: timestamp,
  last_used_at: timestamp,
});
export type Account = z.infer<typeof schema>;
export const missing = () => new KodaError('integrations.account_not_found');
export function load(db: Db, accountId: string, id?: string) {
  const row = schema.safeParse(
    db.conn.prepare('SELECT * FROM integration_accounts WHERE id=?').get(accountId),
  ).data;
  if (!row || (id && row.integration_id !== id)) throw missing();
  return row;
}

// Aggregate before joining so a second host cannot duplicate every agent.
// Scope choices survive removal of the last account, hence the full join.
const snapshot = `
  WITH links AS (
    SELECT account_id, json_group_array(agent_id ORDER BY agent_id) AS agents
    FROM integration_account_agents GROUP BY account_id
  ), hosts AS (
    SELECT account_id, json_group_array(json_object(
      'id',id,'hostId',host_id,'kind',kind,'status',status,'revocation',revocation,
      'credential',credential
    ) ORDER BY id) AS grants
    FROM integration_host_grants WHERE account_id IS NOT NULL GROUP BY account_id
  ), policy AS (
    SELECT integration_id, json_group_array(json_array(scope_id,enabled)) AS overrides
    FROM integration_scope_policy GROUP BY integration_id
  )
  SELECT coalesce(a.integration_id,policy.integration_id) AS integration_id,
    a.id,a.name,a.handle,a.avatar_blob_id,a.base_url,a.region,a.auth_method,
    a.status,a.status_reason,a.expires_at,a.allow_on_hosts,a.api_scopes,
    a.api_secret_ref IS NOT NULL AS api_credential_set,a.is_default,a.connected_at,a.checked_at,
    links.agents,hosts.grants,policy.overrides
  FROM integration_accounts a
  LEFT JOIN links ON links.account_id=a.id
  LEFT JOIN hosts ON hosts.account_id=a.id
  FULL JOIN policy ON policy.integration_id=a.integration_id
  ORDER BY a.is_default DESC,a.connected_at,a.id`;

const listed = schema
  .omit({
    external_id: true,
    grant_id: true,
    client_id: true,
    secret_ref: true,
    api_secret_ref: true,
    last_used_at: true,
  })
  .extend({
    api_credential_set: z.number(),
    agents: optional,
    grants: optional,
    overrides: optional,
  })
  .strict();
const overrides = z.array(z.tuple([z.string(), z.union([z.literal(0), z.literal(1)])]));
/** The view names only a record that is not of the sign-in. */
const Grants = z.array(
  z.looseObject({ credential: z.string() }).transform(({ credential, ...grant }) => ({
    ...grant,
    ...(credential === 'api' ? { credential } : {}),
  })),
);
function project(d: IntegrationAccountDeps, row: z.infer<typeof listed>) {
  return IntegrationAccountViewSchema.parse({
    postgres: row.integration_id === 'postgres' ? transportView(d, row.id) : undefined,
    id: row.id,
    name: row.name,
    handle: row.handle,
    avatarBlobId: row.avatar_blob_id ?? undefined,
    status: row.status,
    statusReason: row.status_reason ? { key: 'integrations.' + row.status_reason } : undefined,
    connectedAt: toIso(row.connected_at),
    agentIds: JSON.parse(row.agents ?? '[]'),
    isDefault: !!row.is_default,
    method: row.auth_method,
    expiresAt: row.expires_at === null ? undefined : toIso(row.expires_at),
    checkedAt: row.checked_at === null ? undefined : toIso(row.checked_at),
    allowOnHosts: !!row.allow_on_hosts,
    apiCredentialSet: !!row.api_credential_set,
    apiScopes: row.api_scopes.split(' ').filter(Boolean),
    grantsOnHosts: Grants.parse(JSON.parse(row.grants ?? '[]')),
    site: row.base_url ?? undefined,
    region: row.region ?? undefined,
  });
}
export function projections(d: IntegrationAccountDeps) {
  const conn = d.db.conn;
  function list() {
    const rows = conn
      .prepare<[], { id: string | null; integration_id: string; overrides: string | null }>(
        snapshot,
      )
      .all();
    const accounts = new Map<string, IntegrationAccountView[]>();
    const policy = new Map<string, Map<string, number>>();
    for (const row of rows) {
      const id = row.integration_id;
      if (row.overrides && !policy.has(id)) {
        policy.set(id, new Map(overrides.parse(JSON.parse(row.overrides))));
      }
      if (row.id === null) continue;
      const group = accounts.get(id) ?? [];
      group.push(project(d, listed.parse(row)));
      accounts.set(id, group);
    }
    return integrationViews(d.catalogue, accounts, d.catalogue.delivery, (id, scope) => {
      const enabled = policy.get(id)?.get(scope);
      return enabled === undefined ? undefined : enabled === 1;
    });
  }
  function view(id: string) {
    const found = list().find((v) => v.id === id);
    if (!found) throw new KodaError('integrations.not_found');
    return found;
  }
  function account(id: string, accountId: string) {
    const found = view(id).accounts.find((a) => a.id === accountId);
    if (!found) throw missing();
    return found;
  }
  return { view, account, list };
}
