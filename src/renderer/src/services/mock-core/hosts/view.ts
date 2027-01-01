import type {
  HostDetailView,
  HostMetrics,
  HostView,
  ManagedRuntime,
} from '@koda/contracts/views/hosts';
import type { MockKernel } from '../kernel';
import { statusOf, type MockHost, type MockHosts } from './state';
import { checkKey, wayTo } from './way';

/** A machine that does little, with numbers that move with the time. */
export function metricsOf(row: MockHost, kernel: MockKernel): HostMetrics | undefined {
  if (row.link.state !== 'online') return undefined;
  const total = row.capabilities?.memTotalBytes ?? null;
  const tick = Math.floor((kernel.now() - kernel.startedAt) / 5_000) % 7;
  return {
    cpuPct: 12 + tick * 3,
    memUsedBytes: total === null ? null : Math.round(total * (0.41 + tick / 100)),
    memTotalBytes: total,
    diskFreeBytes: 182_000_000_000,
    diskTotalBytes: 494_000_000_000,
    // PowerShell has no such number.
    load1: row.capabilities?.platform === 'windows' ? null : 1.2,
    at: kernel.iso(),
  };
}

export function hostView(row: MockHost, kernel: MockKernel): HostView {
  const { id, name, kind, runs } = row;
  if (kind === 'local') return { id, name, kind, status: 'online', activeRuns: runs };
  const { state } = row.link;
  const error = row.link.error ?? (state === 'online' ? row.core.error : undefined);
  const metrics = metricsOf(row, kernel);
  return {
    id,
    name,
    kind,
    address: row.address ?? row.sshConfigAlias ?? '',
    status: statusOf(row),
    mode: row.mode,
    linkState: state,
    coreState: row.core.state,
    ...(row.core.version ? { coreVersion: row.core.version } : {}),
    ...(row.mode === 'remote-core'
      ? {
          autonomy: {
            enabled: row.autonomyOn,
            bootService: row.boot ?? ('none' as const),
            installs: 0,
          },
        }
      : {}),
    activeRuns: runs,
    ...(row.lastSeenAt ? { lastSeenAt: row.lastSeenAt } : {}),
    ...(error ? { error: { key: error } } : {}),
    ...(row.link.via ? { via: row.link.via } : {}),
    ...(row.hidden ? { hidden: true } : {}),
    ...(metrics ? { metrics } : {}),
    ...(row.capabilities
      ? { sandbox: row.capabilities.sandbox, platform: row.capabilities.platform }
      : {}),
    ...(row.killSwitchOn ? { killSwitchOn: true } : {}),
    ...(row.cleanupPending ? { cleanupPending: true } : {}),
    ...(row.archivedAt ? { archivedAt: row.archivedAt } : {}),
  };
}

/** The runtimes that a Koda like this one pins. */
export function offered({ capabilities }: MockHost): HostDetailView['offeredRuntimes'] {
  if (!capabilities) return [];
  const archive = capabilities.platform === 'windows' ? 'zip' : 'tar.gz';
  const of = (kind: ManagedRuntime, version: string, bytes: number) => ({
    ...{ kind, version, bytes, directory: `~/.koda/runtime/${kind}-${version}` },
    url: `https://example.com/${kind}-${version}.${archive}`,
  });
  return [of('node', '26.15.0', 61_480_000), of('uv', '0.13.16', 17_250_000)];
}

export function detailView(row: MockHost, hosts: MockHosts, clientId: string): HostDetailView {
  const {
    runs: _runs,
    autonomyOn: _on,
    core: _core,
    link,
    archivedAt: _at,
    cleanupPending: _pending,
    cleanupError: _stop,
    adminUndo: _undo,
    corePlace: _place,
    killSwitchOn: _switch,
    knownHosts: _known,
    ...settings
  } = row;
  const { shownKey, prompt } = link;
  const way = wayTo(hosts, row);
  let mine: HostDetailView['prompt'];
  // Another window is not asked.
  if (prompt?.clientId === clientId) {
    const { clientId: _client, withdraw: _withdraw, ...asked } = prompt;
    mine = asked;
  }
  return structuredClone({
    ...settings,
    ...hostView(row, hosts.kernel),
    offeredRuntimes: offered(row),
    ...(way.length > 0 ? { jumpHostIds: way } : {}),
    ...(shownKey ? { shownKey, keyCheck: checkKey(row) } : {}),
    ...(mine ? { prompt: mine } : {}),
  });
}
