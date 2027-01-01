import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { KodaError, isKodaError } from '../kernel';
import type { SettingsCoveredWrites } from './ports';
import type { PlannedWrite } from './writes';

/** What the commit does for the covered rows of one batch of writes. */
export interface CoveredCommit {
  /** Keys the commit must not write itself (narrowed in the overlay while locked). */
  skip: ReadonlySet<string>;
  /** Inside the commit's transaction, after the rows were written. */
  inTx(tx: WriteTx): void;
}

const NONE: CoveredCommit = { skip: new Set(), inTx: () => undefined };

/**
 * L03 §5.14 for the workspace `guardrails.*` keys of a batch (L09 §2.5): signed when the vault is
 * unlocked; locked, every change must narrow and goes to the overlay, else `vault.locked`.
 */
export async function coveredCommit(
  port: SettingsCoveredWrites | undefined,
  plans: readonly PlannedWrite[],
  principal: Principal,
): Promise<CoveredCommit> {
  if (!port) return NONE;
  const covered = plans.filter((p) => p.scope === 'workspace' && port.covers(p.key));
  if (covered.length === 0) return NONE;
  if (port.unlocked()) {
    try {
      const ticket = await port.prepare(
        covered.map((p) => ({ key: p.key, op: p.isDefault ? 'delete' : 'update' })),
      );
      return {
        skip: new Set(),
        inTx(tx) {
          let signed = false;
          for (const p of covered) {
            if (p.isDefault) continue;
            port.sign(tx, p.key, ticket);
            signed = true;
          }
          if (!signed) port.apply(tx, ticket);
        },
      };
    } catch (error) {
      if (!(isKodaError(error) && error.code === 'vault.locked')) throw error;
    }
  }
  for (const p of covered) {
    if (!port.narrows(p.key, p.previous, p.value)) throw new KodaError('vault.locked');
  }
  return {
    skip: new Set(covered.map((p) => p.key)),
    inTx(tx) {
      for (const p of covered) port.narrow(tx, p.key, p.value, principal);
    },
  };
}
