import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db } from '../db';
import { KodaError } from '../kernel';
import { distinctEntries, ownerTopic, vaultTopic, type Emitter } from './emit';
import { secretPayload, type SecretStoreImpl } from './secret-store';

/**
 * `secrets.setAllowOnHosts` (L03 §5.3): whether the browser of a host may get one value of a
 * sign-in for one fill. Only this computer changes it. Turning it on shows the risk in a window of
 * the system, which neither an agent nor a renderer can answer.
 */
export function createAllowOnHosts(deps: {
  db: Db;
  feed: ChangeFeed;
  emit: Emitter;
  store: Pick<SecretStoreImpl, 'require'>;
  confirm(titleKey: string, detailKey: string, params: Record<string, string>): Promise<boolean>;
}) {
  const { db, feed, store, confirm } = deps;

  function signIn(id: string) {
    const row = store.require(id);
    if (row.kind !== 'login') throw new KodaError('secret.kind_not_host_allowed');
    return row;
  }

  return async function setAllowOnHosts(
    { id, allow }: { id: string; allow: boolean },
    principal: Principal,
  ): Promise<{ value: { ok: true }; changeSeq: number }> {
    if (principal !== 'local-desktop')
      throw new KodaError('rpc.forbidden', { params: { reason: 'principal' } });
    const wanted = allow ? 1 : 0;
    const same = () => ({ value: { ok: true as const }, changeSeq: feed.head() });
    const { label, allow_on_hosts: now } = signIn(id);
    if (now === wanted) return same();
    if (allow) {
      const yes = await confirm('computer.vault_on_host_title', 'computer.vault_on_host_risk', {
        label,
      });
      if (!yes) throw new KodaError('rpc.cancelled');
    }
    const changeSeq = db.write((tx) => {
      // It may have been replaced or changed while the window was open.
      const row = signIn(id);
      if (row.allow_on_hosts === wanted) return feed.head();
      tx.conn
        .prepare('update secrets set allow_on_hosts = ?, rev = rev + 1 where id = ?')
        .run(wanted, id);
      const payload = { ...secretPayload(row), allowOnHosts: allow };
      deps.emit.emit(tx, 'secret.updated', principal, payload, { kind: 'secret', id });
      return feed.append(
        tx,
        distinctEntries([vaultTopic(id), ownerTopic(row.owner_kind, row.owner_id)]),
      );
    });
    return { value: { ok: true }, changeSeq };
  };
}
export type SetAllowOnHosts = ReturnType<typeof createAllowOnHosts>;
