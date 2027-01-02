import * as z from 'zod';
import { SecretRefSchema } from '@koda/contracts/entities/vault';
import type { WriteTx } from '../../db';
import { endpoint, invalid } from './discovery';
import type { Client } from './clients';
import type { McpAuthorizationDeps } from './ports';

const management = z.strictObject({
  client: z.string(),
  /** Where the vendor takes the registration back. Most give no such address. */
  uri: z.string().optional(),
  token: z.string().optional(),
  /** The secret that the vendor gave this registration, and where the vendor wants to see it. */
  issued: z
    .strictObject({
      secret: SecretRefSchema,
      post: z.boolean(),
      expiresAt: z.int().optional(),
    })
    .optional(),
  origin: z.string(),
  issuer: z.string(),
  policy: z.strictObject({
    kind: z.literal('mcp-oauth'),
    serverOrigin: z.string().optional(),
    allowedOrigins: z.array(z.string()),
  }),
});

export type Registration = z.infer<typeof management>;

export function registrationCleanup(
  { db, secrets, net }: McpAuthorizationDeps,
  leases: Map<string, number>,
  find: (sql: string, ...args: string[]) => Client | undefined,
) {
  function busy(id: string) {
    return (
      leases.has(id) ||
      db.conn
        .prepare(
          'SELECT 1 FROM mcp_oauth_grants WHERE client_id=? UNION ALL SELECT 1 FROM integration_accounts WHERE client_id=?',
        )
        .get(id, id)
    );
  }
  function forget(tx: WriteTx, id: string) {
    if (busy(id)) return false;
    const deleted = tx.conn.prepare('DELETE FROM mcp_oauth_clients WHERE id=?').run(id).changes;
    if (deleted) secrets.store.deleteOwned(tx, 'mcp', id, 'system');
    return !!deleted;
  }
  function removeLocal(c: Client) {
    return db.write((tx) => forget(tx, c.id));
  }
  function registration(c: Client) {
    const ref = c.registration_access_token_ref;
    if (!ref) return undefined;
    const data = management.parse(JSON.parse(secrets.store.resolve(ref)));
    if (data.client !== c.client_id || data.issuer !== c.issuer || data.origin !== c.bound_origin)
      throw invalid();
    return data;
  }
  function managementRequest(c: Client, signal: AbortSignal) {
    const data = registration(c);
    if (!data?.uri || !data.token) return undefined;
    const request = new Request(endpoint(data.uri), {
      method: 'DELETE',
      headers: { authorization: 'Bearer ' + data.token },
      signal,
    });
    return { request, policy: data.policy };
  }
  async function unregister(c: Client, signal: AbortSignal) {
    try {
      const operation = managementRequest(c, signal);
      if (!removeLocal(c)) return false;
      if (!operation) return true;
      const response = await net.send(operation.request, operation.policy);
      await response.body?.cancel();
      return response.ok;
    } catch {
      removeLocal(c);
      return false;
    }
  }
  async function cleanup(id: string, signal: AbortSignal) {
    const c = find('id=?', id);
    if (!c || busy(id)) return true;
    return unregister(c, signal);
  }
  async function release(c: Client) {
    const count = (leases.get(c.id) ?? 1) - 1;
    if (count) {
      leases.set(c.id, count);
      return;
    }
    leases.delete(c.id);
    await cleanup(c.id, new AbortController().signal);
  }
  return { cleanup, release, forget, registration };
}
