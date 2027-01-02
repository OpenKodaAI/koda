import type { SecretRef } from '@koda/contracts/entities/vault';
import type { Client } from './clients';
import { endpoint, type Discovery } from './discovery';
import type { McpAuthorizationDeps } from './ports';

interface Rows {
  find(sql: string, ...args: string[]): Client | undefined;
  save(client: Client): Client;
  hold(client: Client): Client;
  release(client: Client): Promise<void>;
}

/**
 * Google gives a desktop app a secret next to its public id, and asks for it with each token. A
 * build or a self-hoster that supplies such an app supplies that value too (L16 §5.3.1). It lives
 * in the vault like every other secret, and only the vendor's token and revocation endpoints can
 * get it. The client is kept like the app of a person, the one kind that may have a secret.
 */
export function suppliedSecrets(
  { db, ids, secrets, suppliedSecret }: McpAuthorizationDeps,
  rows: Rows,
) {
  async function store(ownerId: string, value: string, { metadata: m }: Discovery) {
    const allowedOrigins = [m.token_endpoint, m.revocation_endpoint].flatMap((url) =>
      url ? [endpoint(url).origin] : [],
    );
    const owner = { ownerKind: 'mcp', ownerId } as const;
    return (
      await secrets.api.setSecret(
        { kind: 'generic', label: 'OAuth client', ...owner, value, allowedOrigins },
        'system',
      )
    ).value.ref;
  }
  function holds(ref: SecretRef | null, value: string, d: Discovery) {
    const targetOrigin = endpoint(d.metadata.token_endpoint).origin;
    return !!ref && secrets.store.resolve(ref, { targetOrigin }) === value;
  }
  async function first(d: Discovery, clientId: string, value: string, origin: string) {
    const id = ids.next('oac');
    const ref = await store(id, value, d);
    return rows.hold(
      rows.save({
        id,
        issuer: d.metadata.issuer,
        method: 'byo',
        client_id: clientId,
        bound_origin: origin,
        client_secret_ref: ref,
        registration_access_token_ref: null,
      }),
    );
  }
  /** The vendor replaced the value and the file has the new one. */
  async function follow(client: Client, value: string, d: Discovery) {
    const ref = await store(client.id, value, d);
    db.write((tx) => {
      tx.conn
        .prepare('UPDATE mcp_oauth_clients SET client_secret_ref=? WHERE id=?')
        .run(ref, client.id);
      secrets.store.deleteOwned(tx, 'mcp', client.id, 'system', [ref]);
    });
    return { ...client, client_secret_ref: ref };
  }
  return async function supplied(d: Discovery, clientId: string): Promise<Client | undefined> {
    const value = suppliedSecret?.(clientId);
    if (!value) return undefined;
    const origin = endpoint(d.resource).origin;
    const found = rows.find(
      "issuer=? AND method='byo' AND bound_origin=? AND client_id=?",
      ...[d.metadata.issuer, origin, clientId],
    );
    if (!found) return first(d, clientId, value, origin);
    const client = rows.hold(found);
    try {
      if (holds(client.client_secret_ref, value, d)) return client;
      return await follow(client, value, d);
    } catch (error) {
      await rows.release(client);
      throw error;
    }
  };
}
