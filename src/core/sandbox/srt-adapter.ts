import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type * as Srt from '@anthropic-ai/sandbox-runtime';
import { unpackedPath } from '../kernel';
import type { SandboxBackend, SandboxFsConfig } from './ports';

/**
 * The only file that imports `@anthropic-ai/sandbox-runtime` 0.0.83 (breakdown P, `m3-verify`
 * evidence in docs/testing/verify-log.md). Nothing of the library (its types, its `zod@3`
 * schemas, its errors) leaves this file: the port speaks plain strings and lists.
 *
 * Koda runs its own egress proxy (L09 §5.11), so the library is started with that proxy as its
 * **external** HTTP and SOCKS port and an empty allow list: every connection of a sandboxed
 * command leaves through the network namespace's bridge (Linux) or the one loopback port the
 * Seatbelt profile admits (macOS), and Koda's proxy decides it. The library's own proxy never
 * starts, and its ask callback is never registered.
 *
 * The library is loaded on first use, not at Core boot: a Core that never confines a command
 * (Windows, safe mode, an unavailable sandbox) never loads it, and a load failure is a refusal.
 */
/**
 * The library's own directory (its `vendor` helpers such as `apply-seccomp` run inside the
 * sandbox): read back under a denied home or temp root, so a Core installed there (a development
 * checkout, an AppImage mounted under `/tmp`) still confines. `null` when it cannot be found.
 */
export function libraryDirs(): string[] {
  try {
    const pkg = createRequire(import.meta.url).resolve(
      '@anthropic-ai/sandbox-runtime/package.json',
    );
    const dir = dirname(pkg);
    const unpacked = unpackedPath(dir);
    return unpacked === dir ? [dir] : [dir, unpacked];
  } catch {
    return [];
  }
}

type Manager = typeof Srt.SandboxManager;
type SandboxRuntimeConfig = Srt.SandboxRuntimeConfig;
let loading: Promise<Manager> | null = null;
const manager = (): Promise<Manager> => {
  loading ??= import('@anthropic-ai/sandbox-runtime').then((m) => m.SandboxManager);
  return loading;
};

/** The subset of `SandboxManager` the adapter calls (a fake in tests). */
export type SrtManager = Pick<
  Manager,
  | 'initialize'
  | 'reset'
  | 'wrapWithSandbox'
  | 'cleanupAfterCommand'
  | 'getLinuxHttpSocketPath'
  | 'getLinuxSocksSocketPath'
>;

/**
 * What the library was last initialized with. The library is a process singleton, so this state
 * is per library, not per backend: a second Core in the same process (tests, a Core restarted
 * in-process) re-initializes it with its own proxy port instead of inheriting a dead one, and a
 * backend that is no longer the owner does not reset the library under the one that is.
 */
interface LibraryState {
  port: number | null;
  ripgrep: string | null;
  bwrap: string | null;
  owner: object | null;
  starting: Promise<void> | null;
}
const libraries = new WeakMap<SrtManager, LibraryState>();
const stateOf = (lib: SrtManager): LibraryState => {
  let state = libraries.get(lib);
  if (!state) {
    state = { port: null, ripgrep: null, bwrap: null, owner: null, starting: null };
    libraries.set(lib, state);
  }
  return state;
};

/**
 * The library's Linux seccomp helper (`vendor/seccomp/<arch>/apply-seccomp`), found the way the
 * library finds it; `null` when it has none for this architecture (then it runs without it).
 * Not part of the package's documented surface: pinned with the library version above.
 */
const findHelper = (): Promise<string | null> =>
  process.platform !== 'linux'
    ? Promise.resolve(null)
    : import('@anthropic-ai/sandbox-runtime/dist/sandbox/generate-seccomp-filter.js')
        .then((m) => m.getApplySeccompBinaryPathAsync())
        .catch(() => null);

/** The jar that points a Java program in the sandbox at the proxy. The library names it to each one. */
const findJavaAgent = (): Promise<string | null> =>
  import('@anthropic-ai/sandbox-runtime/dist/sandbox/java-proxy-agent.js')
    .then((m) => m.getJavaProxyAgentJarPathAsync())
    .catch(() => null);

