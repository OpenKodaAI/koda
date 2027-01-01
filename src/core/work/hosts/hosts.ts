import { KodaError } from '../../kernel';
import type { HostInstall } from '@koda/contracts/entities/automations';
import { createCopies } from './copies';
import { createElsewhere, goneView, installView } from './elsewhere';
import { createHome } from './home';
import { createInstalls } from './installs';
import { createNotes } from './notes';
import type { HostWorkDeps } from './ports';
import { createReceivers } from './receivers';
import { createSpecs } from './spec';
import { createSync } from './sync';

/** Automations on a host, seen from this computer (L18 §5.13, L19 §5.4, L17 §3.4). */

export function createHostWork(deps: HostWorkDeps) {
  const { seam } = deps;
  const notes = createNotes(deps);
  const specs = createSpecs({ ...deps, notes });
  const moves = createInstalls({ ...deps, notes, specs });
  const sync = createSync({ ...deps, notes, moves });
  const viewOf = (id: string, hostId: string): HostInstall => {
    const install = seam.installs.of(id);
    return install ? installView(install) : goneView(hostId, notes.get(id)?.rev ?? 1);
  };

  return {
    /** For `core/work/automations`: who fires, and what a person sees of it. */
    elsewhere: createElsewhere({ seam, notes, moves }),
    /** For `core/work/intake`: the registrations of the hosts. */
    receivers: createReceivers({ seam, notes }),

    async install(input: {
      automationId: string;
      hostId: string;
      copyKnowledge?: boolean | undefined;
    }): Promise<HostInstall> {
      await moves.install(input.automationId, input.hostId, input.copyKnowledge ?? false);
      return viewOf(input.automationId, input.hostId);
    },
    uninstall(automationId: string): HostInstall {
      const hostId = moves.uninstall(automationId);
      return viewOf(automationId, hostId);
    },
    copies: createCopies(deps, moves),
    takeOver: moves.takeOver,
    removeAll: moves.removeAll,
    lost: moves.lost,

    /** What the reconcile call sends for an install that is wanted (L24b §5.33.4). */
    spec: specs.of,
    /** What the trigger of an installed automation watches, also while it is paused. */
    watches: (automationId: string) => notes.get(automationId)?.watches ?? [],
    observed: sync.observed,
    /** The run sync, in pages, and its end (L24b §5.33.9). */
    runs: sync.runs,
    runsDone: sync.done,

    home: createHome(deps),

    /** Before the first link: what changed while nothing watched, and results that were left over. */
    start(): void {
      moves.followAll();
      for (const hostId of new Set(seam.installs.wanted().map((install) => install.hostId)))
        sync.done(hostId).catch((error: unknown) => {
          deps.logger.warn('results of a host wait for the next start', { hostId, error });
        });
    },
    /** Agents, memory or skills changed. */
    refresh: moves.followAll,
  };
}

export type HostWork = ReturnType<typeof createHostWork>;

/** Without the owner of hosts there is no host that could take anything. */
export const noHosts = (): never => {
  throw new KodaError('automation.host_not_autonomous');
};
