import type { ProvidersContext } from './context';
import { keyOriginOf } from './connections';

/**
 * L04 §7, L03 §5.4: a stored API key is bound in the vault to its connection's origin. Keys saved
 * before the binding existed (M2 before its adversarial fixes) have `allowed_origins = NULL`, so
 * the vault would hand them to any origin. The origin is the connection's effective base URL as
 * provider-net derives it (the brand's default when `base_url` is null; the test build's fake
 * server base), which stored data alone cannot give a SQL migration. So the providers module binds
 * them at start, once per unbound key, to the origin it would send the key to now; a key already
 * bound is never re-bound. `updateConnection` refuses moving a keyed connection to another
 * origin, so that origin is the one the user entered the key for.
 */
export function bindLegacyKeys(ctx: ProvidersContext): number {
  let bound = 0;
  for (const row of ctx.store.connections()) {
    const keyed = ctx.store
      .credentials(row.id)
      .filter((c) => c.kind === 'api-key' && c.secret_id !== null);
    if (keyed.length === 0) continue;
    let origin: string;
    try {
      origin = keyOriginOf(ctx, row);
    } catch (error) {
      // A connection without a usable base URL sends nowhere; its key stays as it is.
      ctx.logger.warn('provider key not bound to an origin', { connectionId: row.id, error });
      continue;
    }
    bound += ctx.db.write((tx) =>
      keyed.reduce(
        (n, c) =>
          n + ctx.secrets.bindUnbound(tx, { ownerKind: 'provider', ownerId: c.id }, [origin]),
        0,
      ),
    );
  }
  if (bound > 0) ctx.logger.info('provider keys bound to their origin', { count: bound });
  return bound;
}
