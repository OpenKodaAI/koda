import * as z from 'zod';
import type { HostAutonomyStatusSchema } from '@koda/contracts/entities/hosts';
import type { Db } from '../../db';
import type { HostOwedView, HostRow } from '../registry';
import { shareLeft } from './shares';
import { owedView } from '../registry';
import type { Boot } from './boot';
import { envelopeOf } from './envelope';
import type { Installs } from './installs';
import type { AutonomyDeps } from './ports';
import type { SentRows } from './sent';

/** What the card and the dialogs of a host show (L24b §3.1). References only, never a value. */

const Observed = z.object({
  state: z.string(),
  pausedReason: z.string().optional(),
  nextRunAt: z.int().optional(),
  leaseUntil: z.int().nullable().optional(),
  at: z.int().optional(),
});
export type HostAutonomyStatus = z.infer<typeof HostAutonomyStatusSchema>;
const iso = (at: number) => new Date(at).toISOString();

const OTHER_VERSION = new Set<string>(['incompatible', 'newer_on_host']);

export function createAutonomyViews(
  deps: AutonomyDeps,
  {
    db,
    installs,
    sent,
    boot,
  }: { db: Db; installs: Installs; sent: SentRows; boot: Pick<Boot, 'undo'> },
) {
  const { rows, vault } = deps;
  const lastSync = db.conn.prepare('select last_sync_at from host_sync where host_id = ?').pluck();
  const syncedAt = (id: string) => {
    const at = lastSync.get(id) as number | null | undefined;
    return at == null ? null : iso(at);
  };
  /** The host holds runs of its own because its share is used up. It says so with their state. */
  const waits = db.conn
    .prepare(
      `select 1 from host_runs h join runs r on r.root_run_id = h.run_id
        where h.host_id = ? and h.kind = 'autonomous'
          and r.status = 'held' and r.hold_reason = 'budget' limit 1`,
    )
    .pluck();
  const exhausted = (hostId: string) => waits.get(hostId) !== undefined;
  const owedRuns = db.conn.prepare(
    `select count(*) from host_runs where host_id = ? and pending_control = 'stop'`,
  );

  /** It was turned off, given up or archived here, and the host may not know. */
  const leaving = (row: HostRow) =>
    row.archived_at !== null ||
    row.cleanup_pending ||
    (row.autonomy === 'off' && sent.get(row.id) !== undefined);

  function owed(row: HostRow, all = leaving(row)): HostOwedView {
    const grants = deps.grants.of(row.id);
    const installed = installs.of(row.id);
    const cleanupError = deps.cleanupError?.(row.id);
    const adminUndo = boot.undo(row);
    return {
      ...owedView(row, deps.reachable(row.id)),
      ...(cleanupError ? { cleanupError } : {}),
      ...(adminUndo ? { adminUndo } : {}),
      lastSyncAt: syncedAt(row.id),
      uninstalls: installed
        .filter(({ uninstallOwed }) => uninstallOwed || all)
        .map(({ automationId, name, uninstallOwed, owedAt }) => ({
          ...{ automationId, name },
          ...(uninstallOwed && owedAt !== null ? { since: iso(owedAt) } : {}),
        })),
      vaultRefs: vault
        .of(row.id)
        .filter(({ state, pushedAt }) => state === 'delete_owed' || (all && pushedAt !== null))
        .map(({ ref, kind }) => ({ ref, kind, ...deps.vendorOf?.(ref) })),
      oauthGrants: grants
        .filter(({ status }) => status === 'revoke_owed' || all)
        .map(({ grantId, vendor, accountLabel, status, revocable, manualUrl }) => ({
          ...{ grantId, vendor, accountLabel, status, revocable },
          ...(manualUrl ? { manualUrl } : {}),
        })),
      stopsOwed: owedRuns.pluck().get(row.id) as number,
      pausesOwed: installed.filter((one) => one.behind && one.desired === 'paused').length,
      controlsOwed: installed.filter((one) => one.behind && one.desired === 'installed').length,
    };
  }
  const isOwed = (view: HostOwedView) =>
    view.cleanupPending ||
    view.uninstalls.length + view.vaultRefs.length + view.oauthGrants.length > 0 ||
    view.stopsOwed + view.pausesOwed + view.controlsOwed > 0;

  return {
    leaving,
    owed,
    exhausted,
    isOwed,
    /** It may fire there by itself, or it has something that this computer gave it (§5.23.1). */
    keeps: (row: HostRow) =>
      row.autonomy === 'on' ||
      sent.get(row.id) !== undefined ||
      installs.of(row.id).length > 0 ||
      vault.of(row.id).some(({ pushedAt }) => pushedAt !== null),
    /** Only the Koda there can end it: it works alone, or it does not know yet that it no longer may. */
    holds: (row: HostRow) =>
      row.autonomy === 'on' || sent.get(row.id) !== undefined || isOwed(owed(row)),
    /** Hosts to which something is owed, or this one with everything that it has. */
    list: (id?: string): HostOwedView[] =>
      id === undefined
        ? rows
            .all()
            .filter(({ kind }) => kind !== 'local')
            .map((row) => owed(row))
            .filter(isOwed)
        : [owed(rows.get(id), true)],
    status(id: string, quiesced: boolean): HostAutonomyStatus {
      const row = rows.get(id);
      const at = lastSync.get(id) as number | null | undefined;
      const known = row.autonomy_ack_version !== null;
      const agents = installs.agents(id);
      const amounts = envelopeOf(deps, { id, pct: row.autonomy_envelope_pct }, agents);
      return {
        enabled: row.autonomy === 'on',
        bootService: row.boot_service,
        installs: installs.of(id).map((one) => {
          const seen = Observed.safeParse(one.observed).data;
          return {
            ...{ installId: one.installId, automationId: one.automationId, name: one.name },
            state: one.state,
            desired: one.desired,
            ...(one.desiredReason === null ? {} : { desiredReason: one.desiredReason }),
            ...{ revWanted: one.revWanted, revInstalled: one.revInstalled },
            ...(seen
              ? {
                  observed: {
                    state: seen.state,
                    ...(seen.pausedReason ? { pausedReason: seen.pausedReason } : {}),
                    ...(seen.nextRunAt === undefined ? {} : { nextRunAt: iso(seen.nextRunAt) }),
                    at: iso(seen.at ?? at ?? 0),
                  },
                }
              : {}),
            uninstallOwed: one.uninstallOwed,
            leaseUntil: seen?.leaseUntil == null ? null : iso(seen.leaseUntil),
          };
        }),
        vaultRefs: vault.of(id).filter(({ state }) => state !== 'delete_owed').length,
        envelope: known
          ? {
              workspaceMonthMicroUsd: amounts.workspaceMonth || null,
              agentDay: Object.entries(amounts.agentDay).map(([agentId, microUsd]) => ({
                ...{ agentId: agentId as `agt_${string}`, microUsd },
              })),
              exhausted: exhausted(id),
            }
          : null,
        shareLeftPct: shareLeft(rows.all(), id, (hostId) => sent.get(hostId) !== undefined),
        lastSyncAt: syncedAt(id),
        // With another version there the two do not speak, so the host cannot say it (§5.22).
        quiesced: quiesced || (row.autonomy === 'on' && OTHER_VERSION.has(row.core_state)),
        room: deps.room?.view(id) ?? null,
      };
    },
  };
}
export type AutonomyViews = ReturnType<typeof createAutonomyViews>;
