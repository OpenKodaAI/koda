import type { InstallObservedV1 } from '@koda/contracts/link/automations';
import type { WriteTx } from '../../db';
import type { Contents } from './contents';
import type { InstallsDeps } from './ports';
import type { InstallRow, InstallRows } from './rows';

/** What a host says of one install, written into its record (L24b §4.8, §5.33.4). */

/** Stops that the host made by itself. Any other reason is the one that was wanted. */
const OWN = new Set(['failures', 'lease_expired', 'orphan_stopped']);

/**
 * `again`: another call is worth it. `over`: nothing of a removed install runs there any more.
 * `lacks`: the host did not say yet what a removed one had handled.
 */
export interface Taken {
  again: boolean;
  over: boolean;
  lacks?: true;
}
/** True while the host may still have another name for it on this link (R5435). */
export type MayRenew = (row: InstallRow) => boolean;
const DONE: Taken = { again: false, over: false };
const AGAIN: Taken = { again: true, over: false };

const later = (...times: (number | null | undefined)[]): number | null => {
  const known = times.filter((at): at is number => typeof at === 'number');
  return known.length > 0 ? Math.max(...known) : null;
};

export function createAnswers(
  deps: Pick<InstallsDeps, 'db' | 'clock' | 'ids' | 'work'>,
  { rows, contents }: { rows: InstallRows; contents: Contents },
) {
  const { clock } = deps;

  /**
   * The same wish under another name. The old name is used up there, or somebody else has it. Its
   * record stays until the runs that began under it are here.
   */
  function renew(
    tx: WriteTx,
    row: InstallRow,
    from: { resumeAfter: number | null; intake?: InstallObservedV1['intake']; owed: boolean },
  ): void {
    const now = clock.now();
    rows.patch(tx, row.install_id, {
      ...{ desired: 'removed', desired_reason: 'user', updated_at: now, last_error: null },
      ...(from.owed
        ? { generation: row.generation + 1, uninstall_owed: 1, owed_at: now }
        : { generation_acked: row.generation, removed_at: now, owed_at: null }),
      intake_json: null,
    });
    rows.add(tx, {
      ...{ install_id: deps.ids.ulid(), automation_id: row.automation_id, name: row.name },
      ...{ host_id: row.host_id, desired: row.desired, desired_reason: row.desired_reason },
      ...{ rev_wanted: row.rev_wanted, owed_at: row.owed_at ?? now, updated_at: now },
      ...{ facts_json: row.facts_json, resume_after: from.resumeAfter },
      host_last_scheduled: row.host_last_scheduled,
      intake_json: from.intake ? JSON.stringify(from.intake) : row.intake_json,
    });
  }

  function removed(tx: WriteTx, row: InstallRow, seen: InstallObservedV1): Taken {
    const gone = seen.state === 'removed' || seen.state === 'tombstoned';
    if (!gone && seen.state !== 'unknown') return DONE;
    const over = { again: false, over: seen.running !== true };
    if (row.removed_at !== null) return over;
    // It did not fit into the answer. Without it nobody knows what the host has handled.
    if (gone && !seen.intake) return { ...DONE, lacks: true };
    rows.patch(tx, row.install_id, {
      ...{ uninstall_owed: 0, removed_at: clock.now(), owed_at: null, last_error: null },
      generation_acked: row.generation,
      host_last_scheduled: later(seen.lastScheduledAt, seen.intake?.lastScheduledAt),
    });
    if (rows.newest(row.automation_id)?.install_id === row.install_id)
      deps.work().observed(tx, row.host_id, {
        ...{ automationId: row.automation_id, state: seen.state },
        ...(seen.intake ? { intake: seen.intake } : {}),
      });
    return over;
  }

  /** The host refuses every name. The person sees that, and it stays owed. */
  function waits(tx: WriteTx, { install_id: id, owed_at: owedAt }: InstallRow): Taken {
    rows.patch(tx, id, { last_error: 'host.install_stale', owed_at: owedAt ?? clock.now() });
    return DONE;
  }

  function wanted(
    tx: WriteTx,
    row: InstallRow,
    seen: InstallObservedV1,
    mayRenew: MayRenew,
  ): Taken {
    const { install_id: id } = row;
    const last = later(seen.lastScheduledAt, row.host_last_scheduled);
    if (seen.state === 'removed' || seen.state === 'tombstoned') {
      if (!mayRenew(row)) return waits(tx, row);
      const { intake } = seen;
      const resumeAfter = later(row.resume_after, last, intake?.lastScheduledAt);
      renew(tx, row, { resumeAfter, intake, owed: false });
      return AGAIN;
    }
    if (seen.state === 'unknown') {
      // The host lost it, or never had it. It gets the same one, and goes on where it was.
      const resumeAfter = later(row.resume_after, last);
      const next = rows.patch(tx, id, { ...NOT_THERE, resume_after: resumeAfter });
      if (row.rev_installed !== null) rows.tell(tx, next, { lost: true });
      return DONE;
    }
    // It counts further than this side. A copy of an older time was put back here (§4.8).
    if (seen.generationApplied > row.generation) {
      if (!mayRenew(row)) return waits(tx, row);
      rows.patch(tx, id, { generation: seen.generationApplied + 1 });
      return AGAIN;
    }
    const applied = seen.generationApplied === row.generation;
    const problem = seen.error ?? contents.problem(id);
    const { pausedReason } = seen;
    const own = pausedReason !== undefined && row.desired === 'installed' && OWN.has(pausedReason);
    rows.patch(tx, id, {
      ...(applied
        ? {
            ...{ generation_acked: row.generation, rev_installed: seen.rev ?? row.rev_wanted },
            intake_json: null,
          }
        : {}),
      owed_at: applied && problem === null ? null : (row.owed_at ?? clock.now()),
      ...{ last_error: problem, host_last_scheduled: last },
      ...(seen.webhookPath === undefined ? {} : { webhook_path: seen.webhookPath }),
      observed_json: JSON.stringify({
        ...{ state: seen.state, at: clock.now() },
        ...(own ? { pausedReason } : {}),
        ...(seen.nextRunAt === undefined ? {} : { nextRunAt: seen.nextRunAt }),
        ...(seen.leaseUntil === undefined ? {} : { leaseUntil: seen.leaseUntil }),
      }),
    });
    if (applied)
      deps.work().observed(tx, row.host_id, {
        ...{ automationId: row.automation_id, state: seen.state },
        ...(pausedReason === undefined ? {} : { pausedReason }),
        ...(seen.lastScheduledAt === undefined ? {} : { lastScheduledAt: seen.lastScheduledAt }),
        ...(seen.consecutiveFailures === undefined
          ? {}
          : { consecutiveFailures: seen.consecutiveFailures }),
      });
    return DONE;
  }

  return {
    renew,
    waits,
    take: (asked: InstallRow, seen: InstallObservedV1, mayRenew: MayRenew): Taken =>
      deps.db.write((tx) => {
        const row = rows.get(asked.install_id);
        if (!row) return DONE;
        // The person changed it while the host answered. This is no answer to that.
        if (row.generation !== asked.generation) return AGAIN;
        return row.desired === 'removed' ? removed(tx, row, seen) : wanted(tx, row, seen, mayRenew);
      }),
  };
}
export type Answers = ReturnType<typeof createAnswers>;

const NOT_THERE = { generation_acked: null, rev_installed: null } as const;
