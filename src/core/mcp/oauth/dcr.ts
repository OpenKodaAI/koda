import { KODA_OAUTH_REDIRECTS } from '@koda/contracts/oauth';
import type { SecretRef } from '@koda/contracts/entities/vault';
import type { OAuthCallback, OAuthPolicy } from '../../provider-net';
import type { Client } from './clients';
import { endpoint, invalid, type AuthorizationIO, type Discovery } from './discovery';
import type { McpAuthorizationDeps } from './ports';
import { register } from './protocol';
import type { Registration } from './registration-cleanup';

/** The only places that a client's secret may be sent to. */
export function secretOrigins({ metadata: m }: Discovery) {
  return [m.token_endpoint, m.revocation_endpoint].flatMap((url) =>
    url ? [endpoint(url).origin] : [],
  );
}
export function dynamicRegistration(
  { db, secrets, ids }: McpAuthorizationDeps,
  save: (client: Client, redirects: readonly string[]) => Client,
) {
  async function keep(ownerId: string, value: string, label: string, allowedOrigins?: string[]) {
    const { ref } = (
      await secrets.api.setSecret(
        {
          kind: 'generic',
          label,
          ownerKind: 'mcp',
          ownerId,
          value,
          ...(allowedOrigins ? { allowedOrigins } : {}),
        },
        'system',
      )
    ).value;
    return ref;
  }
  return async function dcr(
    d: Discovery,
    io: AuthorizationIO,
    policy: OAuthPolicy,
    callback: OAuthCallback,
  ) {
    const url = d.metadata.registration_endpoint;
    if (!url) throw invalid();
    const origin = endpoint(d.resource).origin;
    const issuer = d.metadata.issuer;
    const redirects = callback.ephemeral ? [callback.uri] : [...KODA_OAUTH_REDIRECTS];
    const result = await register(io, url, redirects, d);
    const id = ids.next('oac');
    try {
      const issued: Registration['issued'] = result.secret
        ? {
            secret: await keep(id, result.secret, 'OAuth client', secretOrigins(d)),
            post: result.post,
            expiresAt: result.secretExpiresAt && result.secretExpiresAt * 1000,
          }
        : undefined;
      let ref: SecretRef | null = null;
      if (issued || result.management) {
        const value: Registration = {
          ...result.management,
          issued,
          client: result.client_id,
          issuer,
          origin,
          policy: { ...policy, allowedOrigins: [...policy.allowedOrigins] },
        };
        ref = await keep(id, JSON.stringify(value), 'OAuth registration');
      }
      const client = save(
        {
          id,
          issuer,
          method: 'dcr',
          client_id: result.client_id,
          bound_origin: origin,
          client_secret_ref: null,
          registration_access_token_ref: ref,
        },
        redirects,
      );
      return { ...client, issued };
    } catch (error) {
      db.write((tx) => secrets.store.deleteOwned(tx, 'mcp', id, 'system'));
      throw error;
    }
  };
}
