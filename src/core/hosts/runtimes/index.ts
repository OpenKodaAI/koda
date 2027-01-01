import type { HostServices } from '@koda/contracts/rpc/connection-service';
import type { ManagedRuntime } from '@koda/contracts/views/hosts';
import { publishEvent } from '../../db';
import { asKodaError, KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import type {
  HostInstaller,
  BundleTarget,
  InstallHost,
  InstallOptions,
  OpenRuntime,
  RuntimePin,
} from '../install';
import type { HostJobs } from '../jobs';
import type { HostConnections, HostLink } from '../ports';
import { hostChanged, type RecordDeps } from '../registry/records';
import type { HostRow } from '../registry/rows';

export interface HostRuntimeDeps extends RecordDeps {
  jobs: Pick<HostJobs, 'begin' | 'running'>;
  installer: Pick<HostInstaller, 'ensureRuntime' | 'claimRuntimes'>;
  links: Pick<HostConnections, 'need'>;
  /** The host as the installer sees it. `host.unsupported_platform` without a build for it. */
  open(link: HostLink, signal: AbortSignal): Promise<InstallHost>;
  /** What this version pins for a platform. Undefined where none runs. */
  pin(
    kind: ManagedRuntime,
    target: BundleTarget,
    capabilities: HostRow['capabilities'],
  ): RuntimePin | undefined;
  download: OpenRuntime;
}

type Services = Required<Pick<NonNullable<HostServices['hosts']>, 'installRuntime'>>;

const majorOf = (version: string) => version.split('.')[0];

/**
 * Node and uv on a host that has none that MCP servers can use (L24b §5.34). The first one takes a
 * yes of a person. That yes covers later versions of the same major, which come when they are
 * needed (L15 §5.17).
 */
export function createHostRuntimes(deps: HostRuntimeDeps) {
  const { db, rows, feed, clock, jobs, links, installer } = deps;
  const turns = createKeyedMutex();
  /** Connections on which this namespace has said what it uses. */
  const claimed = new Map<string, HostLink>();
  /** What failed on a connection without anybody asking. The next connection tries it again. */
  const failed = new Map<string, { link: HostLink; error: KodaError }>();

  function consented(
    hostId: string,
    { kind, version }: RuntimePin,
    by: 'local-desktop' | 'system',
  ) {
    db.write((tx) => {
      const known = rows.get(hostId).managed_runtimes;
      const consentedAt = by === 'system' ? (known[kind]?.consentedAt ?? clock.now()) : clock.now();
      const managed_runtimes = { ...known, [kind]: { version, consentedAt } };
      rows.update(tx, hostId, { managed_runtimes });
      const id = rows.get(hostId).id;
      const entity = { entityKind: 'host', entityId: id };
      publishEvent(deps, tx, 'host.runtime_installed', by, { hostId: id, kind, version }, entity);
      hostChanged(deps, tx, hostId);
    });
  }

  /** Leaves the version of this Koda on the host, and gives the full path of its program. */
  async function bring(
    hostId: string,
    kind: ManagedRuntime,
    by: 'local-desktop' | 'system',
    options: InstallOptions,
  ): Promise<string | undefined> {
    const link = await links.need(hostId, options.signal);
    return turns.run(`${hostId}/${kind}`, async () => {
      const host = await deps.open(link, options.signal);
      const row = rows.get(hostId);
      const known = row.managed_runtimes;
      const pin = deps.pin(kind, host.target, row.capabilities);
      if (!pin) throw new KodaError('host.unsupported_platform');
      const given = known[kind];
      if (by === 'system') {
        if (!given || majorOf(given.version) !== majorOf(pin.version)) return undefined;
        const before = failed.get(`${hostId}/${pin.sha256}`);
        if (before?.link === link) throw before.error;
      }
      try {
        const { program } = await installer.ensureRuntime(host, pin, deps.download, options);
        if (given?.version !== pin.version || claimed.get(hostId) !== link) {
          const used = Object.entries({ ...known, [kind]: pin }).map(([name, { version }]) => ({
            ...{ kind: name as ManagedRuntime, version },
          }));
          await installer.claimRuntimes(host, used, options.signal);
          claimed.set(hostId, link);
        }
        if (by === 'local-desktop' || given?.version !== pin.version) consented(hostId, pin, by);
        failed.delete(`${hostId}/${pin.sha256}`);
        return program;
      } catch (error) {
        const known = asKodaError(error);
        const cut = options.signal.aborted || known.code === 'host.offline';
        if (!cut) failed.set(`${hostId}/${pin.sha256}`, { link, error: known });
        throw error;
      }
    });
  }

  const services: Services = {
    async installRuntime({ id, kind }, { signal }) {
      const row = rows.get(id);
      if (row.kind !== 'ssh' || row.archived_at !== null || row.cleanup_pending)
        throw new KodaError('host.not_found');
      const link = await links.need(id, signal);
      const { target } = await deps.open(link, signal ?? new AbortController().signal);
      if (!deps.pin(kind, target, rows.get(id).capabilities))
        throw new KodaError('host.unsupported_platform');
      const job =
        jobs.running(id, kind) ??
        jobs.begin(id, kind, async (onStep, over) => {
          await bring(id, kind, 'local-desktop', { signal: over, onStep });
        });
      return { value: { jobId: job.id }, changeSeq: feed.head() };
    },
  };

  return {
    services,
    /**
     * The program of a runtime that a person allowed for this host. Undefined without a yes that
     * covers the version of this Koda.
     */
    program: (hostId: string, kind: ManagedRuntime, signal: AbortSignal) =>
      rows.find(hostId)?.managed_runtimes[kind]
        ? bring(hostId, kind, 'system', { signal })
        : Promise.resolve(undefined),
  };
}
export type HostRuntimes = ReturnType<typeof createHostRuntimes>;
