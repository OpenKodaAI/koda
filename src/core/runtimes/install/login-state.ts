import { ConnectionIdSchema } from '@koda/contracts/entities/provider';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import type { WriteTx } from '../../db';
import { changed } from './authority';
import type { Login } from './credentials';
import type { InstallDeps, ProbeResult } from './ports';

type Account = Pick<Login, 'id' | 'connection_id' | 'status'>;

export function loginState(d: InstallDeps) {
  const tested = new Map<
    string,
    { at: number; revision: string; listing: ProbeResult['listing']; resume: boolean }
  >();
  const interactive = new Map<string, boolean>();
  const pending = new Map<string, Promise<ProbeResult>>();
  const epoch = new Map<string, number>();

  function authChanged(tx: WriteTx, row: Account, ok: boolean) {
    d.events.append(tx, {
      name: 'runtime.auth_changed',
      principal: 'system',
      payload: { credentialId: row.id, signedIn: ok },
    });
    if (
      tx.conn
        .prepare('select 1 from provider_connections where id=? and default_credential_id=?')
        .get(row.connection_id, row.id)
    ) {
      tx.afterCommit(() =>
        d.bus.emit(ok ? 'provider.connected' : 'provider.disconnected', {
          providerId: ConnectionIdSchema.parse(row.connection_id),
        }),
      );
    }
  }

  function save(row: Login, result: ProbeResult, latency: number) {
    const now = d.clock.now(),
      ok = result.signedIn;
    d.db.write((tx) => {
      tx.conn
        .prepare(
          `update provider_credentials set status=?,last_error=?,last_tested_at=?,updated_at=?,latency_ms=?,account=?,
 plan_name=case when plan_name_source='user' then plan_name else ? end,
 plan_name_source=case when plan_name_source='user' then plan_name_source when ? is null then null else 'runtime' end where id=?`,
        )
        .run(
          ok ? 'ok' : 'signed-out',
          ok ? null : 'provider.cli_signed_out',
          now,
          now,
          latency,
          result.account ?? null,
          result.plan ?? null,
          result.plan ?? null,
          row.id,
        );
      if ((row.status === 'ok') !== ok) {
        authChanged(tx, row, ok);
        if (!ok)
          tx.afterCommit(() => {
            // An idle process would keep the ended login in memory after the next sign-in.
            void d.loginEnded?.(row.id, false);
            d.notice?.('provider.cli_signed_out', row.runtime, row.id);
          });
      }
      const { host_id: hostId } = row;
      if (ok && hostId !== null) tx.afterCommit(() => d.loginFound?.(hostId));
      changed(d, tx, row.connection_id);
    });
  }
  function invalidate(id: string) {
    epoch.set(id, (epoch.get(id) ?? 0) + 1);
    pending.delete(id);
    interactive.delete(id);
    tested.delete(id);
  }

  function uninstalled(tx: WriteTx, kind: InstallKind, host: string | null) {
    const rows = tx.conn
      .prepare<[InstallKind, string | null], Account>(
        "select id,connection_id,status from provider_credentials where kind='cli' and installation=? and host_id is ?",
      )
      .all(kind, host);
    if (!rows.length) return;
    tx.conn
      .prepare(
        `update provider_credentials set status='error',last_error='runtime.not_installed',updated_at=?
       where kind='cli' and installation=? and host_id is ?`,
      )
      .run(d.clock.now(), kind, host);
    tx.afterCommit(() => rows.forEach((row) => invalidate(row.id)));
    for (const row of rows) {
      if (row.status === 'ok') authChanged(tx, row, false);
    }
  }

  return { tested, interactive, pending, epoch, invalidate, save, uninstalled };
}

export type LoginState = ReturnType<typeof loginState>;
