import { AsyncIteratorClass } from '@orpc/contract';
import type { HostTarget } from '@koda/contracts/host-builds';
import type { HostServices } from '@koda/contracts/rpc/connection-service';
import { resourceDirs } from '../../catalogue';
import { createPinnedDownload } from '../../egress-proxy';
import {
  browseHost,
  createHostDrivers,
  createHostForwards,
  createHostInstaller,
  createHostMetrics,
  openHostBuilds,
  openPosixDriver,
  openWindowsDriver,
  type ConnectionManager,
  type HostLink,
  type HostTraits,
  type RuntimePin,
} from '../../hosts';
import { KodaError } from '../../kernel';
import type { TerminalSessions } from '../../terminals';
import { POSIX_STREAM_SUPERVISOR } from '../../workspace';
import type { M3Area } from './m3';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** What goes over the link of a host: its driver, its ports, its numbers and its folders (L24b). */

export interface HostUseDeps {
  procs: Pick<M3Area['procs'], 'processes' | 'egress'>;
  /** Ports that the terminals saw. They are built after the hosts. */
  listeners(): ReturnType<TerminalSessions['hostListeners']>;
}
type Served = Required<Pick<NonNullable<HostServices['hosts']>, 'metrics' | 'browse' | 'forwards'>>;

interface HostFacts {
  kind: 'local' | 'ssh';
  archived_at: number | null;
}
/** Whether the host is one that Koda still works on. */
export const servesWork = (row: HostFacts | undefined): boolean =>
  row?.kind === 'ssh' && row.archived_at === null;

export function buildHostUse(
  k: Kernel,
  links: ConnectionManager,
  find: (id: string) => HostFacts | undefined,
  deps: HostUseDeps,
) {
  const logger = k.logger.child({ module: 'hosts' });
  const { processes, egress } = deps.procs;
  const serves = (id: string) => servesWork(find(id));
  const check = (id: string) => {
    if (!serves(id)) throw new KodaError('host.not_found');
  };
  const builds = openHostBuilds({
    resourceDirs: k.ports.resourcesDir ? [k.ports.resourcesDir] : resourceDirs(import.meta.url),
    download: createPinnedDownload({ egress, owner: 'host-install' }),
    logger,
  });
  const installer = createHostInstaller({ builds, ids: k.ids });

  const drivers = createHostDrivers({
    links,
    open(link, options) {
      if (link.platform === 'windows')
        return openWindowsDriver(link, { clock: k.clock, ids: k.ids, builds }, options);
      const { ensureHelper: helper } = installer;
      const files = { clock: k.clock, ids: k.ids, streamSupervisor: POSIX_STREAM_SUPERVISOR };
      return openPosixDriver(link, { ...files, helper }, options);
    },
    processes: processes.hosts,
    serves,
    trashDays: () => settingOf(k, 'tools.trashRetentionDays'),
    ids: k.ids,
    logger,
  });
  const detected = (hostId: string) =>
    deps.listeners().flatMap((one) => (one.hostId === hostId ? one.ports : []));
  const forwards = createHostForwards({ ...k, links, logger, check, serves, detected });
  const metrics = createHostMetrics({ links, clock: k.clock, logger });

  const services: Served = {
    metrics({ id }, { signal }) {
      check(id);
      const over = new AbortController();
      const both = signal ? AbortSignal.any([over.signal, signal]) : over.signal;
      const frames = metrics.watch(id, both);
      return new AsyncIteratorClass(
        () => frames.next(),
        async () => {
          over.abort();
          await frames.return();
        },
      );
    },
    async browse({ id, path }, { signal }) {
      check(id);
      return browseHost(await drivers.of(id).driver(signal), path);
    },
    forwards: {
      list: ({ hostId }) => forwards.list(hostId),
      async open({ hostId, remotePort, remoteHost }, { principal: by, signal }) {
        const value = await forwards.open({ hostId, remotePort, remoteHost, by, signal });
        return { value, changeSeq: k.feed.head() };
      },
      close({ id }, { principal }) {
        forwards.close(id, principal);
        return { value: { ok: true as const }, changeSeq: k.feed.head() };
      },
    },
  };
  return {
    /** Whether this version has the program for the way out of a sandbox there (L24b §5.7). */
    bridged: (target: HostTarget) => !!builds.manifest.hostHelpers[target]?.kodaNetbridge,
    /** The driver of the screen of a host (L23 §5.11). */
    desk: {
      offered: (target: HostTarget) => !!builds.manifest.hostHelpers[target]?.kodaDesk,
      async place(
        hostId: string,
        wanted: HostTarget,
        signal: AbortSignal,
      ): Promise<string | undefined> {
        const { target, namespace, script, upload } = await drivers.of(hostId).driver(signal);
        if (target === null) return undefined;
        // The driver of a Windows host takes one build for both processors.
        const host = { target: target.startsWith('win32') ? wanted : target, namespace, script };
        return installer.ensureHelper({ ...host, upload }, 'kodaDesk', signal);
      },
    },
    installer,
    /** The archive of a runtime, read by this computer for a host that cannot (L24b §5.34). */
    openRuntime: ({ size }: RuntimePin, url: string, signal: AbortSignal) =>
      builds.download(url, size, signal),
    /** What the driver of a link that works found out. The test of a host leaves nothing there. */
    traits: async (link: HostLink): Promise<HostTraits> =>
      (await drivers.opened(link)?.catch(() => undefined))?.traits() ?? {},
    drivers,
    forwards,
    metrics,
    services,
    /** The row that decides whether a device opens a port without a yes here (L24b §5.9). */
    forwardAccess(input: unknown) {
      const { hostId, remotePort } = (input ?? {}) as { hostId?: unknown; remotePort?: unknown };
      return {
        detected:
          typeof hostId === 'string' && detected(hostId).some(({ port }) => port === remotePort),
      };
    },
    stop(): void {
      metrics.stop();
      forwards.stop();
      drivers.stop();
    },
  };
}
export type HostUse = ReturnType<typeof buildHostUse>;
