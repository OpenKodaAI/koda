import type { HostPrivateFile } from '../../hosts';
import { isKodaError, KodaError } from '../../kernel';
import {
  openForwardedRuntimeBridge,
  type AdapterDeps,
  type ExternalStart,
  type ForwardChannel,
  type ForwardReservation,
} from '../../runtimes';
import type { HostCliFiles } from './m10-host-cli-files';
import type { HostMachines } from './m10-host-machines';
import { rulesOf } from '../../workspace';
import type { HostRunsService } from './m10-host-runs';
import type { HostLinks } from './m10-hosts';
import type { Kernel } from './types';

/** One agent CLI on an SSH host: its private folder, its way back and its start (L05 §5.14.2). */

export interface HostBridgeDeps {
  hosts: Pick<HostLinks, 'drivers' | 'rows'>;
  runs: Pick<HostRunsService, 'workspaceOf'>;
  machines: Pick<HostMachines, 'refuse' | 'unbridged'>;
  files: Pick<HostCliFiles, 'wroteBy'>;
}
type Prepare = NonNullable<AdapterDeps['prepareBridge']>;
type Prepared = Awaited<ReturnType<Prepare>>;
/** Who may use the bridge, as for a CLI of this computer. */
export type HostBridgeOwner = Pick<
  Parameters<typeof openForwardedRuntimeBridge>[0],
  'random' | 'mediation' | 'startup' | 'active' | 'rejected' | 'crossSession'
> & { attached(): boolean };

const blocked = () => new KodaError('runtime.blocked_by_policy');

export function hostBridges(k: Kernel, deps: HostBridgeDeps) {
  const { hosts, machines } = deps;

  return async function open(
    start: ExternalStart,
    base: Parameters<Prepare>[1],
    owner: HostBridgeOwner,
  ): Promise<Prepared> {
    const { hostId } = start;
    const namespace = hostId ? hosts.rows.find(hostId)?.namespace : undefined;
    if (!hostId || !namespace || start.bridge) throw blocked();
    const driver = await hosts.drivers.of(hostId).driver(start.signal);
    const id = k.ids.next('prc');
    const program = await driver.programs.open(id);
    const { folder } = program;
    const { basename, dirname } = rulesOf(folder);
    const files: HostPrivateFile[] = [];
    const over = new AbortController();
    let started = false;

    let reservation: ForwardReservation | null = null;
    const channel: ForwardChannel = {
      start,
      hostId,
      processId: id,
      namespace,
      runRoot: dirname(dirname(folder)),
      socketPath: program.socketPath,
      helper: machines.unbridged(hostId) === null,
      mediation: base.mediation === 'http-hook' ? 'helper' : base.mediation,
      signal: over.signal,
      get reservation() {
        return reservation;
      },
      async reserve(target, receive) {
        const at = 'socketPath' in target ? 'socket' : 'port';
        // A connection can only come after the grant below: the bridge has no receiver before it.
        const listener = await driver.programs
          .listen(id, at, (stream) => {
            stream.on('error', () => undefined);
            if (reservation) receive(reservation, reservation.endpoint, stream);
            else stream.destroy();
          })
          .catch((error: unknown) => {
            // Only the server of the host can refuse. Everything else ends the start.
            if (isKodaError(error) && error.code === 'host.forwarding_denied') return null;
            throw error;
          });
        if (!listener) return 'refused';
        const endpoint =
          'socketPath' in target ? target : { host: '127.0.0.1', port: listener.port };
        reservation = {
          channel,
          endpoint,
          signal: over.signal,
          stageToken(path, body) {
            if (started || dirname(path) !== folder) return Promise.reject(blocked());
            files.push({ name: basename(path), body });
            return Promise.resolve();
          },
          close: () => listener.close().catch(() => undefined),
        };
        return reservation;
      },
    };

    async function close(bridge?: { close(): Promise<void> }) {
      try {
        await bridge?.close();
      } finally {
        over.abort();
        files.length = 0;
        // A program that ran has taken its folder along, and a lost host is swept later.
        if (!started) await driver.programs.close(id).catch(() => undefined);
      }
    }

    let bridge: Awaited<ReturnType<typeof openForwardedRuntimeBridge>> | undefined;
    try {
      bridge = await openForwardedRuntimeBridge({
        clock: k.clock,
        random: owner.random,
        start,
        channel,
        processId: id,
        namespace,
        owner: () => (owner.attached() ? channel : null),
        get mediation() {
          return owner.mediation;
        },
        active: owner.active,
        ...(owner.startup ? { startup: owner.startup } : {}),
        rejected: owner.rejected,
        crossSession: owner.crossSession,
      });
      if (channel.helper && bridge.reason !== null) {
        // The host was said to have a way back. What the agent may do is decided again without it.
        machines.refuse(hostId);
        throw new KodaError(bridge.reason);
      }
      const command = bridge.spec ? await driver.hook() : undefined;
      if (bridge.spec && !command) throw new KodaError('runtime.helper_unavailable');
      const open = bridge;
      return {
        spec: open.spec,
        check: open.check,
        launch: { ...base, ...(command ? { helper: { command, args: open.args } } : {}) },
        scratch: () =>
          Promise.resolve({
            dir: folder,
            write(name, bytes) {
              files.push({ name, body: Buffer.from(bytes).toString('utf8') });
              return Promise.resolve();
            },
            close: () => Promise.resolve(),
          }),
        async spawn(argv, { env, runtimeEnvKeys: _, ...options }) {
          const writes = deps.files.wroteBy(start.workspace, id, driver);
          const workspace = deps.runs.workspaceOf(hostId, {
            // The CLI is no file tool: it reads and writes by itself, and its hook asks first.
            guard: () => 'outside_scope',
            principal: `agent:${start.agentId}`,
            program: { id, env, files, ...(writes ? { writes } : {}) },
            // The folder and the way back belong to this connection.
            driver: () => Promise.resolve(driver),
          });
          started = true;
          try {
            return await workspace.spawn(argv, { ...options, env: {} });
          } catch (error) {
            started = false;
            throw error;
          }
        },
        close: () => close(open),
      };
    } catch (error) {
      await close(bridge);
      throw error;
    }
  };
}
export type HostBridges = ReturnType<typeof hostBridges>;
