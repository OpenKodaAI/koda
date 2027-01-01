import { posix } from 'node:path';
import type { SandboxFsConfig, SandboxProfile } from './ports';

/**
 * The profile is POSIX (bubblewrap, Seatbelt; also built on the desktop for an agentless SSH
 * host, §5.10), so its paths join with `/` whatever the host the Core runs on.
 */
const { join } = posix;

/**
 * The filesystem scope of a sandboxed process (L09 §5.10), as the four lists the library takes.
 * A root deny also covers new mounts and hosts whose data directories differ from the defaults.
 * The runtime supplies its own kernel mounts on Linux. Toolchain paths are read-only.
 */
export const SYSTEM_TOOLCHAIN = [
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/libx32',
  '/dev',
  '/etc',
  '/System',
  '/private/etc',
  '/private/var/select',
  '/Library',
  '/Applications',
  '/nix/store',
  '/opt/homebrew',
  '/opt/local',
  '/opt/hostedtoolcache',
] as const;

/** User toolchain installs and package caches under `~`, read-only (§5.10, core3#13). */
export const HOME_TOOLCHAIN = [
  '.local/bin',
  '.nvm',
  '.volta',
  '.fnm',
  '.bun',
  '.deno',
  '.pyenv',
  '.rbenv',
  '.rustup',
  '.cargo/bin',
  'go/bin',
  '.sdkman',
  '.gitconfig',
  '.config/git',
  '.npm',
  '.cache/pip',
  '.cache/pnpm',
  'Library/Caches/pnpm',
  '.yarn/berry/cache',
  '.m2/repository',
  '.gradle/caches',
  'go/pkg/mod',
  '.cargo/registry',
] as const;

/** Paths under the toolchain reads that stay denied (the §5.9 credential row inside them). */
export const DENIED_INSIDE_TOOLCHAIN = ['.config/git/credentials'] as const;

/** Instruction files (§5.15 effect 2) and CI config (§5.10), relative to each write root. */
export const INSTRUCTION_PATHS = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.cursorrules',
  '.cursor/rules',
  '.claude',
  '.agents',
  '.codex',
  '.github/copilot-instructions.md',
  '.github/workflows',
  '.gitlab-ci.yml',
  '.husky',
] as const;

/** Git internals that stay unwritable inside a writable gitdir (§5.9). */
export const GIT_PROTECTED = ['config', 'config.worktree', 'hooks', 'info'] as const;

/**
 * Files that redirect git to another directory's config and hooks: `<gitdir>/commondir`, and a
 * linked worktree's `gitdir` (adv-m3 guardrails #6). Denied when they exist; an absent one is
 * denied on macOS (Seatbelt refuses its creation by path) and watched on Linux, where the
 * library can only block creation with a placeholder that git itself cannot read
 * (`git-guard.ts`).
 */
export const GIT_REDIRECTS = ['commondir', 'gitdir'] as const;

/**
 * Directories outside the §5.10 toolchain paths that hold other people's or other runs' data:
 * removable media and mounts, shared and per-user temp roots, `/Users/Shared`, and the user's
 * runtime directory (D-Bus, keyring and agent sockets). Denied for reading where they exist
 * (adv-m3 guardrails #10). Other users' homes are closed by their own permissions, and the
 * user's home is denied as a whole (Koda itself may be installed under a home).
 */
export const SYSTEM_DENIED_READ = [
  '/mnt',
  '/media',
  '/srv',
  '/tmp',
  '/var/tmp',
  '/run/user',
  '/Volumes',
  '/Users/Shared',
  '/private/tmp',
  '/private/var/tmp',
  '/private/var/folders',
  '/var/folders',
  '/Network',
] as const;

export interface ProfileContext {
  home: string;
  /**
   * Whether a deny may name a path that does not exist yet (macOS: Seatbelt matches paths; on
   * Linux the library mounts a placeholder there, which git cannot read).
   */
  denyAbsent?: boolean;
  /** `lstat` kind of a path, `null` when absent (the sandbox's `fs`; tests fake it). */
  kind?: (path: string) => 'file' | 'dir' | 'other' | null;
  /** Paths the library itself needs inside a denied directory (`sandbox.ts`). */
  libraryPaths?: readonly string[];
  /** Koda's data directories (this one and the other channels', §5.9 Koda row). */
  dataDirs: readonly string[];
  /** G's built-in denylist plus `guardrails.denylistExtra`, absolute and expanded. */
  denylist: readonly string[];
  /** Lists a directory's entries (`[]` when it does not exist); used for `<gitdir>/modules`. */
  listDir(path: string): readonly string[];
}

