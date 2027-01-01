import { asKodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import type { HostApprovals } from '../approvals';
import type { CoreSession } from '../link/ports';
import type { Bundles } from './bundles';
import { isTransport } from './link';
import type { Outbox } from './outbox';
import type { Owed } from './owed';
import type { HostRunsDeps } from './ports';
import type { Pull } from './pull';
import { hostRun, mirrorRow, patchHostRun, runsOfHost, runsOfSession } from './rows';

/**
 * What this desktop owes to a host (L24b §4.6 rules 2 and 3, §5.10, §5.24). Each item stays in its
 * row until the host has answered for it, so a link that breaks loses none of them.
 */

/** Names the stop of a run. The same name goes with every repeat. */
export const stopId = (runId: string) => `stop-${runId}`;

export function createDelivery(
  deps: Pick<HostRunsDeps, 'db' | 'clock' | 'logger' | 'mirrors' | 'bundles'>,
  parts: {
    owed: Owed;
    outbox: Outbox;
    bundles: Bundles;
    pull: Pull;
    approvals: HostApprovals;
  },
) {
  const { db, logger } = deps;
  const { owed, outbox, bundles, pull, approvals } = parts;
  const turns = createKeyedMutex();

  /** One item that the host refuses stays owed. The others go on. */
  async function each<T>(hostId: string, items: readonly T[], send: (item: T) => Promise<void>) {
    for (const item of items) {
      try {
        await send(item);
      } catch (error) {
        if (isTransport(error)) throw error;
        logger.warn('a host refused what it is owed', { hostId, error });
      }
    }
  }

  /** Every run whose end the host has not confirmed. */
  const owedStops = (hostId: string) =>
    runsOfHost(db, hostId, ['tombstoned', 'accepted']).filter(
      ({ state, pending_control }) => state === 'tombstoned' || pending_control === 'stop',
    );

  /** Stops that a host took on a link. Each stays owed until its log says how the run ended. */
  const taken = new WeakMap<CoreSession, Set<string>>();
  const stops = (session: CoreSession) =>
    each(session.hostId, owedStops(session.hostId), async ({ run_id: runId, state }) => {
      if (state === 'accepted' && taken.get(session)?.has(runId)) return;
      const { known } = await session.call.hostlink.runs.control({
        ...{ action: 'stop', runId, controlId: stopId(runId) },
      });
      db.write((tx) => {
        const row = hostRun(tx, runId);
        if (row?.state === 'tombstoned') return outbox.end(tx, row);
        if (row?.state !== 'accepted') return;
        if (known) return void taken.set(session, (taken.get(session) ?? new Set()).add(runId));
        // The host lost the run, so its log will never tell how it ended.
        outbox.end(tx, row);
        deps.mirrors.move(tx, runId, {
          ...{ to: 'cancelled', at: deps.clock.now(), principal: 'system' },
        });
      });
    });

  /** The same for runs whose conversation is gone. The list of its runs says where one of them is. */
  const givenUp = (session: CoreSession) =>
    each(session.hostId, owed.givenUp(session.hostId), async (runId) => {
      const { known } = await session.call.hostlink.runs.control({
        ...{ action: 'stop', runId: runId as `run_${string}`, controlId: stopId(runId) },
      });
      if (!known) db.write((tx) => owed.foundOut(tx, session.hostId, runId));
    });

  const deletions = (session: CoreSession) =>
    each(session.hostId, owed.deletions(session.hostId), async (item) => {
      const { hostId } = session;
      const mirror = mirrorRow(db, item.session);
      const over = () =>
        db.write((tx) => owed.deleted(tx, hostId, ({ controlId }) => controlId === item.controlId));
      if (!mirror || mirror.sync_state === 'detached') return over();
      if (!mirror.mirror_of) {
        // The host answers for its first run before it has a session with messages.
        const asked = runsOfSession(db, mirror.id).some(({ state }) =>
          ['dispatching', 'tombstoned'].includes(state),
        );
        return asked ? undefined : over();
      }
      const { controlId, messageId } = item;
      try {
        await session.call.hostlink.messages.delete({
          ...{ hostSessionId: mirror.mirror_of, controlId, messageId },
        });
      } catch (error) {
        if (asKodaError(error).code !== 'message.not_found') throw error;
        return over();
      }
      // Its log takes the words away here too. Until then the message stays hidden.
      await pull.toHead(session, mirror.id);
      over();
    });

  const closes = (session: CoreSession) =>
    each(session.hostId, owed.closes(session.hostId), async (item) => {
      await session.call.hostlink.sessions.close({
        ...{ hostSessionId: item.session, delete: item.delete },
      });
      db.write((tx) => owed.closed(tx, session.hostId, item));
    });

  const answers = (session: CoreSession) =>
    each(session.hostId, approvals.owed(session.hostId), (row) => approvals.send(session, row));

  /** The runs whose keys went over a link. The next one says all of them again (R4990). */
  const told = new WeakMap<CoreSession, Set<string>>();
  /** Only for a run that the host has accepted and that nobody stopped (L24b §4.6 rule 3). */
  async function credentials(session: CoreSession, runId: string): Promise<void> {
    const wants = () => {
      const row = hostRun(db, runId);
      return row?.state === 'accepted' && row.pending_control === null ? row : undefined;
    };
    const row = wants();
    if (!row?.bundle_sha256) return;
    const { values, missing } = await deps.bundles.credentials(await bundles.of(row));
    if (!wants()) return;
    if (values.length) await session.call.hostlink.runs.credentials({ runId, credentials: values });
    const ends = values.flatMap(({ expiresAt }) => (expiresAt === undefined ? [] : [expiresAt]));
    // The refresh sees it as over, and comes again in a minute (R4964).
    if (missing) ends.push(deps.clock.now());
    else told.set(session, (told.get(session) ?? new Set()).add(runId));
    db.write((tx) =>
      patchHostRun(tx, runId, {
        ...{ credentials_sent: 1, credentials_expire_at: ends.length ? Math.min(...ends) : null },
      }),
    );
  }

  return {
    /**
     * A Core with another contract knows only `system.v1` (L24b §5.22). It stops the runs. That it
     * did stays owed until both sides speak the same contract again, so nothing is written here.
     */
    async stopsOfFrozen(session: CoreSession): Promise<void> {
      const runIds = owedStops(session.hostId).map(({ run_id }) => run_id as `run_${string}`);
      if (runIds.length) await session.call.system.v1.stopRuns({ runIds });
    },
    credentials: (session: CoreSession, runId: string) =>
      turns.run(session.hostId, async () => {
        try {
          await credentials(session, runId);
        } catch (error) {
          if (isTransport(error)) throw error;
          // The run waits there for its keys. They go again with the next link, or once the vault
          // of this desktop is open.
          logger.warn('no keys for a run on a host', { runId, error });
        }
      }),
    /** Reconnect step 8, and after the vault was opened: every run without its keys. */
    async allCredentials(session: CoreSession): Promise<void> {
      // The Core of the host may be another one than before, and those values are nowhere now.
      for (const { run_id } of runsOfHost(db, session.hostId, ['accepted']))
        if (!told.get(session)?.has(run_id)) await this.credentials(session, run_id);
    },
    stops: (session: CoreSession) =>
      turns.run(session.hostId, async () => {
        await stops(session);
        await givenUp(session);
      }),
    deletions: (session: CoreSession) => turns.run(session.hostId, () => deletions(session)),
    answers: (session: CoreSession) => turns.run(session.hostId, () => answers(session)),
    closes: (session: CoreSession) => turns.run(session.hostId, () => closes(session)),
    /** A stop goes before everything else. */
    async all(session: CoreSession): Promise<void> {
      await this.stops(session);
      await this.deletions(session);
      await this.closes(session);
    },
  };
}
export type Delivery = ReturnType<typeof createDelivery>;
