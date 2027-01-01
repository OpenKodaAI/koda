import { createHash, timingSafeEqual } from 'node:crypto';
import type { SecretRef } from '@koda/contracts/entities/vault';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { invalid } from './discovery';
import type { McpAuthorizationDeps } from './ports';

export function clientSecrets({ db, secrets, ids }: McpAuthorizationDeps) {
  const { store } = secrets;
  function claim(tx: WriteTx, ownerId: string, formId: string, allowedOrigins: readonly string[]) {
    const refs = Object.values(
      store.claimForm(tx, formId, { ownerKind: 'mcp', ownerId }, { allowedOrigins }),
    );
    if (refs.length !== 1 || !refs[0]) throw invalid();
    return refs[0];
  }
  function verify(original: SecretRef | null, formId: string, targetOrigin: string) {
    const digest = (ref: SecretRef) =>
      createHash('sha256').update(store.resolve(ref, { targetOrigin })).digest();
    const matches = db.write((tx) => {
      // A duplicate form has its own owner so retiring it cannot delete a shared credential.
      const id = ids.next('oac');
      const candidate = claim(tx, id, formId, [targetOrigin]);
      const same = original && timingSafeEqual(digest(original), digest(candidate));
      if (store.deleteOwned(tx, 'mcp', id, 'system') !== 1) throw invalid();
      return same;
    });
    if (!matches) throw new KodaError('db.conflict');
  }
  return { claim, verify };
}