export function createSrtBackend(
  load: () => Promise<SrtManager> = manager,
  helper: () => Promise<string | null> = findHelper,
  javaAgent: () => Promise<string | null> = findJavaAgent,
): SandboxBackend {
  const self = {};
  let myPort: number | null = null;
  let helperPath: Promise<string | null> | null = null;
  const seccompHelper = () =>
    (helperPath ??= helper().then(
      // `bwrap` starts it, and no program can be started from inside `app.asar`.
      (path) => path && unpackedPath(path),
      () => null,
    ));

  const baseConfig = (
    port: number,
    ripgrepCommand: string | null,
    bwrap: string | null,
    applyPath: string | null,
    javaAgentJarPath: string | null,
  ): SandboxRuntimeConfig => ({
    network: {
      allowedDomains: [],
      deniedDomains: [],
      httpProxyPort: port,
      socksProxyPort: port,
    },
    filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
    // Linux deny-path scan: the library defaults to `rg` on PATH, which users do not have.
    ...(ripgrepCommand ? { ripgrep: { command: ripgrepCommand } } : {}),
    ...(bwrap ? { bwrapPath: bwrap } : {}),
    // Named, because the library would look for it again and find the one inside the archive.
    ...(applyPath ? { seccomp: { applyPath } } : {}),
    // Java does not start at all with an agent that it cannot open.
    ...(javaAgentJarPath ? { javaAgentJarPath } : {}),
  });

  const owns = (lib: SrtManager) => {
    const state = stateOf(lib);
    return state.owner === self && myPort !== null && state.port === myPort;
  };

  return {
    seccompHelper,
    async initialize(port, ripgrepCommand = null, bwrap = null) {
      const lib = await load();
      const state = stateOf(lib);
      while (state.starting) await state.starting.catch(() => undefined);
      if (state.port === port && state.ripgrep === ripgrepCommand && state.bwrap === bwrap) {
        state.owner = self;
        myPort = port;
        return;
      }
      const start = (async () => {
        if (state.port !== null) {
          state.port = null;
          state.ripgrep = null;
          state.bwrap = null;
          await lib.reset();
        }
        const jar = await javaAgent().catch(() => null);
        await lib.initialize(
          baseConfig(port, ripgrepCommand, bwrap, await seccompHelper(), jar && unpackedPath(jar)),
        );
        state.port = port;
        state.ripgrep = ripgrepCommand;
        state.bwrap = bwrap;
        state.owner = self;
        myPort = port;
      })();
      state.starting = start;
      try {
        await start;
      } finally {
        if (state.starting === start) state.starting = null;
      }
    },
    async wrap({ commandLine, config }) {
      const lib = await load();
      if (!owns(lib)) throw new Error('sandbox backend not initialized');
      // The helper runs inside the sandbox before the command: a checkout or an install under
      // the home directory (denied as a whole, §5.10) would hide it and fail every command. Its
      // directory holds only the helper, read-only.
      const seccomp = await seccompHelper();
      const allowRead = new Set(config.allowRead);
      if (seccomp) allowRead.add(dirname(seccomp));
      for (const path of [lib.getLinuxHttpSocketPath(), lib.getLinuxSocksSocketPath()]) {
        if (path) allowRead.add(path);
      }
      const filesystem = toFilesystem({ ...config, allowRead: [...allowRead] });
      const custom: Partial<SandboxRuntimeConfig> = { filesystem };
      // The library resolves relative entries against `process.cwd()`; every entry here is
      // absolute, the child is spawned in its `cwd` and the command line changes into it first.
      return lib.wrapWithSandbox(commandLine, 'bash', custom);
    },
    release() {
      // Only a wrapped command releases, so the library is loaded by then.
      if (myPort !== null) {
        void load().then((lib) => {
          if (owns(lib)) lib.cleanupAfterCommand();
        });
      }
    },
    async reset() {
      if (myPort === null) return;
      myPort = null;
      const lib = await load();
      const state = stateOf(lib);
      if (state.owner !== self) return;
      state.owner = null;
      state.port = null;
      state.ripgrep = null;
      await lib.reset();
    },
  };
}

function toFilesystem(config: SandboxFsConfig): SandboxRuntimeConfig['filesystem'] {
  const literal = (path: string) => ({ path, literal: true as const });
  // xcode-select must read the /var symlink itself. A literal rule would resolve it
  // to /private/var and reopen that entire tree. Match just the OS alias by spelling.
  const allowVarLink =
    process.platform === 'darwin' &&
    config.denyRead.includes('/') &&
    realpathSync.native('/var') === '/private/var';
  return {
    denyRead: config.denyRead.map(literal),
    allowRead: [...config.allowRead.map(literal), ...(allowVarLink ? ['/va[r]'] : [])],
    allowWrite: config.allowWrite.map(literal),
    denyWrite: config.denyWrite.map(literal),
  };
}
