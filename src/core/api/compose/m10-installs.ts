import { createInstalls, type HostInstallsModule, type HostRunsModule } from '../../hosts';
import type { IntegrationHostManager } from '../../integrations';
import type { Storage } from '../../storage';
import type { HostWork } from '../../work/hosts';
import type { ForgeTarget } from '../../forge';
import { late } from './late';
import type { DesktopAutonomy } from './m10-autonomy-desktop';
import { installContents } from './m10-install-content';
import type { BundleParts, BundlePartsDeps } from './m10-bundle-parts';
import type { HostLinks } from './m10-hosts';
import type { Kernel } from './types';

/**
 * The automations of this desktop on its hosts (L24b §4.8, §5.33.4) over the rest of the Core. It
 * is built before the automations and before "Run on its own", which both work with it.
 */

const DAY = 24 * 3_600_000;

export function desktopInstalls(
  k: Kernel,
  deps: Pick<BundlePartsDeps, 'connections' | 'secrets' | 'm3'> & {
    links: HostLinks;
    storage: Pick<Storage, 'blobs'>;
    parts: BundleParts;
    knowledge: Parameters<typeof installContents>[1]['knowledge'];
    runs: Pick<HostRunsModule, 'push' | 'catchUp'>;
    grants: Pick<IntegrationHostManager, 'settle'>;
  },
) {
  const { links, storage, runs } = deps;
  const { rows, cores } = links;
  const work = late<HostWork>('automations of hosts');
  const repository = late<(repoId: string) => ForgeTarget | null>('repositories of automations');
  const autonomy = late<Pick<DesktopAutonomy, 'module' | 'vault'>>('autonomy of hosts');
  const module: HostInstallsModule = createInstalls({
    ...{ db: k.db, clock: k.clock, ids: k.ids, feed: k.feed, events: k.events },
    ...{ domainBus: k.domainBus, cores, sync: cores.sync, blobs: storage.blobs },
    logger: k.logger.child({ module: 'host-installs' }),
    runs: { push: runs.push, catchUp: runs.catchUp },
    build: installContents(
      k,
      { ...deps, repository: (repoId) => repository.get()(repoId) },
      work.get,
    ),
    vault: { want: (tx, hostId, wants) => autonomy.get().vault.want(tx, hostId, wants) },
    accounts: deps.grants,
    host(hostId) {
      const row = rows.find(hostId);
      if (!row) return undefined;
      const days = row.autonomy_max_offline_days;
      return {
        webhookBase: row.autonomy_webhook_base,
        leaseMs: days === null ? null : days * DAY,
      };
    },
    work: work.get,
    deliver: (hostId) => autonomy.get().module.deliver(hostId),
  });
  for (const step of module.steps) cores.step(step);
  cores.parting(module.part);

  return {
    ...module,
    /** Each once, before anything starts. */
    bind: work.set,
    projects: repository.set,
    connect: autonomy.set,
    start(): void {
      // Safe mode arms no timers (L01 §5.3).
      if (!k.config.safeMode) module.start();
    },
  };
}
export type DesktopInstalls = ReturnType<typeof desktopInstalls>;
