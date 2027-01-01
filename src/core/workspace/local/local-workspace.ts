import { desktopListeners } from './terminal-listeners';
import type { FileReview } from './review';
import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import { KodaError, type Clock } from '../../kernel';
import type { ScopeGuard, SearchMatch, SearchOpts, StreamingSpawner, Workspace } from '../ports';
import { mkdirVerified, readFileVerified, readOrNull, sha256Hex, writeAtomic } from './fs-ops';
import { listDirVerified, reviewedSearchFilter } from './list';
import { allListeningPorts, listeningSockets, terminalListeners } from './listening';
import { spawnLocal } from './process';
import { fallbackSearch, rgSearch } from './search';
import {
  copyVerified,
  moveToTrashVerified,
  measureTreeVerified,
  moveVerified,
  readLinkVerified,
  readNamesVerified,
  symlinkVerified,
  type TrashEnv,
} from './tree-ops';
import { lstatOrNull, openVerified, realpathDeep, toStat } from './verified';
import { watchLocal } from './watch';

/**
 * `LocalWorkspace` (L08 §5.7): `node:fs` with L09 §5.9 steps 4–6 on every member that opens,
 * creates or renames a path; processes, ripgrep included, through P's spawner. Paths arrive
 * already checked by G (steps 1–3); this layer re-verifies what the handle really is.
 */

export interface LocalWorkspaceDeps {
  review?: FileReview;
  guard: ScopeGuard;
  clock: Clock;
  /** Fresh hex suffix for temp files and trash entries (injected randomness). */
  token: () => string;
  /** `<data dir>/trash` (L02 §5.1). */
  trashDir: string;
  sandbox: SandboxStatus;
  spawner?: StreamingSpawner | null;
  /** `@vscode/ripgrep`'s `rgPath`; without it (or a spawner) `search` uses the walker. */
  rgPath?: string | null;
  /** Child environment of helper processes (L03 §5.5, built by the caller). */
  helperEnv?: Readonly<Record<string, string>>;
  platform?: NodeJS.Platform;
  procRoot?: string;
  terminalHelperDirectory?: string;
  /** Tests: force the polling watcher. */
  forcePollingWatch?: boolean;
}

function asPlatform(p: NodeJS.Platform): Workspace['platform'] {
  return p === 'darwin' || p === 'win32' ? p : 'linux';
}

export function createLocalWorkspace(deps: LocalWorkspaceDeps): Workspace {
  const platform = deps.platform ?? process.platform;
  const env: TrashEnv = {
    guard: deps.guard,
    ...(deps.review ? { review: deps.review } : {}),
    platform,
    procRoot: deps.procRoot ?? '/proc',
    token: deps.token,
    trashDir: deps.trashDir,
    now: () => deps.clock.now(),
  };
  const spawner = deps.spawner ?? null;
  const requireSpawner = (): StreamingSpawner => {
    if (!spawner) throw new KodaError('tool.unavailable', { detail: 'no process spawner' });
    return spawner;
  };
  const linux = platform === 'linux';
  const desktop =
    (platform === 'darwin' || platform === 'win32') && spawner && deps.terminalHelperDirectory
      ? desktopListeners(
          platform,
          spawner,
          deps.clock,
          deps.helperEnv ?? {},
          deps.terminalHelperDirectory,
        )
      : undefined;

  async function* search(opts: SearchOpts): AsyncIterable<SearchMatch> {
    const root = await openVerified(env, opts.root, 'read');
    try {
      const answered =
        spawner && deps.rgPath
          ? yield* rgSearch(
              spawner,
              deps.rgPath,
              deps.helperEnv ?? {},
              { ...opts, root: root.real },
              env.review ? reviewedSearchFilter(env, root.real) : undefined,
            )
          : false;
      if (!answered) yield* fallbackSearch(env, root.ref, opts);
    } finally {
      await root.fh.close();
    }
  }

  return {
    target: { kind: 'local' },
    platform: asPlatform(platform),
    capabilities: {
      watch: 'native',
      handlePathCheck: linux,
      listeningPorts: linux,
      sandbox: deps.sandbox,
    },
    read: (path) => readOrNull(env, path),
    async write(path, bytes, mode) {
      await writeAtomic(env, path, bytes, mode === undefined ? {} : { mode });
      return sha256Hex(bytes);
    },
    async trash(path) {
      await moveToTrashVerified(env, path, 'rewind');
    },
    closePortSampler: () => desktop?.close() ?? Promise.resolve(),
    listListeningPorts: async (pids, observe) => {
      if (observe && pids) {
        if (!desktop && !linux) throw new KodaError('tool.unavailable');
        const samples = desktop
          ? await desktop.sample(pids)
          : await terminalListeners(env.procRoot, pids);
        for (const listener of samples) observe(listener);
        return [...new Set(samples.map((l) => l.port))];
      }
      if (!linux) return [];
      if (pids === undefined) return allListeningPorts(env.procRoot);
      return [...new Set((await listeningSockets(env.procRoot, pids)).map((s) => s.port))];
    },
    listeningSockets: (pids) =>
      linux ? listeningSockets(env.procRoot, pids) : Promise.resolve([]),
    realpath: (path) => realpathDeep(path),
    async lstat(path) {
      const st = await lstatOrNull(path);
      return st ? toStat(st) : null;
    },
    readFile: async (path, range) => (await readFileVerified(env, path, range)).bytes,
    listDir: (path, opts) => listDirVerified(env, path, opts),
    readNames: (path) => readNamesVerified(env, path),
    readLink: (path) => readLinkVerified(env, path),
    search,
    writeFileAtomic: (path, data, opts) => writeAtomic(env, path, data, opts),
    mkdir: (path) => mkdirVerified(env, path),
    move: (from, to, opts) => moveVerified(env, from, to, opts?.overwrite ?? false),
    copy: (from, to, opts) => copyVerified(env, from, to, opts),
    symlink: (target, linkPath) => symlinkVerified(env, target, linkPath),
    measureTree: (path, signal) => measureTreeVerified(env, path, signal),
    moveToTrash: (path, runId) => moveToTrashVerified(env, path, runId),
    exec: (file, args, opts) => spawnLocal(requireSpawner(), deps.clock, [file, ...args], opts),
    spawn: (argv, opts) => spawnLocal(requireSpawner(), deps.clock, argv, opts),
    watch: (path, opts, onEvent) =>
      watchLocal(
        deps.clock,
        path,
        { ...opts, ...(deps.forcePollingWatch ? { forcePolling: true } : {}) },
        onEvent,
      ),
    forward: (remotePort) => Promise.resolve({ localPort: remotePort, close: () => undefined }),
  };
}
