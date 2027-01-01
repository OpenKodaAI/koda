import { availableParallelism } from 'node:os';
import type { ReportServices } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import { createProcessProbe, type ProcessesModule } from '../../processes';
import type { Providers } from '../../providers';
import {
  BACKGROUND_MS,
  createSampler,
  createSyncStatus,
  type FocusedCode,
  type SnapshotSources,
  type StatusDeps,
  type SyncOwner,
} from '../../status';
import type { TerminalSessions } from '../../terminals';
import type { HostLinks } from './m10-hosts';
import type { RemoteAccess } from './m10-remote';
import type { Kernel } from './types';

/** The machine, sync, focus and limits of the status bar (L22) over the other modules. */

const LISTED = 50;

export interface StatusParts {
  sources: Pick<
    StatusDeps,
    'code' | 'sync' | 'metrics' | 'chips' | 'hosts' | 'standing' | 'remote'
  >;
  services: NonNullable<ReportServices['status']>;
  /** Called when a part without an event of its own has another value. */
  onChanged(listener: () => void): void;
}

export function buildStatusParts(
  k: Kernel,
  deps: {
    processes: Pick<ProcessesModule, 'owners' | 'probe'>;
    terminals: Pick<TerminalSessions, 'pids'>;
    ports: Pick<NonNullable<SnapshotSources['terminals']>, 'ports'>;
    code: FocusedCode;
    providers: Pick<Providers, 'chips'>;
    sync: readonly SyncOwner[];
    hosts: Pick<HostLinks, 'counts' | 'onStatus'> & {
      forwards: Pick<HostLinks['forwards'], 'open' | 'onChange'>;
    };
    standing: SnapshotSources['standing'];
    remote: Pick<RemoteAccess, 'snapshot'>;
  },
): StatusParts {
  const bridge = k.ports.hostBridge;
  let changed: () => void = () => undefined;
  const sync = createSyncStatus({ db: k.db, clock: k.clock, owners: deps.sync });
  const online = (value: boolean) => {
    if (sync.setOnline(value)) changed();
  };
  k.bus.on('network.changed', (event) => online(event.online));
  const sampler = createSampler({
    clock: k.clock,
    logger: k.logger.child({ module: 'status' }),
    probe: createProcessProbe({
      platform: k.ports.runtime.platform as NodeJS.Platform,
      clock: k.clock,
      runner: deps.processes.probe,
      env: process.env,
    }),
    owners: {
      running: () => [
        ...deps.processes.owners.running(),
        // The process that holds the shells is a child of main, so the tree of the Core has none.
        ...deps.terminals.pids().map((pid) => ({ pid, owner: 'terminal' as const })),
      ],
    },
    app: { read: () => (bridge ? bridge.call('os.appMetrics', {}) : Promise.resolve(null)) },
    corePid: process.pid,
    cores: availableParallelism,
    changed: () => changed(),
    online,
  });
  k.bus.on('core.stopping', () => sampler.stop());
  deps.hosts.onStatus(() => changed());
  deps.hosts.forwards.onChange(() => changed());

  return {
    sources: {
      code: deps.code,
      sync,
      metrics: sampler,
      chips: deps.providers.chips,
      hosts: deps.hosts,
      standing: deps.standing,
      remote: deps.remote,
    },
    services: {
      syncNow: ({ kinds }) => ({ value: sync.now(kinds), changeSeq: k.feed.head() }),
      async openPort({ port, hostId }, { principal: by, signal }) {
        // L20's list, never a number that the caller made up.
        const row = deps.ports
          .ports()
          ?.find((item) => item.port === port && item.hostId === (hostId ?? null));
        if (!row) throw new KodaError('status.port_not_listed');
        if (!bridge) throw new KodaError('core.no_host');
        const { forwards } = deps.hosts;
        const url = hostId
          ? (row.localUrl ??
            (await forwards.open({ hostId, remotePort: port, by, signal })).localUrl)
          : `http://localhost:${port.toString()}/`;
        await bridge.call('os.openExternal', { url, source: 'server' });
        return { value: { ok: true as const }, changeSeq: k.feed.head() };
      },
      async processes() {
        const last = sampler.current();
        if (!last || k.clock.now() - last.sampledAt > BACKGROUND_MS) await sampler.once();
        return (sampler.current()?.rows ?? []).slice(0, LISTED);
      },
    },
    onChanged(listener) {
      changed = listener;
    },
  };
}
