import type { HostServices } from '@koda/contracts/rpc/connection-service';
import { PORTABLE_ACK_VERSION } from '@koda/contracts/host-meta';
import { asKodaError, KodaError } from '../../kernel';
import type { CoreMeeting } from '../link';
import type { CoreSession } from '../link/ports';
import type { HostLink } from '../ports';
import { createIdle } from './idle';
import type { CoreUpdateDeps } from './ports';
import { createCoreRecords, createReplace, type CoreJob } from './replace';
import { createRetirement } from './retire';

export type { CoreUpdateDeps } from './ports';
export { CORE_EVENTS, nextCoreState, type CoreEvent } from './state';

type Services = Required<
  Pick<NonNullable<HostServices['hosts']>, 'installCore' | 'updateCore' | 'job'>
>;

/**
 * The life of the Core that Koda keeps on a host (L24b §4.3, §5.13, §5.22). It gets there when a
 * person asks for it or when the first message waits for it, and it follows the version of this
 * desktop: at once while it has no work, else as soon as it is done.
 */
export function createCoreUpdates(deps: CoreUpdateDeps) {
  const { db, rows, feed, links, cores, version, logger, jobs } = deps;
  const changing = new Set<string>();
  const idle = createIdle(deps);
  const move = createCoreRecords(deps);
  const replace = createReplace(deps, { move, idle, changing });
  /** Connections on which an update that nobody asked for has failed. The next one tries again. */
  const failed = new Map<string, HostLink>();

  const open = new Map<string, CoreJob>();
  const retirement = createRetirement(deps, changing);

  function run(hostId: string, wanted: CoreJob): `job_${string}` {
    const known = jobs.running(hostId, 'core');
    const job = open.get(hostId);
    if (known && job) {
      job.stopRuns ||= wanted.stopRuns;
      job.repair ||= wanted.repair;
      job.portableAckVersion ??= wanted.portableAckVersion;
      idle.wake(hostId);
      return known.id;
    }
    return begin(hostId, { ...wanted });
  }
  function begin(hostId: string, job: CoreJob): `job_${string}` {
    open.set(hostId, job);
    return jobs.begin(hostId, 'core', async (step, signal) => {
      try {
        await replace(hostId, job, step, signal);
        failed.delete(hostId);
      } catch (error) {
        const link = links.current(hostId);
        // A try that the connection or the end of Koda cut has not failed.
        const cut = signal.aborted || asKodaError(error).code === 'host.offline';
        if (link && !cut) failed.set(hostId, link);
        logger.warn('the Core of a host is not in place', { hostId, error });
        throw error;
      }
      void deps.probe(hostId).catch(() => undefined);
    }).id;
  }
  const automatic = (hostId: string): boolean => {
    const link = links.current(hostId);
    return deps.automatic && link !== undefined && failed.get(hostId) !== link;
  };
  const system = { key: false, stopRuns: false, repair: false, principal: 'system' } as const;

  /** The first message for a host whose Core is not there yet. */
  function use(hostId: string): void {
    const row = rows.find(hostId);
    if (row?.mode !== 'remote-core' || row.core_version !== null) return;
    if (row.core_state !== 'none' || row.cleanup_pending || row.archived_at !== null) return;
    if (automatic(hostId) && deps.wanted(hostId)) run(hostId, { ...system, key: true });
  }

  function served(hostId: string) {
    const row = rows.get(hostId);
    if (row.mode !== 'remote-core') throw new KodaError('host.mode_unavailable');
    if (row.archived_at !== null || row.cleanup_pending) throw new KodaError('host.not_found');
    return row;
  }
  const answer = (jobId: `job_${string}`) => ({ value: { jobId }, changeSeq: feed.head() });

  const services: Services = {
    async installCore({ id, portableAckVersion }, { signal }) {
      const { core_version: before, capabilities } = served(id);
      const agreed = before !== null || portableAckVersion === PORTABLE_ACK_VERSION;
      if (capabilities?.portable && !agreed) throw new KodaError('host.portable_ack_required');
      await links.need(id, signal);
      if (before !== null && (await idle.works(id))) throw new KodaError('host.busy');
      const how = { key: true, stopRuns: false, repair: true } as const;
      return answer(run(id, { ...how, portableAckVersion, principal: 'local-desktop' }));
    },
    async updateCore({ id, whenIdle, stopRuns = false }, { signal }) {
      const row = served(id);
      if (row.core_state === 'newer_on_host') throw new KodaError('host.core_newer');
      await links.need(id, signal);
      if (!whenIdle && !stopRuns && (await idle.works(id))) throw new KodaError('host.busy');
      const key = row.core_version === null;
      return answer(run(id, { key, stopRuns, repair: false, principal: 'local-desktop' }));
    },
    job: ({ jobId }, { signal }) => jobs.watch(jobId, undefined, signal),
  };

  const offs = [
    // The version before does not start any more, so nothing of it will say what it is.
    cores.onStatus((hostId, { state }) => {
      if (state !== 'core_down' || rows.find(hostId)?.core_version === version) return;
      if (automatic(hostId)) run(hostId, system);
    }),
    links.onStatus((hostId, now, before) => {
      if (now.state === 'online' && before.state !== 'online') {
        use(hostId);
        if (deps.automatic) retirement.look(hostId);
      }
      if (now.state !== 'online') failed.delete(hostId);
    }),
  ];

  return {
    services,
    /** Nobody links with this Core now, and nobody starts it. */
    changing: (hostId: string): boolean => changing.has(hostId),
    use,

    /** A Core answers, and this is its version. */
    met({ hostId }: Pick<CoreSession, 'hostId'>, coreVersion: string, meeting: CoreMeeting): void {
      const now = { core_version: coreVersion };
      if (meeting === 'newer') return move(hostId, 'newer', now);
      if (coreVersion === version && meeting === 'fits') return move(hostId, 'same', now);
      // It was tried on this connection. The next one tries it again.
      if (meeting === 'fits' && failed.has(hostId)) return move(hostId, 'kept', now);
      if (automatic(hostId)) {
        db.write((tx) => rows.update(tx, hostId, now));
        run(hostId, system);
        return;
      }
      move(hostId, meeting === 'contract' ? 'incompatible' : 'differs', now);
    },

    /** Koda leaves the host: what works on it ends first. */
    cancel: (hostId: string) => jobs.cancel(hostId),

    start(): void {
      // An install that was cut by the end of the last Core.
      for (const { id, core_state: state, core_version: before } of rows.all())
        if (state === 'installing') move(id, before === null ? 'cut' : 'kept');
    },
    stop(): void {
      retirement.stop();
      for (const off of offs) off();
      idle.stop();
      void jobs.cancel();
    },
  };
}
export type CoreUpdates = ReturnType<typeof createCoreUpdates>;
