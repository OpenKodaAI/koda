import { dirname, join } from 'node:path';
import { openLocalWay, type LocalModels } from '../../hosts';
import { localWays } from '../../host-side/link';
import { KodaError } from '../../kernel';
import type { DesktopServer } from '../../provider-net';
import type { ProviderNet } from '../../providers';
import { originOfModel } from './m10-bundle-models';
import type { HostLinks } from './m10-hosts';
import type { Kernel } from './types';

/** The model servers of a desktop for the runs that its hosts do (L24b §5.15, R5037). */

/** The half of the desktop: it opens the way over the SSH connection. */
export function localModels(
  net: Pick<ProviderNet, 'keyOrigin' | 'checkBaseUrl'>,
  { links, drivers }: Pick<HostLinks, 'links' | 'drivers'>,
): LocalModels {
  const isHere = (origin: string) => net.checkBaseUrl(origin, { hasKey: false }).loopback;
  return {
    origins({ models }) {
      const local = models.filter(({ connection }) => connection.kind === 'local');
      return [...new Set(local.map((model) => originOfModel(net, model)))].filter(isHere);
    },
    async open(hostId, origin, signal) {
      const link = links.current(hostId);
      if (!link) throw new KodaError('host.offline');
      return openLocalWay(link, await drivers.of(hostId).driver(signal), origin, signal);
    },
  };
}

/** The half of the host, whose loopback has no server of the person's. */
export function serversOfDesktop(k: Kernel, linked: () => boolean): DesktopServer {
  return localWays(join(dirname(k.opened.layout.root), 'run'), linked);
}
