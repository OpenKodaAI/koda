import type { WriteTx } from '../../db';
import { publishEvent, writeInSlices } from '../../db';
import { asKodaError, KodaError } from '../../kernel';
import type { ForeignRun } from '../automations';
import { occurrence } from './intake';
import type { Moves } from './installs';
import type { Notes } from './notes';
import type { HostWorkDeps } from './ports';
import { HostRunSchema, ObservedSchema, type HostRun } from './schemas';

/** What a host reports at a link: the state of its installs, and what it ran (L18 §5.13.4). */

const WEEK = 7 * 24 * 3_600_000;
const TERMINAL: ReadonlySet<string> = new Set(['success', 'failed', 'skipped', 'cancelled']);
/** An hour that is still to come was not fired. Stored as such, it would take it from this computer. */
const keyOf = (key: string | null, now: number): string | null => {
  const at = /^s:(\d+)$/.exec(key ?? '')?.[1];
  return at === undefined || occurrence(Number(at), now) !== null ? key : null;
};
const refused = (detail: string) => new KodaError('rpc.invalid_input', { detail });

export function createSync(deps: HostWorkDeps & { notes: Notes; moves: Moves }) {
  const { db, clock, seam, automations, notes, moves } = deps;
  const clockOf = (hostId: string) => seam.host(hostId)?.clockAhead ?? 0;

  function toRun(hostId: string, { run, occurrenceKey }: HostRun, now: number): ForeignRun {
    const { status } = run;
    if (run.origin !== 'host' || (run.hostId ?? hostId) !== hostId) throw refused('run.host');
    if (!TERMINAL.has(status) || run.endedAt === null) throw refused('run.status');
    const ahead = clockOf(hostId);
    const here = (at: string) => Math.max(0, Math.min(now, Date.parse(at) - ahead));
    const begun = here(run.startedAt);
    return {
      id: run.id,
      automationId: run.automationId,
      hostId,
      cause: run.cause,
      status: status as ForeignRun['status'],
      skipReason: status === 'skipped' ? (run.skipReason ?? 'missed') : null,
      key: keyOf(occurrenceKey, now),
      createdAt: begun,
      startedAt: status === 'skipped' && run.runId === undefined ? null : begun,
      endedAt: Math.max(begun, here(run.endedAt)),
      activeSeconds: Math.floor(run.durationSeconds ?? 0),
      summary: run.summary,
      missedCount: run.missedCount ?? null,
      error: (run.error as ForeignRun['error'] | undefined) ?? null,
      runId: run.runId ?? null,
      sessionId: run.sessionId ?? null,
    };
  }

  return {
    /**
     * One install of a reconcile answer. The seam calls it in the transaction that writes the answer
     * into its record, after it did, and only for an answer to the newest desired state (§4.8).
     */
    observed(tx: WriteTx, hostId: string, report: unknown): void {
      const seen = ObservedSchema.parse(report);
      const id = seen.automationId;
      if (seen.intake !== undefined && seen.intake.automationId !== id) throw refused('intake');
      const install = seam.installs.of(id);
      if (install && install.hostId !== hostId) return;
      if (!install || install.desired === 'removed') {
        const gone = seen.state !== 'active' && seen.state !== 'paused';
        if (gone && !moves.away(install)) moves.comeBack(tx, id, seen.intake, clockOf(hostId));
        return;
      }
      if (seen.state !== 'active' && seen.state !== 'paused') return;
      // It has the seed now, and from here on it counts by itself.
      notes.dropSeed(tx, id);
      automations.observed(tx, id, {
        lastScheduledAt: occurrence(seen.lastScheduledAt ?? null, clock.now()),
        failures: seen.consecutiveFailures ?? null,
      });
      // A pause wins from either side. Nothing the host says turns it on again.
      if (seen.state === 'paused' && seen.pausedReason === 'failures' && !install.controlOwed)
        automations.pause(tx, id, 'failures', hostId);
    },

    /**
     * One page of the run sync, all of it or nothing. The copies of the runs and their sessions
     * exist by then (L24b §5.28 step 4).
     */
    runs(hostId: string, page: readonly unknown[]): void {
      const now = clock.now();
      const runs = page.map((row) => toRun(hostId, HostRunSchema.parse(row), now));
      db.write((tx) => {
        if (runs.some((run) => !seam.installs.knows(tx, hostId, run.automationId)))
          throw new KodaError('automation.not_installed');
        const sum = notes.sync(hostId);
        const ids = new Set(sum.automationIds);
        for (const run of runs) {
          const old = run.endedAt < now - WEEK;
          if (automations.record(tx, run, { old }) === 'known') continue;
          ids.add(run.automationId);
          sum.runs += 1;
          if (old) sum.old += 1;
        }
        if (sum.runs > 0) notes.setSync(tx, hostId, { ...sum, automationIds: [...ids] });
      });
    },

    /** The sync is complete: every new result goes where it belongs, and one event says so. */
    async done(hostId: string): Promise<void> {
      const host = seam.host(hostId);
      await writeInSlices(
        deps,
        automations.unsettled(hostId),
        (tx, id) => {
          const posted = automations.settle(tx, id);
          if (posted)
            deps.note(tx, {
              conversationId: posted.conversationId,
              host: host?.name ?? hostId,
              at: posted.at,
            });
        },
        {
          // One conversation that takes nothing must not keep the others from theirs.
          failed: (id, error) =>
            deps.logger.warn('a result of a host was not delivered', {
              run: id,
              code: asKodaError(error).code,
            }),
        },
      );
      db.write((tx) => {
        const sum = notes.sync(hostId);
        if (sum.runs === 0) return;
        publishEvent(deps, tx, 'automation.host_runs_synced', 'system', {
          hostId: hostId as `hst_${string}`,
          automationIds: sum.automationIds.slice(0, 500) as `aut_${string}`[],
          runCount: sum.runs,
          oldCount: sum.old,
        });
        notes.dropSync(tx, hostId);
      });
    },
  };
}

export type Sync = ReturnType<typeof createSync>;
