import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import { KodaError } from '../../kernel';
import { sha256Hex } from '../local/fs-ops';
import type { ScopeGuard, Workspace } from '../ports';
import { makeFolders, readFile, readOrNull, writeFile } from './file-ops';
import { linkText, listFolder, namesOf } from './list';
import { hostListeners, ownedBy } from './listening';
import { hostFailure, realpathOf, toStat, type HostFilesEnv } from './paths';
import { spawnOnHost } from './process';
import type { HostProcessEnv } from './process-env';
import { searchHost } from './search';
import { copy, measureTree, move, moveToTrash, symlink } from './tree-ops';
import { watchOnHost } from './watch';

/**
 * A host as the tools see it (L08 §5.7, L24b §5.5). Nothing of Koda runs there but small programs
 * and scripts. A path is resolved and compared with the scope for every call, as on this computer.
 */

export interface SshWorkspaceDeps {
  hostId: string;
  guard: ScopeGuard;
  /** A name that no other file has. */
  token(): string;
  processes: HostProcessEnv;
  /** Runs something that only reads. It may run it again, since that changes nothing. */
  reading?<T>(read: () => Promise<T>): Promise<T>;
  /** What the last look at the host said. */
  facts(): { watch: 'native' | 'polling'; darwin: boolean; windows?: boolean };
  sandbox: SandboxStatus;
  pollMs(): number;
  /** Opens a port of the host here (L24b §5.9). */
  forward(port: number, host: string): Promise<{ localPort: number; close(): void }>;
}

export function createSshWorkspace(deps: SshWorkspaceDeps): Workspace {
  const { hostId, processes, facts } = deps;
  const { clock } = processes;
  const env: HostFilesEnv = {
    guard: deps.guard,
    driver: (signal) => processes.driver(signal),
    token: () => deps.token(),
    now: () => clock.now(),
    remains: (path) => processes.remains?.(path),
  };
  const reading = deps.reading ?? (<T>(read: () => Promise<T>) => read());
  const files = async () => (await processes.driver()).files;
  const listeners = async () => hostListeners(await processes.driver());

  return {
    target: { kind: 'host', hostId },
    get platform() {
      const { darwin, windows } = facts();
      return windows ? 'win32' : darwin ? 'darwin' : 'linux';
    },
    get capabilities() {
      return {
        watch: facts().watch,
        handlePathCheck: false,
        listeningPorts: true,
        sandbox: deps.sandbox,
      };
    },
    read: (path) => reading(() => readOrNull(env, path)),
    async write(path, bytes, mode) {
      await writeFile(env, path, bytes, mode === undefined ? {} : { mode });
      return sha256Hex(bytes);
    },
    async trash(path) {
      await moveToTrash(env, path, 'rewind');
    },
    async listListeningPorts(pids, observe) {
      const found = await listeners();
      if (!pids) return [...new Set(found.sockets.map(({ port }) => port))].sort((a, b) => a - b);
      const owned = ownedBy(found, hostId, pids);
      if (observe) for (const { socket: _, ...listener } of owned) observe(listener);
      return [...new Set(owned.map(({ port }) => port))];
    },
    async listeningSockets(pids) {
      return ownedBy(await listeners(), hostId, pids).map(({ socket }) => socket);
    },
    realpath: (path) => reading(async () => realpathOf(await files(), path)),
    lstat: (path) =>
      reading(async () => {
        const stat = await (await files()).lstat(path).catch((error: unknown) => {
          throw hostFailure(error, path);
        });
        return stat ? toStat(stat) : null;
      }),
    readFile: (path, range) => reading(async () => (await readFile(env, path, range)).bytes),
    listDir: (path, opts) => reading(() => listFolder(env, path, opts)),
    readNames: (path) => reading(() => namesOf(env, path)),
    readLink: (path) => reading(() => linkText(env, path)),
    search: (opts) => searchHost(env, opts),
    writeFileAtomic: (path, data, opts) => writeFile(env, path, data, opts),
    mkdir: (path) => makeFolders(env, path),
    move: (from, to, opts) => move(env, from, to, opts?.overwrite ?? false),
    copy: (from, to, opts) => copy(env, from, to, opts),
    symlink: (target, linkPath) => symlink(env, target, linkPath),
    measureTree: (path, signal) => reading(() => measureTree(env, path, signal)),
    moveToTrash: (path, runId) => moveToTrash(env, path, runId),
    exec: (file, args, opts) => spawnOnHost(processes, [file, ...args], opts),
    spawn: (argv, opts) => spawnOnHost(processes, argv, opts),
    watch: (path, opts, onEvent) =>
      watchOnHost(
        { processes, clock, native: () => facts().watch === 'native', pollMs: () => deps.pollMs() },
        path,
        opts,
        onEvent,
      ),
    async forward(remotePort, remoteHost = '127.0.0.1') {
      if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65_535)
        throw new KodaError('host.invalid', { params: { field: 'remotePort' } });
      return deps.forward(remotePort, remoteHost);
    },
  };
}
