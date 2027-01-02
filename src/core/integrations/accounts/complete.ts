import type { Principal } from '@koda/contracts/principal';
import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import type { IntegrationIdentity } from '../ports';
import { twin } from './adoption';
import { context, type stored } from './credentials';
import { isMcp } from './destination';
import { unverified } from './identify';
import type { IntegrationAccountDeps as Deps, Preview } from './ports';
import { probeIdentity } from './postgres';
import type { Account } from './views';

/** What a check found out about an account, and what is left to write down. */
export interface Seen {
  identity?: IntegrationIdentity | undefined;
  preview?: Preview | undefined;
}
/** Asks who the account is. A server that was never reached after the sign-in is staged now. */
export async function see(
  d: Deps,
  row: Account,
  { entry, method, target }: ReturnType<typeof stored>,
  signal: AbortSignal,
  unlocked: () => boolean,
): Promise<Seen> {
  const ctx = await context(d, row, signal);
  signal.throwIfAborted();
  if (!unlocked()) throw new KodaError('vault.locked');
  if (!isMcp(entry, method)) return { identity: await probeIdentity(d, ctx) };
  if (d.mcp.ready?.(row.id) !== false)
    return { identity: (await d.mcp.test(ctx, target.resource, signal)) ?? undefined };
  const preview = await d.mcp.stage(ctx, target.resource, {
    principal: 'local-desktop',
    clientId: row.id,
    signal,
  });
  if (!signal.aborted) return { identity: preview.identity, preview };
  await preview.close();
  throw new KodaError('net.timeout');
}
/** Finishes the connection that the sign-in began (L16 §5.8), and says whether there was anything. */
export function complete(d: Deps, row: Account, seen: Seen) {
  const { identity, preview } = seen;
  const first = identity && unverified(row) && identity.externalId !== row.external_id;
  if (!first && !preview) return false;
  d.db.write((tx) => {
    preview?.commit(tx, row.id);
    if (first && !twin(d, row.integration_id, identity.externalId, row.base_url)) {
      // The name of an MCP account is the person's own. The one of an API was a stand-in.
      const { name, handle } = preview ? row : identity;
      tx.conn
        .prepare('UPDATE integration_accounts SET external_id=?,name=?,handle=? WHERE id=?')
        .run(identity.externalId, name, handle, row.id);
    }
  });
  return true;
}
/** From here on the account is as good as one that was connected in one go. */
export function announce(d: Deps, row: Account, actor: Principal) {
  const link = { integrationId: row.integration_id, accountId: row.id, actor };
  d.db.write((tx) => publishEvent(d, tx, 'integration.account_reconnected', actor, link));
}
