import { acceptsDeviceClient } from '@koda/contracts/security/credential-check';
import { draftPostgres, storedTarget, postgresContext } from './postgres';
import * as z from 'zod';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import {
  ConnectionOptionsSchema,
  ConnectModeSchema,
  type ConnectMethod,
  type ConnectionOptions,
} from '@koda/contracts/entities/integrations';
import { forge, originOf, destination, configureDevice } from './destination';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { IntegrationAccountDeps as Deps, AccountContext } from './ports';
import { load, type Account } from './views';
import { revokeSlackUserToken, slackApi, slackUserToken } from '../../mcp';
import { bearer } from './oauth';
import { invalid, unavailable, type Start, type Connection } from './flow';

const fieldsSchema = z.record(z.string(), SecretRefSchema);
type Fields = z.infer<typeof fieldsSchema>;
export function primaryRef(refs: Fields) {
  return refs.token ?? Object.values(refs)[0] ?? null;
}
function peek(d: Deps, id: string | undefined, byo: boolean): Fields {
  if (!id) return {};
  const purpose = d.db.conn
    .prepare("SELECT purpose_key FROM secure_forms WHERE id=? AND origin='ui'")
    .pluck()
    .get(id);
  if (purpose !== (byo ? 'integrations.client' : 'integrations.connect')) throw invalid();
  const fields = fieldsSchema.parse(d.secrets.store.peekForm(id));
  const free = d.db.conn.prepare(
    "SELECT 1 FROM secrets WHERE 'secret://'||id=? AND owner_kind IS NULL AND owner_id IS NULL AND requested_by_agent IS NULL",
  );
  if (!Object.values(fields).every((ref) => free.get(ref))) throw invalid();
  if (byo && (!fields.clientSecret || Object.keys(fields).length !== 1)) throw invalid();
  return fields;
}
function fits(method: ConnectMethod, fields: Fields) {
  const expected = method.fields?.filter((f) => f.secret) ?? [];
  if (method.type === 'byo-oauth' && !Object.keys(fields).length) return true;
  return expected.length === Object.keys(fields).length && expected.every((f) => !!fields[f.name]);
}
function resolve(d: Deps, refs: Fields, origin: string | undefined, accountId?: string) {
  const matches = d.db.conn.prepare(
    "SELECT 1 FROM secrets WHERE 'secret://'||id=? AND owner_kind='account' AND owner_id=?",
  );
  return Object.fromEntries(
    Object.entries(refs).map(([name, ref]) => {
      // A host has no secret of its own to own. It reads only what came for a run.
      if (accountId && !d.secrets.held && !matches.get(ref, accountId))
        throw new KodaError('secret.not_found');
      return [name, d.secrets.store.resolve(ref, origin ? { targetOrigin: origin } : {})];
    }),
  );
}
function credentialOrigin(id: string, method: string, origin: string | undefined) {
  return id === 'zoom' && method === 'client-credentials' ? 'https://zoom.us' : origin;
}
function validateSecretUrl(value: string | undefined, origin: string | undefined) {
  if (value === undefined) return;
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new KodaError('integrations.host_not_allowed');
}
function options(d: Deps, start: Start) {
  const input = ConnectionOptionsSchema.parse(start.input ?? {});
  if (start.mode.kind !== 'reconnect') return input;
  const old = load(d.db, start.mode.accountId, start.id);
  if (input.region && old.region !== input.region)
    throw new KodaError('integrations.account_mismatch');
  if (input.baseUrl && originOf(input.baseUrl) !== old.base_url)
    throw new KodaError('integrations.account_mismatch');
  if (old.region && !input.region) input.region = old.region;
  if (old.base_url && start.id === 'shopify') {
    const shop = new URL(old.base_url).hostname.split('.')[0];
    if (input.account && input.account !== shop)
      throw new KodaError('integrations.account_mismatch');
    input.account = shop;
  }
  if (old.base_url && forge(start.id) && !input.baseUrl) input.baseUrl = old.base_url;
  return input;
}
function selected(
  m: ConnectMethod,
  method: Start['method'],
  input: ConnectionOptions,
  refs: Fields,
) {
  return (
    m.type === method && m.available && acceptsDeviceClient(m, input.clientId) && fits(m, refs)
  );
}
export async function prepare(d: Deps, start: Start, flow: Pick<Connection, 'caller' | 'signal'>) {
  const { id, mode } = start;
  const entry = d.catalogue.get(id);
  const input = options(d, start);
  const byo = start.method === 'byo-oauth';
  const refs = peek(d, input.secretFormId, byo);
  const methods = await d.catalogue.methods(id, ConnectModeSchema.parse(mode), {
    ...flow.caller,
    signal: flow.signal,
  });
  flow.signal.throwIfAborted();
  const methodIndex = methods.findIndex((m) => selected(m, start.method, input, refs));
  const method = entry.auth[methodIndex];
  if (!method || method.type !== start.method) throw unavailable();
  if (input.clientId && !['device', 'byo-oauth'].includes(method.type)) throw invalid();
  if (byo && input.secretFormId && !input.clientId) throw invalid();
  configureDevice(entry, method, input);
  const pg = id === 'postgres' ? draftPostgres(d, input, refs.connectionString) : undefined;
  const target = pg?.target ?? destination(entry, method, input, d.policy);
  const accountId = mode.kind === 'reconnect' ? mode.accountId : d.ids.next('acc');
  const fields: Record<string, string> =
    byo || pg ? {} : resolve(d, refs, credentialOrigin(id, method.type, target.origin));
  validateSecretUrl(fields.url, target.origin);
  const ctx: AccountContext = {
    postgres: pg?.postgres,
    integrationId: id,
    accountId,
    methodIndex,
    region: input.region,
    configuredOrigin: target.configuredOrigin,
    fields,
    token: fields.token,
    signal: flow.signal,
  };
  return { entry, method, ctx, input, target, refs, mode };
}
export type Draft = Awaited<ReturnType<typeof prepare>>;
export function claim(d: Deps, tx: WriteTx, draft: Draft, accountId: string) {
  const { input, method, target, refs } = draft;
  if (
    input.secretFormId &&
    method.type !== 'byo-oauth' &&
    JSON.stringify(peek(d, input.secretFormId, false)) !== JSON.stringify(refs)
  )
    throw invalid();
  d.secrets.store.deleteOwned(tx, 'account', accountId, 'local-desktop');
  if (!input.secretFormId || method.type === 'byo-oauth') return {};
  const origin = credentialOrigin(draft.entry.id, method.type, target.origin);
  const allowedOrigins = origin ? [origin] : [];
  if (method.type === 'token' && slackUserToken(draft.entry.id, target.resource))
    allowedOrigins.push(slackApi);
  const bound = d.secrets.store.claimForm(
    tx,
    input.secretFormId,
    { ownerKind: 'account', ownerId: accountId },
    allowedOrigins.length ? { allowedOrigins } : {},
  );
  if (JSON.stringify(bound) !== JSON.stringify(refs)) throw invalid();
  return bound;
}
const whatsappFields = ['phoneNumberId', 'appSecret'];
const details = z.object({ method_index: z.int(), fields_json: z.string() });
export function stored(d: Deps, row: Account) {
  const entry = d.catalogue.get(row.integration_id);
  const found = details.parse(
    d.db.conn
      .prepare('SELECT * FROM integration_connection_details WHERE account_id=?')
      .get(row.id),
  );
  const method = entry.auth[found.method_index];
  if (!method || method.type !== row.auth_method) throw unavailable();
  const refs = fieldsSchema.parse(JSON.parse(found.fields_json));
  if (method.type === 'token') {
    const names = [
      'token',
      ...(entry.id === 'bitbucket' ? ['email'] : []),
      ...(entry.id === 'whatsapp' ? whatsappFields : []),
      ...Object.values('extraHeaders' in method ? (method.extraHeaders ?? {}) : {}),
    ];
    // An account from before the bridge has the token alone. It has to be connected again.
    if (entry.id === 'whatsapp' && whatsappFields.some((key) => !refs[key]))
      throw new KodaError('integrations.account_expired', { params: { reason: 'refresh_failed' } });
    if (names.length !== Object.keys(refs).length || names.some((key) => !refs[key]))
      throw unavailable();
  }
  if (primaryRef(refs) !== row.secret_ref) throw new KodaError('secret.not_found');
  if (entry.id === 'postgres')
    return {
      target: storedTarget(d, row, refs.connectionString),
      refs,
      methodIndex: found.method_index,
      entry,
      method,
    };
  const target = destination(
    entry,
    method,
    {
      region: row.region ?? undefined,
      account:
        entry.id === 'shopify' && row.base_url
          ? new URL(row.base_url).hostname.split('.')[0]
          : undefined,
      baseUrl: forge(entry.id) ? (row.base_url ?? undefined) : undefined,
    },
    d.policy,
  );
  return { target, refs, methodIndex: found.method_index, entry, method };
}
export function revokeMcpToken(
  d: Deps,
  row: Account,
  details: ReturnType<typeof stored>,
  signal: AbortSignal,
) {
  const { entry, method, target, refs } = details;
  if (method.type !== 'token' || !slackUserToken(entry.id, target.resource)) return false;
  const { token } = resolve(d, refs, slackApi, row.id);
  return token ? revokeSlackUserToken(d.net, token, signal) : false;
}
export async function context(
  d: Deps,
  row: Account,
  signal?: AbortSignal,
): Promise<AccountContext> {
  signal?.throwIfAborted();
  const { refs, target, entry, methodIndex } = stored(d, row);
  if (entry.id === 'postgres') return postgresContext(d, row, methodIndex, signal);
  const fields = resolve(
    d,
    refs,
    credentialOrigin(entry.id, row.auth_method, target.origin),
    row.id,
  );
  validateSecretUrl(fields.url, target.origin);
  const token = row.grant_id
    ? bearer(
        await d.auth.headers(
          { resource: target.resource, owner: { accountId: row.id }, entry },
          signal,
        ),
      )
    : fields.token;
  signal?.throwIfAborted();
  load(d.db, row.id, entry.id);
  return {
    accountId: row.id,
    integrationId: entry.id,
    methodIndex,
    configuredOrigin: target.configuredOrigin,
    region: row.region ?? undefined,
    fields,
    token,
    signal,
  };
}
export function connected(d: Pick<Deps, 'db'>, id: string) {
  const row = load(d.db, id);
  if (row.status !== 'connected') throw new KodaError('integrations.account_expired');
  return row;
}
