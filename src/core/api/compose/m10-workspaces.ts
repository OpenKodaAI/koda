import { createHash, randomBytes } from 'node:crypto';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent } from '../../db';
import type { HostDriver, HostPrivateFile } from '../../hosts';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import {
  createSshWorkspace,
  type HostProcessEnv,
  type ScopeGuard,
  type SshWorkspaceDeps,
  type Workspace,
} from '../../workspace';
import type { M3Area } from './m3';
import type { HostLinks } from './m10-hosts';
import { hostAround, type HostAroundDeps, type HostRoom } from './m10-host-around';
import { osOf, tempVariables } from './m10-host-platform';
import { servesWork } from './m10-host-use';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** Files and commands of SSH hosts for the rest of the Core (L08 §5.7, L24b §5.5, §5.6). */

type RunId = `run_${string}`;
type HostId = `hst_${string}`;

export interface HostWorkspaceOptions {
  guard: ScopeGuard;
  /**
   * Whose commands these are. Each writes a row in the log. Null for the work of Koda itself,
   * which writes none (L24b §5.9).
   */
  principal: Principal | null;
  /** Where the commands put their temporary files. */
  tempDir?: string;
  /** Without the variables of the host's settings: what starts may outlive the call (R4685). */
  bare?: boolean;
  /** Who gives the driver for each use of the host. */
  driver?: (signal?: AbortSignal) => Promise<HostDriver>;
  /** How something that only reads goes on after the link was lost. */
  reading?: SshWorkspaceDeps['reading'];
  /** A command began and the host went away. The command waits for it. */
  lost?: () => void;
  /**
   * One program with pipes that Koda prepared: an agent CLI. Its id names its private folder, and
   * its variables belong to the host, so all of them go there (L24b §5.31).
   */
  program?: {
    id: string;
    env: Readonly<Record<string, string>>;
    files?: readonly HostPrivateFile[];
    /** What goes around it instead: an MCP server in the sandbox of the host. */
    around?: NonNullable<HostProcessEnv['around']>;
    /** The folders that it may write to, and what looks at them when it ends (L09 §5.15). */
    writes?: {
      roots: readonly string[];
      quiet: readonly string[];
      ended(driver: HostDriver): Promise<void>;
    };
  };
  /** What a confined command may use. Without it none can be confined (L09 §5.10). */
  room?: HostRoom;
}

type Program = NonNullable<HostWorkspaceOptions['program']>;
const settled = () => Promise.resolve();
/** The files that a program gets before it starts, and the look at what it wrote. */
const prepared =
  ({ files, writes }: Program): NonNullable<HostProcessEnv['around']> =>
  ({ id, command, driver }) => {
    if (!files && !writes) return Promise.resolve(null);
    const own = files ? { ...command, files } : command;
    return Promise.resolve({
      command: writes ? driver.boxes.noted(id, own, writes) : own,
      egress: null,
      again: settled,
      async after(now) {
        if (now) await writes?.ended(now);
      },
    });
  };

export function buildHostWorkspaces(
  k: Kernel,
  deps: {
    hosts: Pick<HostLinks, 'rows' | 'drivers' | 'forwards'>;
    targets: Pick<M3Area['procs']['targets'], 'admitExecute'>;
    secrets: Pick<Secrets['store'], 'resolve'>;
    around: Omit<HostAroundDeps, 'homeOf' | 'relays'>;
  },
) {
  const { rows, drivers, forwards } = deps.hosts;
  let n = 0;
  const token = () => `${randomBytes(4).toString('hex')}${(n += 1).toString(16)}`;
  const pollMs = () => settingOf(k, 'hosts.watchPollSeconds') * 1_000;

  function rowOf(hostId: string) {
    const row = rows.find(hostId);
    if (!row || !servesWork(row)) throw new KodaError('host.not_found');
    return row;
  }

  const systemOf = (hostId: string) => {
    const caps = rowOf(hostId).capabilities;
    return caps ? osOf(caps) : 'linux';
  };

  const aroundDeps: HostAroundDeps = {
    ...deps.around,
    homeOf(hostId) {
      const home = rows.find(hostId)?.capabilities?.folders?.home;
      if (!home) throw new KodaError('host.offline');
      return home;
    },
    relays: (hostId) => rows.find(hostId)?.capabilities?.sandbox.relay ?? false,
  };

  function auditOf(hostId: HostId, principal: Principal): NonNullable<HostProcessEnv['audit']> {
    return ({ runId, argv, cwd, exitCode, durationMs }) => {
      // The Core ended before the host answered.
      if (!k.db.conn.open) return;
      // The arguments may hold a secret, so only their digest is kept (L24b §7).
      const argvSha256 = createHash('sha256').update(JSON.stringify(argv)).digest('hex');
      const argv0 = (argv[0] ?? '').slice(0, 4_096);
      const what = { hostId, principal, argv0, argvSha256, cwd: cwd.slice(0, 4_096) };
      const payload = { ...what, exitCode, durationMs: Math.round(durationMs) };
      const entity = { entityKind: 'host', entityId: hostId };
      k.db.write((tx) => {
        if (runId === null) publishEvent(k, tx, 'host.exec', principal, payload, entity);
        else {
          const ofRun = { ...payload, runId: runId as RunId };
          publishEvent(k, tx, 'host.exec', principal, ofRun, { ...entity, runId });
        }
      });
    };
  }

  return function workspaceOf(id: string, options: HostWorkspaceOptions): Workspace {
    const { id: hostId } = rowOf(id);
    const { guard, principal, tempDir, program } = options;
    const source = drivers.of(hostId);
    const processes: HostProcessEnv = {
      ...source,
      clock: k.clock,
      driver: async (signal) => {
        rowOf(hostId);
        return (options.driver ?? source.driver)(signal);
      },
      next(lost, signal) {
        options.lost?.();
        return source.next(lost, signal);
      },
      variables: () => {
        const env: Record<string, string> =
          tempDir === undefined ? {} : tempVariables(systemOf(hostId), tempDir);
        if (program) return Promise.resolve({ ...env, ...program.env });
        if (options.bare) return Promise.resolve(env);
        for (const entry of rowOf(hostId).env)
          env[entry.key] =
            'value' in entry
              ? entry.value
              : deps.secrets.resolve(entry.secretRef as `secret://${string}`);
        return Promise.resolve(env);
      },
      ...(principal === null ? {} : { audit: auditOf(hostId, principal) }),
      ...(program
        ? {
            rows: { ...source.rows, newId: () => program.id },
            around: program.around ?? prepared(program),
          }
        : {}),
      ...(options.room ? { around: hostAround(aroundDeps, hostId, options.room) } : {}),
    };
    const admission = deps.targets.admitExecute(hostId);
    return createSshWorkspace({
      hostId,
      guard,
      token,
      processes,
      ...(options.reading ? { reading: options.reading } : {}),
      facts() {
        const caps = rowOf(hostId).capabilities;
        return {
          watch: caps?.watch ?? 'polling',
          darwin: systemOf(hostId) === 'darwin',
          windows: systemOf(hostId) === 'win32',
        };
      },
      sandbox:
        admission.kind === 'sandboxed'
          ? 'active'
          : admission.kind === 'unsandboxed'
            ? 'unsandboxed'
            : 'unavailable',
      pollMs,
      forward: (remotePort, remoteHost) =>
        forwards.lend({ hostId, remotePort, remoteHost, owner: 'work' }),
    });
  };
}
export type HostWorkspaces = ReturnType<typeof buildHostWorkspaces>;
