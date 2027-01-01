import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import type { CoreSession } from '../link/ports';
import { page as retried } from '../link/steps';
import type { InstallsDeps } from './ports';
import type { InstallRows } from './rows';

/**
 * What the installed automations ran on a host, brought into the history of this desktop (L24b
 * §5.33.9, L18 §5.13.4). The runs themselves, their logs and what they cost come first, so a result
 * finds its run here.
 */
export function createRunSync(
  deps: Pick<
    InstallsDeps,
    'db' | 'clock' | 'ids' | 'events' | 'domainBus' | 'feed' | 'sync' | 'work' | 'runs' | 'logger'
  >,
  rows: InstallRows,
) {
  const { db, sync } = deps;
  const turns = createKeyedMutex();

  function skipped(hostId: string, automationIds: readonly string[]): void {
    deps.logger.warn('a host told of runs of an automation that it does not have', {
      ...{ hostId, automationIds },
    });
    db.write((tx) =>
      publishEvent(
        deps,
        tx,
        'host.home_denied',
        `host:${hostId}` as 'system',
        {
          ...{ hostId: hostId as `hst_${string}`, service: 'automations.runsAfter' },
          reason: 'unknown_automation',
        },
        { entityKind: 'host', entityId: hostId },
      ),
    );
  }

  /** Each page is stored before the cursor moves, and a run that comes twice changes nothing. */
  async function read({ hostId, call, signal }: CoreSession): Promise<void> {
    for (;;) {
      const cursor = sync.get(hostId).automation_cursor;
      const page = await retried(() =>
        call.hostlink.automations.runsAfter({
          ...(cursor === null ? {} : { cursor }),
          limit: LINK_LIMITS.automationRunsPage,
        }),
      );
      if (signal.aborted) throw new KodaError('host.offline');
      const known = new Set(rows.ofHost(hostId).map((row) => row.automation_id));
      const [ours, others] = [
        page.rows.filter(({ run }) => known.has(run.automationId)),
        page.rows.filter(({ run }) => !known.has(run.automationId)),
      ];
      // Nothing of a run that this desktop cannot place is taken (§4.6 rule 5).
      if (others.length > 0)
        skipped(hostId, [...new Set(others.map((one) => one.run.automationId))]);
      if (ours.length > 0)
        deps.work().runs(
          hostId,
          ours.map(({ run, occurrenceKey }) => ({ run, occurrenceKey })),
        );
      const next = page.cursor;
      // The call after the last page tells the host that all of it is here.
      if (next === null || next === cursor) return;
      db.write((tx) => sync.set(tx, hostId, { automation_cursor: next }));
    }
  }

  return {
    /** `over`: removed installs whose last run had ended there. Then nothing of them is missing. */
    pull: (session: CoreSession, over: readonly string[] = []): Promise<void> =>
      turns.run(session.hostId, async () => {
        const { hostId } = session;
        await deps.runs.catchUp(session);
        await read(session);
        await deps.work().runsDone(hostId);
        if (over.length === 0) return;
        db.write((tx) => {
          for (const id of over) if (rows.get(id)?.removed_at) rows.drop(tx, id);
        });
      }),
  };
}
export type RunSync = ReturnType<typeof createRunSync>;
