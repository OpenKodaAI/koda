import { idSchema } from '@koda/contracts/schemas/ids';
import type { WriteTx } from '../../db';
import { account, apiCredential, canCopy, type Account, type AccountKey } from './account';
import { draft } from './authorize';
import { credentialsOf, fieldsOf } from './lend';
import type { IntegrationHostDeps, IntegrationHostManager } from './ports';
import type { revocations } from './revocation';
import { reference, type HostCredential, type Row, type Rows } from './rows';

/** A credential of an account that the content of an install names. */
interface Named {
  row: Account;
  credential: HostCredential;
}
const isOf = (one: Pick<Row, 'accountId' | 'credential'>, { row, credential }: Named) =>
  one.accountId === row.accountId && one.credential === credential;

/**
 * The accounts of the automations that a host has (L16 §5.11, L24b §5.33.3). A copy gets its record
 * when an automation there names the account, and before its value goes. When no automation there
 * uses an account any more, its grant ends at the vendor and its entries leave the host.
 */
export function settling(
  deps: IntegrationHostDeps,
  rows: Rows,
  revoke: ReturnType<typeof revocations>,
): IntegrationHostManager['settle'] {
  const allowed = deps.db.conn.prepare<[], AccountKey>(
    `select id as accountId, integration_id as id from integration_accounts
      where allow_on_hosts = 1 and status = 'connected' order by id`,
  );
  const signal = new AbortController().signal;

  /** The record of this copy. It is the one from before when nothing about the credential changed. */
  function record(
    tx: WriteTx,
    hostId: string,
    mine: readonly Row[],
    { row, credential }: Named,
  ): void {
    const known = mine.find((one) => isOf(one, { row, credential }));
    if (known?.kind === 'copy' && known.ref === reference(known.id, row, hostId, credential)) {
      if (known.status === 'revoke_owed') rows.move(tx, known, 'push_owed');
      return;
    }
    // The former value stays owed: a person has to replace it at the vendor.
    if (known) {
      revoke.mark(tx, known, 'system');
      tx.conn
        .prepare('update integration_host_grants set account_id = null where id = ?')
        .run(known.id);
    }
    rows.insert(tx, draft(deps, row, { hostId: idSchema('hst').parse(hostId) }, credential));
  }

  return (hostId, refs) => {
    const mine = rows.list().filter((one) => one.hostId === hostId);
    const named = allowed.all().flatMap((key): Named[] => {
      const row = account(deps, key);
      const { fields } = fieldsOf(deps, key.accountId);
      const isNamed = canCopy(row) && credentialsOf(row, fields).some(({ ref }) => refs.has(ref));
      const api = apiCredential(row);
      return [
        ...(isNamed ? [{ row, credential: 'sign-in' as const }] : []),
        ...(api && refs.has(api.ref) ? [{ row, credential: 'api' as const }] : []),
      ];
    });
    const unused = mine.filter(
      ({ kind, status, accountId, credential }) =>
        accountId !== null &&
        // A grant that is not there yet waits for its first automation.
        (status === 'active' || (kind === 'copy' && status === 'push_owed')) &&
        !named.some((one) => isOf({ accountId, credential }, one)) &&
        deps.link?.uses?.(hostId, accountId, credential) === false,
    );
    if (named.length === 0 && unused.length === 0) return;
    deps.db.write((tx) => {
      for (const one of named) record(tx, hostId, mine, one);
      for (const row of unused) if (row.kind === 'copy') revoke.mark(tx, row, 'system');
    });
    for (const { id, kind } of unused)
      // The row says that it is owed, so one that fails is done the next time.
      if (kind === 'oauth-grant') revoke.revokeHost(id, signal).catch(() => undefined);
  };
}