/** Everything that stays closed whatever else is open (§5.9). */
export function deniedPaths(
  profile: Pick<SandboxProfile, 'denyExtra'>,
  ctx: Pick<ProfileContext, 'home' | 'dataDirs' | 'denylist'>,
): string[] {
  return unique([
    ...ctx.dataDirs,
    ...ctx.denylist,
    ...DENIED_INSIDE_TOOLCHAIN.map((p) => join(ctx.home, p)),
    ...(profile.denyExtra ?? []),
  ]);
}

export function buildFsConfig(profile: SandboxProfile, ctx: ProfileContext): SandboxFsConfig {
  const runTemp = profile.runTempDir ? [profile.runTempDir] : [];
  const cache = profile.cacheDir ? [profile.cacheDir] : [];
  const denied = deniedPaths(profile, ctx);
  const allowWrite = unique([...profile.writeRoots, ...runTemp, ...cache]);
  const allowRead = unique([
    ...SYSTEM_TOOLCHAIN,
    ...HOME_TOOLCHAIN.map((p) => join(ctx.home, p)),
    ...profile.readRoots,
    ...(profile.readExtra ?? []),
    ...allowWrite,
  ]);
  const kind = ctx.kind ?? (() => null);
  const denyWrite = unique([
    ...denied,
    ...(profile.gitDirs ?? []).flatMap((gitDir) => gitProtected(gitDir, ctx)),
    // A write root's `.git` file names the gitdir: rewriting it redirects git (#6).
    ...profile.writeRoots.map((root) => join(root, '.git')).filter((p) => kind(p) === 'file'),
  ]);
  const systemDenied = SYSTEM_DENIED_READ.filter((path) => kind(path) !== null);
  return {
    denyRead: unique(['/', ctx.home, ...systemDenied, ...denied]),
    // The library's own per-command files in the temp root (Linux: the network bridge sockets)
    // stay reachable under the denied temp root.
    allowRead: unique([...allowRead, ...(ctx.libraryPaths ?? [])]),
    allowWrite,
    denyWrite,
  };
}

/**
 * `<gitdir>/{config,config.worktree,hooks,info}`, its redirect files, the same under every
 * `modules/<name>`, and the redirect files and worktree config of every `worktrees/<name>`.
 */
function gitProtected(gitDir: string, ctx: ProfileContext): string[] {
  const kind = ctx.kind ?? (() => null);
  const redirects = (dir: string) =>
    GIT_REDIRECTS.map((p) => join(dir, p)).filter((p) => ctx.denyAbsent || kind(p) !== null);
  const out = [...GIT_PROTECTED.map((p) => join(gitDir, p)), ...redirects(gitDir)];
  const modules = join(gitDir, 'modules');
  for (const name of ctx.listDir(modules)) {
    out.push(...gitProtected(join(modules, name), ctx));
  }
  const worktrees = join(gitDir, 'worktrees');
  for (const name of ctx.listDir(worktrees)) {
    const linked = join(worktrees, name);
    out.push(join(linked, 'config.worktree'), ...redirects(linked));
  }
  return out;
}

/**
 * The per-worktree overlay caches (§5.10), exported through the package managers' variables; the
 * names are the L03 §5.5 agent-shell row. `CARGO_HOME/bin` is linked to the user's by the sandbox.
 */
export function cacheEnv(cacheDir: string): Record<string, string> {
  return {
    npm_config_cache: join(cacheDir, 'npm'),
    PIP_CACHE_DIR: join(cacheDir, 'pip'),
    GOMODCACHE: join(cacheDir, 'gomod'),
    CARGO_HOME: join(cacheDir, 'cargo'),
    GRADLE_USER_HOME: join(cacheDir, 'gradle'),
    YARN_CACHE_FOLDER: join(cacheDir, 'yarn'),
    PNPM_STORE_DIR: join(cacheDir, 'pnpm'),
    MAVEN_OPTS: `-Dmaven.repo.local=${join(cacheDir, 'm2')}`,
  };
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}
