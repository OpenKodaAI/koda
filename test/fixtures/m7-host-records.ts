import type { Db, WriteTx } from '../../src/core/db';
import type {
  Desired,
  HomeAnswer,
  HomeCall,
  HomeCalls,
  Install,
  Installs,
  StoredCall,
} from '../../src/core/work/hosts';

/**
 * The records that L24b keeps on this computer: `host_installs` (§2.8, §4.8) and `host_home_calls`
 * (§5.19). M10 owns the real tables. These live in the same database, so a crash, a restart and a
 * restore treat them as they will treat those.
 */

const TABLES = `
create table if not exists fake_host_installs (
  id integer primary key autoincrement, automation_id text not null, host_id text not null,
  generation integer not null, acked integer, rev integer not null, rev_installed integer,
  desired text not null, reason text, sent integer not null default 0,
  owed integer not null default 0, forced_at integer, removed_at integer, resume_after integer,
  observed text, observed_at integer, lease_until integer, reconciled_at integer,
  last_run_at integer, webhook_url text);
create table if not exists fake_home_calls (
  host_id text not null, call_id text not null, run_id text not null, tool text not null, outcome text not null,
  answer text not null, payload text, primary key (host_id, call_id));
create table if not exists fake_home_events (
  id integer primary key, name text not null, call_id text not null, outcome text not null);
`;

export interface InstallRow {
  id: number;
  automation_id: string;
  host_id: string;
  generation: number;
  acked: number | null;
  rev: number;
  rev_installed: number | null;
  desired: Desired['desired'];
  reason: Desired['reason'];
  sent: 0 | 1;
  owed: 0 | 1;
  forced_at: number | null;
  removed_at: number | null;
  resume_after: number | null;
  observed: string | null;
  observed_at: number | null;
  lease_until: number | null;
  reconciled_at: number | null;
  last_run_at: number | null;
  webhook_url: string | null;
}

/** The four states of §4.8 and who fires in each. */
function toInstall(row: InstallRow): Install {
  const removed = row.desired === 'removed';
  const owed = row.owed === 1;
  const applied = row.acked === row.generation;
  const desktopFires = removed && (!owed || row.forced_at !== null);
  return {
    automationId: row.automation_id,
    hostId: row.host_id,
    desired: row.desired,
    reason: row.reason,
    rev: row.rev,
    state: removed
      ? desktopFires
        ? 'desktop'
        : 'uninstall_owed'
      : applied
        ? 'installed'
        : 'installing',
    desktopFires,
    revInstalled: row.rev_installed,
    controlOwed: removed ? owed : !applied,
    ...{ owedSince: null, error: null },
    observed:
      row.observed === null ? null : { pausedReason: row.observed, at: row.observed_at ?? 0 },
    leaseUntil: row.lease_until,
    lastReconciledAt: row.reconciled_at,
    lastHostRunAt: row.last_run_at,
    webhookUrl: row.webhook_url,
  };
}

