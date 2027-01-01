import type { IntegrationAccountDeps as Deps } from './ports';
import { load, type Account } from './views';
import { stored } from './credentials';
import type { AccountLifetime } from './lifetime';
import { isKodaError } from '../../kernel';
import { bounded } from './adoption';

export async function refreshGrant(
  d: Deps,
  lifetime: AccountLifetime,
  row: Account,
  check: (row: Account, actor: 'system') => Promise<void>,
  unlocked: () => boolean,
) {
  const { id } = row;
  const parent = lifetime.signal(id);
  const { entry, target } = stored(d, row);
  const binding = { entry, owner: { accountId: id }, resource: target.resource };
  try {
    await bounded(d.clock, parent, 15000, async (signal) => {
      const headers = await d.auth.headers(binding, signal);
      signal.throwIfAborted();
      if (row.auth_method !== 'device') return;
      // The standard header path may already have rotated a nearly expired token.
      if (unlocked() && load(d.db, id).grant_id === row.grant_id)
        await d.auth.refresh(binding, headers, signal);
    });
  } catch (error) {
    if (parent.aborted) return;
    if (!isKodaError(error) || error.code !== 'mcp.auth_required') throw error;
  }
  if (row.auth_method === 'device' && !parent.aborted && unlocked())
    await check(load(d.db, id), 'system');
}
