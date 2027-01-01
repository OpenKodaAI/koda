import { KodaError, isKodaError } from '../kernel';
import type { AgentsContext } from './context';

/**
 * Signing the covered columns of new agents (L03 §5.14, L10 §2 `perm_mac`). Inserts commit
 * unsigned first (a row at or below its defaults loads as it is; a wider one is not trusted above
 * `ask` until signed), then one covered write signs every new row. While the vault cannot sign,
 * the rows stay unsigned: L09 §5.19 caps them and M's load resets a wider one at the next unlock.
 */
export async function signNewAgents(ctx: AgentsContext, ids: readonly string[]): Promise<void> {
  const covered = ctx.covered;
  if (!covered || ids.length === 0 || !covered.unlocked()) return;
  try {
    const ticket = await covered.prepare(ids);
    ctx.db.write((tx) => {
      for (const id of ids) {
        if (ctx.store.get(id)) covered.signNew(tx, id, ticket);
      }
    });
  } catch (error) {
    if (isKodaError(error) && error.code === 'vault.locked') return;
    ctx.logger.warn('new agents left unsigned', { error });
  }
}

const MODE_RANK = ['plan', 'ask', 'auto-edit', 'full-access'];

/**
 * L10 §2, contract `agents.create` / `duplicate`: covered columns above their defaults cannot be
 * written while the vault is locked (`vault.locked`): nothing unsigned may widen.
 */
export function refuseWiderWhileLocked(
  ctx: AgentsContext,
  p: {
    mode: string;
    send: boolean;
    spend: boolean;
    delete: boolean;
    publish: boolean;
    audience: string;
  },
): void {
  if (!ctx.covered?.locked()) return;
  const wider =
    MODE_RANK.indexOf(p.mode) > MODE_RANK.indexOf('ask') ||
    p.send ||
    p.spend ||
    p.delete ||
    p.publish ||
    p.audience !== 'only-me';
  if (wider) throw new KodaError('vault.locked');
}
