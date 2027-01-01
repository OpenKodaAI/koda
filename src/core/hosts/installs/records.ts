import type { WriteTx } from '../../db';
import type { Clock, IdGenerator } from '../../kernel';
import { KodaError } from '../../kernel';
import type { Desired, Install, Installs } from '../../work/hosts';
import type { InstallsDeps } from './ports';
import { toColumn, toReason, type InstallRow, type InstallRows } from './rows';

/**
 * The record of each install, as L18 decides about it (L24b §4.8). Every change is a new
 * generation, and the host hears of it after the commit.
 */
export function createRecords(
  deps: Pick<InstallsDeps, 'db' | 'host' | 'deliver'> & { clock: Clock; ids: IdGenerator },
  rows: InstallRows,
): Installs {
  const { clock } = deps;
  const ran = deps.db.conn
    .prepare(
      `select max(started_at) from automation_runs
        where automation_id = ? and host_id = ? and origin = 'host'`,
    )
    .pluck();
  const nameOf = deps.db.conn.prepare('select name from automations where id = ?').pluck();

  function toInstall(row: InstallRow): Install {
    const observed = rows.observedOf(row);
    const base = deps.host(row.host_id)?.webhookBase ?? null;
    const removed = row.desired === 'removed';
    return {
      ...{ automationId: row.automation_id, hostId: row.host_id, state: row.state },
      ...{ desired: row.desired, reason: toReason(row.desired_reason), rev: row.rev_wanted },
      ...{ desktopFires: row.state === 'desktop', revInstalled: row.rev_installed },
      controlOwed: removed ? row.uninstall_owed === 1 : row.generation_acked !== row.generation,
      ...{ owedSince: row.owed_at, error: row.last_error },
      observed:
        observed?.pausedReason === undefined
          ? null
          : { pausedReason: observed.pausedReason, at: observed.at },
      leaseUntil: observed?.leaseUntil ?? null,
      lastReconciledAt: observed?.at ?? null,
      lastHostRunAt: ran.get(row.automation_id, row.host_id) as number | null,
      webhookUrl:
        base === null || row.webhook_path === null
          ? null
          : `${base.replace(/\/+$/, '')}${row.webhook_path}`,
    };
  }

  function told(tx: WriteTx, hostId: string): void {
    tx.afterCommit(() => deps.deliver(hostId));
  }

  const current = (automationId: string): InstallRow => {
    const row = rows.newest(automationId);
    if (!row) throw new KodaError('automation.not_installed');
    return row;
  };

  function change(
    tx: WriteTx,
    row: InstallRow,
    next: Pick<Desired, 'desired' | 'reason'>,
    more: Partial<InstallRow> = {},
  ): void {
    const now = clock.now();
    rows.patch(tx, row.install_id, {
      ...{ generation: row.generation + 1, desired: next.desired, updated_at: now },
      ...{ desired_reason: toColumn(next.reason), last_error: null },
      // Since when the host does something else than what is wanted.
      owed_at: row.owed_at ?? now,
      uninstall_owed: next.desired === 'removed' ? 1 : 0,
      ...more,
    });
    told(tx, row.host_id);
  }

  return {
    of(automationId) {
      const row = rows.newest(automationId);
      return row && toInstall(row);
    },
    wanted: () => rows.wanted().map(toInstall),
    knows: (tx, hostId, automationId) =>
      tx.conn
        .prepare('select 1 from host_installs where host_id = ? and automation_id = ?')
        .get(hostId, automationId) !== undefined,
    create(tx, { automationId, hostId, rev, resumeAfter }) {
      const now = clock.now();
      rows.add(tx, {
        ...{ install_id: deps.ids.ulid(), automation_id: automationId, host_id: hostId },
        ...{ name: nameOf.get(automationId) as string, rev_wanted: rev, owed_at: now },
        ...{ resume_after: resumeAfter, updated_at: now },
      });
      told(tx, hostId);
    },
    want(tx, automationId, { desired, reason, rev }) {
      const row = current(automationId);
      // Nothing of it ever left this computer, so nobody has to take it back.
      if (desired === 'removed' && row.install_sent_at === null) {
        rows.drop(tx, row.install_id);
        return told(tx, row.host_id);
      }
      const name = nameOf.get(automationId) as string | undefined;
      change(tx, row, { desired, reason }, { rev_wanted: rev, name: name ?? row.name });
    },
    takeOver(tx, automationId) {
      const row = current(automationId);
      if (row.install_sent_at === null) {
        rows.drop(tx, row.install_id);
        return told(tx, row.host_id);
      }
      const reason = row.desired === 'removed' ? toReason(row.desired_reason) : 'taken-over';
      change(tx, row, { desired: 'removed', reason }, { forced_at: clock.now() });
    },
    lost(tx, hostId) {
      const all = rows.ofHost(hostId);
      const held = all
        .filter((row) => rows.newest(row.automation_id)?.install_id === row.install_id)
        .map(toInstall)
        .filter(({ desktopFires }) => !desktopFires);
      for (const row of all) rows.drop(tx, row.install_id);
      return held;
    },
  };
}
