import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { GrantDeps } from './ports';
import { changed, notify, off, requireAccount, table } from './store';

function retiring(conn: WriteTx['conn'], id: string, accountId: string) {
  return conn
    .prepare<[string, string, string, string], { key: string; agent_id: string }>(
      `select grant_key as "key", agent_id from integration_grants g where g.integration_id=?
 and (not exists(select 1 from integration_accounts where integration_id=g.integration_id and id<>?)
 or (exists(select 1 from integration_account_agents l where l.agent_id=g.agent_id and l.account_id=?)
 and not exists(select 1 from integration_account_agents l join integration_accounts a on a.id=l.account_id
 where l.agent_id=g.agent_id and a.integration_id=g.integration_id and a.id<>?))) order by grant_key`,
    )
    .all(id, accountId, accountId, accountId);
}
export function removal(deps: GrantDeps) {
  return function removeAccount<T>(
    id: string,
    accountId: string,
    actor: Principal,
    commit: (tx: WriteTx) => T,
  ) {
    const keys = (conn: WriteTx['conn']) => {
      const keys: { table: string; key: string }[] = retiring(conn, id, accountId).map(
        ({ key }) => ({ table, key }),
      );
      if (
        id === 'postgres' &&
        conn.prepare('SELECT 1 FROM integration_postgres WHERE account_id=?').get(accountId)
      )
        keys.push({ table: 'integration_postgres', key: accountId });
      return keys;
    };
    return deps.signing.remove(keys, actor, (tx) => {
      requireAccount(deps.db, id, accountId);
      const remove = tx.conn.prepare('delete from integration_grants where grant_key=?');
      for (const row of retiring(tx.conn, id, accountId)) {
        remove.run(row.key);
        notify(deps, tx, id, off(row.agent_id), actor, true);
      }
      changed(deps, tx, id);
      const result = commit(tx);
      if (tx.conn.prepare('select 1 from integration_accounts where id=?').get(accountId))
        throw new KodaError('db.conflict');
      return result;
    });
  };
}
