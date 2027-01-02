import { KodaError, isKodaError } from '../kernel';
import { agentChange, type AgentsContext } from './context';

/**
 * Signing the covered columns of new agents (L03 §5.14, L10 §2 `perm_mac`). Inserts commit
 * unsigned first, held at their defaults (`inserted`, R5840); then one covered write gives every
 * new row what was chosen for it and signs it. While the vault cannot sign, the rows stay at those
 * defaults: nothing unsigned may widen, and the next load finds nothing to report.
 */
export async function signNewAgents(ctx: AgentsContext, ids: readonly string[]): Promise<void> {
  const covered = ctx.covered;
  if (!covered || ids.length === 0 || !covered.unlocked()) return;
  try {
    const ticket = await covered.prepare(ids);
    ctx.db.write((tx) => {
      const signed = ids.filter((id) => ctx.store.get(id));
      for (const id of signed) covered.signNew(tx, id, ticket);
      if (signed.length > 0) {
        ctx.feed.append(
          tx,
          signed.map((id) => agentChange(id)),
        );
      }
    });
  } catch (error) {
    if (isKodaError(error) && error.code === 'vault.locked') return;
    ctx.logger.warn('new agents left at their defaults', { error });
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