export function hostRecords(db: Db, now: () => number) {
  const { conn } = db;
  conn.exec(TABLES);
  const newest = (automationId: string) =>
    conn
      .prepare<[string], InstallRow>(
        'select * from fake_host_installs where automation_id = ? order by id desc limit 1',
      )
      .get(automationId);
  const change = (tx: WriteTx, id: number, values: Partial<InstallRow>) => {
    const names = Object.keys(values);
    tx.conn
      .prepare(
        `update fake_host_installs set ${names.map((name) => `${name} = @${name}`).join(', ')}
          where id = @id`,
      )
      .run({ ...values, id });
  };
  const current = (automationId: string): InstallRow => {
    const row = newest(automationId);
    if (!row) throw new Error('no install');
    return row;
  };

  const installs: Installs = {
    of(automationId) {
      const row = newest(automationId);
      return row && toInstall(row);
    },
    wanted: () =>
      conn
        .prepare<[], InstallRow>(
          "select * from fake_host_installs where desired != 'removed' order by id",
        )
        .all()
        .map(toInstall),
    knows: (tx, hostId, automationId) =>
      tx.conn
        .prepare('select 1 from fake_host_installs where host_id = ? and automation_id = ?')
        .get(hostId, automationId) !== undefined,
    create(tx, { automationId, hostId, rev, resumeAfter }) {
      tx.conn
        .prepare(
          `insert into fake_host_installs
             (automation_id, host_id, generation, rev, desired, resume_after)
           values (?, ?, 1, ?, 'installed', ?)`,
        )
        .run(automationId, hostId, rev, resumeAfter);
    },
    want(tx, automationId, { desired, reason, rev }) {
      const row = current(automationId);
      if (desired === 'removed' && row.sent === 0) {
        tx.conn.prepare('delete from fake_host_installs where id = ?').run(row.id);
        return;
      }
      change(tx, row.id, {
        generation: row.generation + 1,
        desired,
        reason,
        rev,
        owed: desired === 'removed' ? 1 : 0,
      });
    },
    takeOver(tx, automationId) {
      const row = current(automationId);
      change(tx, row.id, {
        generation: row.generation + 1,
        desired: 'removed',
        reason: row.desired === 'removed' ? row.reason : 'taken-over',
        forced_at: now(),
        owed: row.sent,
      });
    },
    // The host of these tests never goes for good.
    lost: () => [],
  };

  const find = conn.prepare<
    [string, string],
    Pick<StoredCall, 'runId' | 'tool' | 'outcome'> & { answer: string; payload: string | null }
  >(
    'select run_id as runId, tool, outcome, answer, payload from fake_home_calls where host_id = ? and call_id = ?',
  );
  const calls: HomeCalls = {
    find(hostId, callId) {
      const row = find.get(hostId, callId);
      return (
        row && {
          ...row,
          hostId,
          callId,
          answer: JSON.parse(row.answer) as HomeAnswer,
          payload: row.payload === null ? null : (JSON.parse(row.payload) as HomeCall),
        }
      );
    },
    save(tx, call) {
      const before = find.get(call.hostId, call.callId);
      tx.conn
        .prepare(
          `insert into fake_home_calls (host_id, call_id, run_id, tool, outcome, answer, payload)
           values (@hostId, @callId, @runId, @tool, @outcome, @answer, @payload)
           on conflict do update set outcome = @outcome, answer = @answer, payload = @payload`,
        )
        .run({
          ...call,
          answer: JSON.stringify(call.answer),
          payload: call.payload === null ? null : JSON.stringify(call.payload),
        });
      const event = tx.conn.prepare(
        'insert into fake_home_events (name, call_id, outcome) values (?, ?, ?)',
      );
      if (call.outcome === 'needs_user')
        event.run('host.deferred_needs_user', call.callId, call.outcome);
      else if (before?.outcome === 'needs_user')
        event.run('host.deferred_resolved', call.callId, call.outcome);
    },
    applied: (runId, tool) =>
      conn
        .prepare(
          `select count(*) from fake_home_calls
            where run_id = ? and tool = ? and outcome = 'applied'`,
        )
        .pluck()
        .get(runId, tool) as number,
  };

  return {
    installs,
    calls,
    change,
    newest,
    /** Removals first: §5.28 step 3. */
    open: (hostId: string) =>
      conn
        .prepare<[string], InstallRow>(
          `select * from fake_host_installs where host_id = ? and (desired != 'removed' or owed = 1)
            order by desired = 'removed' desc, id`,
        )
        .all(hostId),
    /** §2.8: a removed record goes when the runs that it vouches for are here. */
    settle(tx: WriteTx, hostId: string, busy: (automationId: string) => boolean) {
      const removed = tx.conn
        .prepare<[string], InstallRow>(
          'select * from fake_host_installs where host_id = ? and removed_at is not null',
        )
        .all(hostId);
      for (const { id, automation_id: automationId } of removed)
        if (!busy(automationId))
          tx.conn.prepare('delete from fake_host_installs where id = ?').run(id);
    },
    events: () =>
      conn.prepare('select name, call_id as callId, outcome from fake_home_events').all(),
  };
}

export type HostRecords = ReturnType<typeof hostRecords>;
