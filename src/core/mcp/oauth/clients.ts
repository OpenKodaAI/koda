import { registrationCleanup, type Registration } from './registration-cleanup';
import * as z from 'zod';
import { KODA_CIMD_URL, KODA_OAUTH_REDIRECTS, oauthClientDocument } from '@koda/contracts/oauth';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import type { OAuthCallback, OAuthPolicy } from '../../provider-net';
import { clientSecrets } from './client-secret';
import { dynamicRegistration, secretOrigins } from './dcr';
import { endpoint, invalid, sameSite, type Discovery, type AuthorizationIO } from './discovery';
import type { Flow } from './flow';
import type { McpAuthorizationDeps } from './ports';
import { suppliedSecrets } from './supplied-secret';

const clientSchema = z.object({
  id: z.string(),
  issuer: z.string(),
  method: z.enum(['preregistered', 'cimd', 'byo', 'dcr']),
  client_id: z.string(),
  client_secret_ref: SecretRefSchema.nullable(),
  registration_access_token_ref: SecretRefSchema.nullable(),
  bound_origin: z.string().nullable(),
});
export type Client = z.infer<typeof clientSchema> & {
  /** The secret that the vendor gave at registration (RFC 7591). The person never sees it. */
  issued?: Registration['issued'];
};
type Selection = {
  clientId?: string | undefined;
  catalogue: boolean;
  bound: boolean;
  byo: boolean;
};
export function clients(deps: McpAuthorizationDeps) {
  const { db } = deps;
  const secret = clientSecrets(deps);
  const leases = new Map<string, number>();
  const inFlight = new Map<string, Promise<Client>>();

  function find(sql: string, ...args: string[]) {
    const row = db.conn.prepare('SELECT * FROM mcp_oauth_clients WHERE ' + sql).get(...args);
    return row ? clientSchema.parse(row) : undefined;
  }
  function hold(client: Client) {
    leases.set(client.id, (leases.get(client.id) ?? 0) + 1);
    return client;
  }
  const { cleanup, release, forget, registration } = registrationCleanup(deps, leases, find);
  function save(c: Client, redirects: readonly string[], formId?: string) {
    return db.write((tx) => {
      if (formId) c.client_secret_ref = secret.claim(tx, c.id, formId, redirects);
      tx.conn
        .prepare(
          'INSERT INTO mcp_oauth_clients(id,issuer,method,client_id,bound_origin,client_secret_ref,registration_access_token_ref,redirect_uris_json,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        )
        .run(
          c.id,
          c.issuer,
          c.method,
          c.client_id,
          c.bound_origin,
          c.client_secret_ref,
          c.registration_access_token_ref,
          JSON.stringify(formId ? KODA_OAUTH_REDIRECTS : redirects),
          deps.clock.now(),
        );
      return c;
    });
  }
  const dcr = dynamicRegistration(deps, save);
  function publicClient(issuer: string, method: 'preregistered' | 'cimd', clientId: string) {
    return hold(
      find('issuer=? AND method=? AND client_id=?', issuer, method, clientId) ??
        save(
          {
            id: deps.ids.next('oac'),
            issuer,
            method,
            client_id: clientId,
            bound_origin: null,
            client_secret_ref: null,
            registration_access_token_ref: null,
          },
          KODA_OAUTH_REDIRECTS,
        ),
    );
  }
  /**
   * A registration of this server that still works, as far as Koda can tell. Vendors drop old ones
   * without a word, and the sign-in would then end on a page of the vendor. So a grant that expired
   * does not hand its registration on.
   */
  function reusable(issuer: string, origin: string) {
    const found = find(
      `issuer=? AND method='dcr' AND bound_origin=? AND redirect_uris_json=?
 AND NOT EXISTS(SELECT 1 FROM mcp_oauth_grants g WHERE g.client_id=mcp_oauth_clients.id AND g.status='expired')
 ORDER BY created_at DESC`,
      issuer,
      origin,
      JSON.stringify(KODA_OAUTH_REDIRECTS),
    );
    if (!found) return undefined;
    try {
      const issued = registration(found)?.issued;
      if (issued?.expiresAt && issued.expiresAt <= deps.clock.now()) return undefined;
      return { ...found, issued };
    } catch {
      return undefined;
    }
  }
  async function dynamic(
    d: Discovery,
    io: AuthorizationIO,
    policy: OAuthPolicy,
    callback: OAuthCallback,
    origin: string,
  ) {
    const issuer = d.metadata.issuer;
    if (callback.ephemeral) return hold(await dcr(d, io, policy, callback));
    const existing = reusable(issuer, origin);
    if (existing) return hold(existing);
    const key = JSON.stringify([issuer, origin]);
    const pending = inFlight.get(key) ?? dcr(d, io, policy, callback);
    inFlight.set(key, pending);
    try {
      return hold(await pending);
    } finally {
      inFlight.delete(key);
    }
  }
  function preferred(d: Discovery, opt: Selection) {
    const { issuer, client_id_metadata_document_supported } = d.metadata;
    if (opt.bound && opt.clientId) return { method: 'preregistered' as const, id: opt.clientId };
    const cimd = KODA_CIMD_URL ?? (__KODA_TEST_HOOKS__ ? deps.testCimdUrl : undefined);
    const permitted = opt.catalogue ? opt.bound : sameSite(d.resource, issuer);
    if (cimd && permitted && client_id_metadata_document_supported)
      return { method: 'cimd' as const, id: oauthClientDocument(cimd).client_id };
    return undefined;
  }
  async function select(
    flow: Flow,
    d: Discovery,
    io: AuthorizationIO,
    policy: OAuthPolicy,
    callback: OAuthCallback,
    opt: Selection,
  ) {
    const origin = endpoint(d.resource).origin;
    if (!opt.byo) {
      const fixed = !callback.ephemeral && preferred(d, opt);
      if (fixed) return publicClient(d.metadata.issuer, fixed.method, fixed.id);
      if (d.metadata.registration_endpoint) return dynamic(d, io, policy, callback, origin);
    }
    return byo(flow, d, origin);
  }
  async function byo(flow: Flow, d: Discovery, origin: string) {
    const issuer = d.metadata.issuer;
    const supplied = await flow.wait({
      state: 'needs-client',
      issuerOrigin: endpoint(issuer).origin,
    });
    flow.signal.throwIfAborted();
    if (!supplied) throw invalid();
    flow.notify({ state: 'registering' });
    const found = find(
      "issuer=? AND method='byo' AND bound_origin=? AND client_id=?",
      issuer,
      origin,
      supplied.clientId,
    );
    const tokenOrigin = endpoint(d.metadata.token_endpoint).origin;
    if (found) {
      if (supplied.secretFormId)
        secret.verify(found.client_secret_ref, supplied.secretFormId, tokenOrigin);
      return hold(found);
    }
    return hold(
      save(
        {
          id: deps.ids.next('oac'),
          issuer,
          method: 'byo',
          client_id: supplied.clientId,
          bound_origin: origin,
          client_secret_ref: null,
          registration_access_token_ref: null,
        },
        supplied.secretFormId ? secretOrigins(d) : KODA_OAUTH_REDIRECTS,
        supplied.secretFormId,
      ),
    );
  }
  const supplied = suppliedSecrets(deps, {
    ...{ find, hold, release },
    save: (client) => save(client, KODA_OAUTH_REDIRECTS),
  });
  return {
    async select(...input: Parameters<typeof select>) {
      const [, d, , , , { bound, byo, clientId }] = input;
      const own = bound && !byo && clientId ? await supplied(d, clientId) : undefined;
      return own ?? select(...input);
    },
    retain(id: string) {
      const client = find('id=?', id);
      if (!client) throw invalid();
      return hold(client);
    },
    release,
    cleanup,
    forget,
    preRegistered: (issuer: string, clientId: string) =>
      publicClient(issuer, 'preregistered', clientId),
  };
}
