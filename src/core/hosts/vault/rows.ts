import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import type { VaultRow, VaultWant } from './ports';

/** `host_vault_index` (L24b §2.4): what a host has or should have. It holds references only. */

const Scope = z.array(z.string());
type Stored = Omit<VaultRow, 'scope'> & { scope: string };
const SELECT = `select ref, kind, scope_json as scope, pushed_at as pushedAt,
  expires_at as expiresAt, state, grant_id as grantId from host_vault_index`;

const parsed = (row: Stored): VaultRow => ({ ...row, scope: Scope.parse(JSON.parse(row.scope)) });
const sorted = (scope: readonly string[]) => JSON.stringify([...new Set(scope)].sort());

export function createVaultRows(db: Db) {
  const all = db.conn.prepare<[string], Stored>(`${SELECT} where host_id = ? order by ref`);
  const one = db.conn.prepare<[string, string], Stored>(`${SELECT} where host_id = ? and ref = ?`);

  const lostGrant = db.conn.prepare(
    `select 1 from host_vault_index v join integration_host_grants g on g.id = v.grant_id
      where v.host_id = @hostId and v.state = 'put_owed' and v.pushed_at is null
        and g.status = 'active'
        and (@refs is null or v.ref in (select value from json_each(@refs)))`,
  );

  /** A put is owed when the entry is new or belongs to other automations than before. */
  function want(
    tx: WriteTx,
    hostId: string,
    entry: VaultWant & { grantId?: string | undefined },
  ): void {
    const scope = sorted(entry.scope);
    const row = one.get(hostId, entry.ref);
    if (row?.scope === scope && row.state !== 'delete_owed') return;
    tx.conn
      .prepare(
        `insert into host_vault_index (host_id, ref, kind, scope_json, expires_at, state, grant_id)
           values (?, ?, ?, ?, ?, 'put_owed', ?)
         on conflict (host_id, ref) do update set kind = excluded.kind, state = 'put_owed',
           scope_json = excluded.scope_json, expires_at = excluded.expires_at,
           grant_id = coalesce(excluded.grant_id, grant_id)`,
      )
      .run(
        ...[hostId, entry.ref, entry.kind, scope],
        ...[entry.expiresAt ?? null, entry.grantId ?? null],
      );
  }

  return {
    of: (hostId: string) => all.all(hostId).map(parsed),
    get(hostId: string, ref: string) {
      const row = one.get(hostId, ref);
      return row && parsed(row);
    },
    want,
    /** Only the put that was sent counts. One that changed since is still owed. */
    present(tx: WriteTx, hostId: string, sent: Pick<VaultRow, 'ref' | 'scope'>, at: number): void {
      tx.conn
        .prepare(
          `update host_vault_index set state = 'present', pushed_at = ?
            where host_id = ? and ref = ? and state = 'put_owed' and scope_json = ?`,
        )
        .run(at, hostId, sent.ref, sorted(sent.scope));
    },
    /** Also one that nobody confirmed: the host may have it, and lost only its answer. */
    drop(tx: WriteTx, hostId: string, ref: string): void {
      tx.conn
        .prepare("update host_vault_index set state = 'delete_owed' where host_id = ? and ref = ?")
        .run(hostId, ref);
    },
    /** Everything that was sent for a grant or a copy. */
    dropGrant(tx: WriteTx, hostId: string, grantId: string): void {
      tx.conn
        .prepare(
          "update host_vault_index set state = 'delete_owed' where host_id = ? and grant_id = ?",
        )
        .run(hostId, grantId);
    },
    deleted(tx: WriteTx, hostId: string, refs: readonly string[]): void {
      const gone = tx.conn.prepare(
        "delete from host_vault_index where host_id = ? and ref = ? and state = 'delete_owed'",
      );
      for (const ref of refs) gone.run(hostId, ref);
    },
    /**
     * The host has none of them any more, or nobody can say which. An entry that was never
     * confirmed looks the same, but its grant is still owed, and that of a lost one is not.
     */
    lost(tx: WriteTx, hostId: string, ref?: string): void {
      tx.conn
        .prepare(
          `update host_vault_index set state = 'put_owed', pushed_at = null
            where host_id = ? and ref = coalesce(?, ref) and state <> 'delete_owed'`,
        )
        .run(hostId, ref ?? null);
    },
    /** Grants that count as delivered while the host has nothing of them. */
    lostGrants: (hostId: string, refs?: readonly string[]) =>
      lostGrant.get({ hostId, refs: refs ? JSON.stringify(refs) : null }) !== undefined,
    forget: (tx: WriteTx, hostId: string) =>
      void tx.conn.prepare('delete from host_vault_index where host_id = ?').run(hostId),
  };
}
export type VaultRows = ReturnType<typeof createVaultRows>;
