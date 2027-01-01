import type { CancelTimer } from '../../kernel';
import type { HostRunsDeps } from './ports';

/** How long before its end a credential is replaced (L24b §5.10). */
const AHEAD_MS = 5 * 60_000;
/** One that could not be replaced is tried again after this time. */
const AGAIN_MS = 60_000;
/** A timer cannot wait longer than 24 days. */
const LONGEST_WAIT_MS = 86_400_000;

/**
 * New values for the runs whose credentials end soon (L24b §5.10). Only a run that the host has
 * accepted and that nobody stopped gets one, so a run of a copy that was cut gets none.
 */
export function createRefresh(
  { db, clock }: Pick<HostRunsDeps, 'db' | 'clock'>,
  send: (hostId: string, runId: string) => void,
) {
  const rows = db.conn.prepare(
    `select run_id as runId, host_id as hostId, credentials_expire_at as ends from host_runs
      where state = 'accepted' and pending_control is null and credentials_expire_at is not null`,
  );
  const tried = new Map<string, number>();
  let cancel: CancelTimer = () => undefined;
  let stopped = false;

  /** After values were sent, and when a link is open again. */
  function look(): void {
    cancel();
    if (stopped) return;
    const now = clock.now();
    let next = Infinity;
    const open = rows.all() as { runId: string; hostId: string; ends: number }[];
    for (const runId of tried.keys())
      if (!open.some((row) => row.runId === runId)) tried.delete(runId);
    for (const { runId, hostId, ends } of open) {
      const due = Math.max(ends - AHEAD_MS, (tried.get(runId) ?? -Infinity) + AGAIN_MS);
      if (due > now) {
        next = Math.min(next, due);
        continue;
      }
      tried.set(runId, now);
      next = Math.min(next, now + AGAIN_MS);
      send(hostId, runId);
    }
    if (next < Infinity)
      cancel = clock.setTimer(Math.min(Math.max(next - now, 0), LONGEST_WAIT_MS), look);
  }

  return {
    look,
    /** The link is back: what could not be sent before goes now. */
    again(): void {
      tried.clear();
      look();
    },
    stop(): void {
      stopped = true;
      cancel();
    },
  };
}
