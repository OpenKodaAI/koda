import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { HostRow } from '../registry';
import type { AutonomyDeps } from './ports';
import type { Installs } from './installs';
import type { AutonomyViews } from './views';

/**
 * What the status bar says of the hosts that go on by themselves, and of the ones that have not
 * heard the newest yet (L22 §5.8).
 */

type OwnHost = StatusSnapshotEntity['autonomousHosts'][number];
type Owed = StatusSnapshotEntity['guardrails']['owedOnHosts'][number];

/** As many as the snapshot carries. */
const LISTED = 100;
const DAY = 86_400_000;
const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString());

export function createStanding(
  deps: Pick<AutonomyDeps, 'db' | 'clock' | 'rows' | 'cores' | 'killEngaged' | 'ownSwitch'>,
  { installs, views }: { installs: Installs; views: Pick<AutonomyViews, 'owed' | 'exhausted'> },
) {
  const { clock, rows } = deps;
  const synced = deps.db.conn.prepare<
    [string],
    {
      last_sync_at: number | null;
      reconciled_at: number | null;
      kill_switch_sent: 'engaged' | 'off' | null;
      remote_data_dir_id: string | null;
    }
  >(
    `select last_sync_at, reconciled_at, kill_switch_sent, remote_data_dir_id
       from host_sync where host_id = ?`,
  );

  /** The host stops by itself then. It counts from the last time that it heard of its automations. */
  function leaseEnd(row: HostRow): number | null {
    const at = synced.get(row.id)?.reconciled_at ?? null;
    const days = row.autonomy_max_offline_days;
    return at === null || days === null ? null : at + days * DAY;
  }

  function stateOf(row: HostRow, end: number | null): OwnHost['state'] {
    if (deps.cores.current(row.id)) return 'linked';
    if (views.exhausted(row.id)) return 'paused-envelope';
    return end !== null && clock.now() > end
      ? 'likely-stopped-offline-limit'
      : 'running-on-its-own';
  }

  const autonomous = () =>
    rows.all().filter((row) => row.autonomy === 'on' && row.archived_at === null);
  const wanted = (hostId: string) =>
    installs.of(hostId).filter(({ desired }) => desired === 'installed').length;

  return {
    /** The host was without this computer for longer than it may go on, at that moment. */
    hadStopped(hostId: string, at: number): boolean {
      const row = rows.find(hostId);
      if (row?.autonomy !== 'on' || wanted(hostId) === 0) return false;
      const end = leaseEnd(row);
      return end !== null && at > end;
    },
    autonomous: (): OwnHost[] =>
      autonomous()
        .slice(0, LISTED)
        .map((row) => {
          const end = leaseEnd(row);
          return {
            ...{ hostId: row.id, name: row.name, state: stateOf(row, end) },
            installed: wanted(row.id),
            lastSyncAt: iso(synced.get(row.id)?.last_sync_at ?? null),
            leaseEndsAt: iso(end),
          };
        }),
    owed(): Owed[] {
      const engaged = deps.killEngaged();
      const found = rows.all().flatMap((row): Owed[] => {
        const at = synced.get(row.id);
        // Nothing of this computer ever worked in the Koda of that host.
        if (row.kind === 'local' || !at?.remote_data_dir_id) return [];
        const sent = at.kill_switch_sent;
        const { uninstalls, pausesOwed, controlsOwed, stopsOwed } = views.owed(row);
        const released = !engaged && sent === 'engaged' ? 1 : 0;
        const counts: Record<Owed['what'], number> = {
          // One that is stopped by its own switch has nothing to hear.
          'kill-switch': engaged && sent !== 'engaged' && !deps.ownSwitch(row.id) ? 1 : 0,
          uninstall: uninstalls.length,
          pause: pausesOwed,
          control: controlsOwed + stopsOwed + released,
        };
        return (Object.keys(counts) as Owed['what'][])
          .filter((what) => counts[what] > 0)
          .map((what) => ({ hostId: row.id, name: row.name, what, count: counts[what] }));
      });
      return found.slice(0, LISTED);
    },
  };
}
export type Standing = ReturnType<typeof createStanding>;
