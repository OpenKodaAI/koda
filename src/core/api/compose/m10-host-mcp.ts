import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { PassThrough } from 'node:stream';
import { doorVariables, type HostDriver, type HostWay } from '../../hosts';
import { KodaError } from '../../kernel';
import { createHostLaunch, type HostLaunchDeps, type McpHostMachine } from '../../mcp';
import { hostFence } from '../../sandbox';
import type { ProcessHandle } from '../../workspace';
import type { HostWorkspaceOptions } from './m10-workspaces';
import type { HostRunsService } from './m10-host-runs';
import type { HostLinks } from './m10-hosts';
import { hostSteps } from './m10-host-mcp-steps';
import { servesWork } from './m10-host-use';
import { streamsOf } from './m10-host-streams';
import type { M3Area } from './m3';
import type { Kernel } from './types';

/** The stdio MCP servers of the SSH hosts without a Core (L15 §5.15, L24b §5.34). */

export interface HostMcpDeps {
  hosts: Pick<HostLinks, 'rows' | 'drivers' | 'runtimeOf'>;
  runs: Pick<HostRunsService, 'workspaceOf' | 'meet' | 'ground'>;
  procs: Pick<M3Area['procs'], 'egress' | 'killEngaged'>;
}
type Confined = NonNullable<Parameters<McpHostMachine['spawn']>[0]['confined']>;
type Around = NonNullable<NonNullable<HostWorkspaceOptions['program']>['around']>;

const PIECE = 256 * 1024;

async function* pieces(driver: HostDriver, path: string, signal?: AbortSignal) {
  for (let offset = 0; ;) {
    signal?.throwIfAborted();
    const piece = await driver.files.read(path, { offset, length: PIECE });
    if (piece.length === 0) return;
    yield piece;
    offset += piece.length;
  }
}

export function hostMcp(
  k: Kernel,
  deps: () => HostMcpDeps,
  use: Omit<HostLaunchDeps, 'machine' | 'ids'>,
) {
  /** The sandbox of the host around a server, with the hosts of its settings and no others. */
  const around =
    (hostId: string, serverId: string, { read, write, hosts }: Confined): Around =>
    async ({ id, command, driver }) => {
      const { denied, home } = placeOf(hostId);
      const listener =
        hosts.length > 0 ? await deps().procs.egress.openMcp({ serverId, hosts }) : null;
      let door: { at: number; close(): Promise<void> } | undefined;
      const close = async () => {
        await door?.close().catch(() => undefined);
        await listener?.close();
      };
      try {
        let way: HostWay = 'none';
        const env = { ...command.env };
        if (listener) {
          if (!(await driver.boxes.relay())) throw new KodaError('host.forwarding_denied');
          door = await driver.boxes.door(id, listener.port);
          way = { door: door.at };
          Object.assign(env, doorVariables(listener.proxyUrl, door.at));
        }
        // What Koda keeps on the host is not among these roots, except for what this server needs.
        const denylist = denied.filter((path) => path !== posix.join(home, '.koda'));
        const confined = await driver.boxes.confined(
          id,
          { ...command, env },
          { fence: hostFence({ read, write, denylist }, home), way },
        );
        return {
          command: confined,
          egress: null,
          again: () => Promise.resolve(),
          async after(host) {
            await close();
            if (host && (await host.boxes.said(id)).refused)
              throw new KodaError('mcp.sandbox_unavailable', {
                params: { reason: 'sandbox_failed' },
              });
          },
        };
      } catch (error) {
        await close();
        throw error;
      }
    };

  function placeOf(hostId: string) {
    const { hosts, runs } = deps();
    const row = hosts.rows.find(hostId);
    const home = row?.capabilities?.folders?.home;
    if (!row || !home) throw new KodaError('host.offline');
    return { row, home, denied: runs.ground.machine(hostId).denylist() };
  }

  async function machine(hostId: string): Promise<McpHostMachine> {
    const { hosts, runs, procs } = deps();
    if (!servesWork(hosts.rows.find(hostId))) throw new KodaError('host.not_found');
    // A server is a call that somebody waits for, so the host is asked once and not waited for.
    await runs.meet(hostId);
    const driver = await hosts.drivers.of(hostId).driver();
    await runs.ground.look(hostId, driver);
    const { row, home } = placeOf(hostId);
    const { files } = driver;
    const path = driver.os === 'windows' ? win32 : posix;
    const isFile = async (at: string) => (await files.stat(at))?.kind === 'file';
    async function read(at: string, limit: number) {
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const piece of pieces(driver, at)) {
        if ((size += piece.length) > limit) throw new KodaError('mcp.install_failed');
        parts.push(piece);
      }
      return Buffer.concat(parts);
    }
    return {
      root: path.join(home, '.koda/n', row.namespace, 'mcp'),
      noSandbox() {
        const { mechanism, reasonKey } = placeOf(hostId).row.capabilities?.sandbox ?? {};
        return mechanism ? null : (reasonKey ?? 'no_os_sandbox');
      },
      path,
      steps: hostSteps(k.clock, driver, { home, isFile, read }),
      managed: (kind, signal) => hosts.runtimeOf(hostId, kind, signal),
      realpath: (path) =>
        files.realpath(path).catch((error: unknown) => {
          // An argument may be a text that no file of Windows can have as its name.
          const odd = error instanceof KodaError && error.code === 'guardrail.invalid_path';
          if (error instanceof KodaError && !odd) throw error;
          return null;
        }),
      isFile,
      read,
      async sha256(path, signal) {
        const hash = createHash('sha256');
        for await (const piece of pieces(driver, path, signal)) hash.update(piece);
        return hash.digest('hex');
      },
      write: (path, bytes) => files.create(path, bytes, 0o600),
      async spawn({ id: serverId, command, args, cwd, env, confined }, signal) {
        if (procs.killEngaged()) throw new KodaError('guardrail.killed');
        const id = k.ids.next('prc');
        const workspace = runs.workspaceOf(hostId, {
          // It opens no file through Koda.
          guard: () => 'outside_scope',
          principal: null,
          program: { id, env, ...(confined ? { around: around(hostId, serverId, confined) } : {}) },
        });
        const said = new PassThrough();
        const proc: ProcessHandle = await workspace
          .spawn([command, ...args], {
            cwd,
            env: {},
            signal: new AbortController().signal,
            timeoutMs: 0,
            stdin: 'pipe',
            stdoutOnly: true,
            onStderr: (chunk) => {
              if (said.writable) said.write(chunk);
            },
            owner: 'mcp',
            streaming: true,
            sandboxed: false,
          })
          .catch((error: unknown) => {
            if (error instanceof KodaError && error.code !== 'tool.unavailable') throw error;
            throw new KodaError('mcp.spawn_failed');
          });
        const child = streamsOf(proc, id, said);
        const away = (error: unknown) =>
          error instanceof KodaError && error.code === 'host.offline';
        if (signal.aborted) {
          await child.stop().catch(() => undefined);
          throw new KodaError('rpc.cancelled');
        }
        return {
          // The host ends it by itself, so a lost link is an end like another one here.
          child: {
            ...child,
            exited: child.exited.catch(() => ({ exitCode: null, signal: null })),
          },
          lost: child.exited.then(() => false, away),
        };
      },
    };
  }
  return createHostLaunch({ ...use, ids: k.ids, machine });
}
