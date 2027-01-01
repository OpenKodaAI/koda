import { postgresLoopback as loopback } from '../../provider-net';
import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import type { ConnectionOptions } from '@koda/contracts/entities/integrations';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { connection, origin, externalId } from '../postgres/endpoint';
import type { PostgresContext } from '../postgres/ports';
import { invalid, unavailable } from './flow';
import type { IntegrationAccountDeps as Deps, AccountContext } from './ports';
import type { Account } from './views';
import type { Draft } from './credentials';

const table = 'integration_postgres';
const settings = z.object({
  secret_ref: SecretRefSchema,
  host: z.string().min(1).max(253),
  port: z.int().min(1).max(65535),
  timeout_seconds: z.int().min(1).max(300),
  tls: z.enum(['verify-full', 'require', 'disable']),
  risk_accepted_at: z.int().nullable(),
  role_can_write: z.union([z.literal(1), z.literal(0), z.null()]),
});
const denied = () => new KodaError('integrations.host_not_allowed');
function read(d: Deps, id: string) {
  const row = settings.safeParse(d.signing?.effective(table, id));
  return row.success ? row.data : undefined;
}
export function transportView(d: Deps, id: string) {
  const row = read(d, id);
  if (row)
    return {
      tls: row.tls,
      timeoutSeconds: row.timeout_seconds,
      roleCanWrite: row.role_can_write === null ? null : !!row.role_can_write,
    };
}
function destination(c: Parameters<typeof origin>[0]) {
  const resource = origin(c);
  return { origin: resource, resource, configuredOrigin: undefined, base: null };
}
function unlocked(d: Deps) {
  if (!d.postgres || !d.signing) throw unavailable();
  if (!d.signing.unlocked()) throw new KodaError('vault.locked');
  return d.signing;
}
export function draftPostgres(d: Deps, input: ConnectionOptions, ref?: string) {
  unlocked(d);
  if (input.baseUrl || input.region || !ref) throw invalid();
  const value = d.secrets.store.resolve(SecretRefSchema.parse(ref));
  const c = connection(value, input.postgres);
  const postgres: PostgresContext = {
    connection: c,
    generation: ref,
    authorize(scope) {
      unlocked(d);
      if (scope !== 'identity') throw denied();
    },
    redact: (v) => d.secrets.redactor.redact(v).text,
  };
  return { target: destination(c), postgres };
}
function effective(d: Deps, row: Account, ref?: string) {
  unlocked(d);
  const transport = read(d, row.id);
  if (!transport || transport.secret_ref !== ref || ref !== row.secret_ref || row.grant_id)
    throw denied();
  return transport;
}
export function storedTarget(d: Deps, row: Account, ref?: string) {
  return destination(effective(d, row, ref));
}
export function postgresContext(
  d: Deps,
  row: Account,
  methodIndex: number,
  signal?: AbortSignal,
): AccountContext {
  const settings = effective(d, row, row.secret_ref ?? undefined);
  const { host, port, tls, timeout_seconds, secret_ref } = settings;
  const owner = d.db.conn
    .prepare(
      "SELECT rev FROM secrets WHERE 'secret://'||id=? AND owner_kind='account' AND owner_id=?",
    )
    .pluck();
  const rev = owner.get(secret_ref, row.id);
  if (typeof rev !== 'number') throw new KodaError('secret.not_found');
  const value = d.secrets.store.resolve(secret_ref, { targetOrigin: origin(settings) });
  const risk =
    tls !== 'verify-full' && settings.risk_accepted_at !== null ? { host, port, tls } : undefined;
  const c = connection(value, { tls, timeoutSeconds: timeout_seconds, risk });
  if (host !== c.host || port !== c.port) throw denied();
  if (externalId(c) !== row.external_id) throw new KodaError('integrations.account_mismatch');
  const live = d.db.conn.prepare(
    "SELECT 1 FROM integration_accounts WHERE id=? AND secret_ref=? AND external_id=? AND integration_id='postgres' AND auth_method='connection-string' AND status='connected'",
  );
  const postgres: PostgresContext = {
    connection: c,
    generation: secret_ref + ':' + rev,
    authorize(scope) {
      if (signal?.aborted) throw new KodaError('rpc.cancelled');
      const current = effective(d, row, secret_ref);
      if (!isDeepStrictEqual(current, settings) || owner.get(secret_ref, row.id) !== rev)
        throw denied();
      if (scope !== 'identity' && !live.get(row.id, secret_ref, row.external_id))
        throw new KodaError('integrations.not_connected');
      if (scope !== 'identity' && !d.policy.scopeEnabled('postgres', scope))
        throw new KodaError('integrations.scope_missing');
    },
    redact: (v) => d.secrets.redactor.redact(v).text,
  };
  return { integrationId: 'postgres', accountId: row.id, methodIndex, postgres, signal };
}
export async function probeIdentity(d: Deps, ctx: AccountContext) {
  if (ctx.integrationId !== 'postgres') return d.native.identity(ctx);
  if (!d.postgres) throw unavailable();
  return d.postgres.identity(ctx);
}
export async function reserveTransport(
  d: Deps,
  draft: Draft,
  accountId: string,
  roleCanWrite?: boolean | null,
) {
  const c = draft.ctx.postgres?.connection;
  if (!c) return;
  const signing = unlocked(d);
  const ref = draft.refs.connectionString;
  if (!ref) throw invalid();
  const prior = d.db.conn
    .prepare('SELECT secret_ref FROM integration_postgres WHERE account_id=?')
    .pluck();
  const previous = prior.get(accountId);
  const ticket = await signing.prepare([
    { table, key: accountId, op: previous ? 'update' : 'insert' },
  ]);
  const values = {
    secret_ref: ref,
    host: c.host,
    port: c.port,
    tls: c.tls,
    risk_accepted_at:
      c.tls === 'verify-full' || (c.tls === 'disable' && loopback(c.host)) ? null : d.clock.now(),
    timeout_seconds: c.timeoutSeconds,
    role_can_write: roleCanWrite == null ? null : Number(roleCanWrite),
  };
  return (tx: WriteTx) => {
    if (prior.get(accountId) !== previous) throw new KodaError('db.conflict');
    const mac = signing.macOf(table, accountId, values, tx, ticket);
    tx.conn
      .prepare(
        `INSERT INTO integration_postgres(account_id,secret_ref,host,port,tls,risk_accepted_at,timeout_seconds,role_can_write,mac)
   VALUES(@accountId,@secret_ref,@host,@port,@tls,@risk_accepted_at,@timeout_seconds,@role_can_write,@mac)
   ON CONFLICT(account_id) DO UPDATE SET secret_ref=excluded.secret_ref,host=excluded.host,port=excluded.port,tls=excluded.tls,
   risk_accepted_at=excluded.risk_accepted_at,timeout_seconds=excluded.timeout_seconds,role_can_write=excluded.role_can_write,mac=excluded.mac`,
      )
      .run({ ...values, accountId, mac });
    tx.afterCommit(() => d.postgres?.retire(accountId));
  };
}
