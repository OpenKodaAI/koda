import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import { KodaError, type Logger } from '../kernel';
import type { Confiner, ProbeRunner } from '../processes';
import type { Sandbox, SandboxBackend, SandboxProfile, SandboxReason } from './ports';
import { guardGitRedirects } from './git-guard';
import { libraryDirs } from './srt-adapter';
import { under } from './scan';
import { beginScan, type CommandFiles } from './command-files';
import { createDeniedNames } from './denied-names';
import { linksOnTheWay, putBack, type DeniedWays, type HeldLinks } from './denied-ways';
import { buildFsConfig, cacheEnv, deniedPaths, type ProfileContext } from './profile';
import { probeSandbox, type ProbeOutcome } from './status';

/**
 * The local sandbox (L09 §5.10): the probed status, and `confine`, which turns a command into its
 * confined form through the library. Fail closed (R109): until a probe reports `active`, and
 * whenever a wrap fails, a sandboxed command is refused with `guardrail.denied`
 * (`sandbox_unavailable`), never run without the sandbox.
 */

export interface SandboxDeps {
  files?: CommandFiles;
  platform: NodeJS.Platform;
  probe: ProbeRunner;
  backend: SandboxBackend;
  logger: Logger;
  /** The home directory, Koda's data dirs and G's denylist (§5.9). */
  context: () => Omit<ProfileContext, 'listDir'> & {
    /** The denylist as it is written. The links on the way to an entry are held (R5346). */
    denyEntries?: readonly string[];
  };
  listDir: (path: string) => readonly string[];
  osRelease: () => string | null;
  /**
   * Resolves the ripgrep binary the library needs on Linux (the one Koda ships); `null` leaves
   * the library's default, `rg` on PATH. Probe and spawn use the same answer.
   */
  ripgrep?: () => Promise<string | null>;
  /** Linux: a copy of bubblewrap for a system that holds its own one back (R5671). */
  ownBwrap?: () => Promise<string | null>;
}

const lstatKind = (path: string): 'file' | 'dir' | 'other' | null => {
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? 'file' : stat.isDirectory() ? 'dir' : 'other';
  } catch {
    return null;
  }
};

/** The proxy ports inside the sandbox: the bridge listeners (Linux), the host port (macOS). */
const LINUX_HTTP_PORT = 3128;
const LINUX_SOCKS_PORT = 1080;

export type LocalSandbox = Sandbox & Confiner;

export function createSandbox(deps: SandboxDeps): LocalSandbox {
  let outcome: ProbeOutcome = { status: 'unavailable', reason: null, reasonKey: null };
  let probing: Promise<SandboxStatus> | null = null;
  let rgCommand: string | null = null;
  const deniedNames = createDeniedNames(deps.platform);
  /** What the commands that run now may have to give back, and what one that ended could not. */
  const held = new Map<HeldLinks, 'running' | 'ended'>();

  const refuse = () =>
    new KodaError('guardrail.denied', {
      params: { reason: 'sandbox_unavailable', reasonKey: outcome.reasonKey ?? '' },
    });

  return {
    status: () => outcome.status,
    reason: (): SandboxReason | null => outcome.reason,
    reasonKey: () => outcome.reasonKey,
    probe() {
      const seccomp = () =>
        deps.platform === 'linux' && deps.backend.seccompHelper
          ? deps.backend.seccompHelper().catch(() => null)
          : Promise.resolve(null);
      probing ??= Promise.all([
        (deps.ripgrep?.() ?? Promise.resolve(null)).catch(() => null),
        seccomp(),
      ])
        .then(([rg, seccompHelper]) => {
          rgCommand = rg;
          return probeSandbox({
            platform: deps.platform,
            probe: deps.probe,
            osRelease: deps.osRelease,
            ripgrep: rg,
            seccompHelper,
            ...(deps.ownBwrap ? { ownBwrap: deps.ownBwrap } : {}),
          });
        })
        .then((next) => {
          outcome = next;
          deps.logger.info('sandbox.probed', {
            status: next.status,
            reason: next.reason,
            ...(next.bwrap ? { bwrap: 'own' } : {}),
            ...(next.detail ? { detail: next.detail } : {}),
          });
          return next.status;
        })
        .finally(() => {
          probing = null;
        });
      return probing;
    },
    async answered() {
      await probing?.catch(() => undefined);
    },
    wrap() {
      // Synchronous confinement is impossible with the library (see the port): fail closed.
      return null;
    },
    async confine({ command, args, cwd, env, profile }) {
      if (outcome.status !== 'active') throw refuse();
      if (profile.proxyPort === null) {
        throw new KodaError('core.internal', { detail: 'sandboxed command without a proxy' });
      }
      // A link that another command took away would hide where a denied path really is. That one
      // can take it away again before this one looks, so its links are asked too (R5440), and it is
      // no reason to refuse this command.
      for (const [links, state] of held)
        if ((await putBack(links).catch(() => false)) && state === 'ended') held.delete(links);
      const others = new Set(held.keys());
      const written = deps.context();
      const scan = await beginScan(profile, deps.logger, deps.files).catch(() => {
        throw refuse();
      });
      const before = scan.git;
      const existing = new Set(before.existing);
      for (const links of held.keys()) others.add(links);
      let links: DeniedWays;
      try {
        links = linksOnTheWay(
          [...(written.denyEntries ?? written.denylist), ...(profile.denyExtra ?? [])],
          scan.roots,
          others,
        );
      } catch {
        await scan.finish().catch(() => deps.logger.warn('sandbox.review_pending_recovery', {}));
        throw refuse();
      }
      const context = { ...written, denylist: [...written.denylist, ...links.places] };
      const config = buildFsConfig(
        {
          ...profile,
          gitDirs: [...new Set([...before.dirs, ...(profile.gitDirs ?? [])])],
        },
        {
          ...context,
          listDir: () => [],
          kind: lstatKind,
          denyAbsent: deps.platform === 'darwin',
          libraryPaths: libraryDirs(),
        },
      );
      if (deps.platform === 'linux') {
        // Bubblewrap mounts on a name, and that fails while another command has the link away. The
        // path is closed where it leads, and what lies in the place of a link is put aside.
        const away = [...others].flatMap((other) => [...other.links.keys()]);
        const stays = (path: string) => !under(path, away);
        config.denyRead = config.denyRead.filter(stays);
        config.denyWrite = config.denyWrite.filter(stays);
      }
      config.denyWrite.push(...before.pointers, ...before.aliases);
      let wrapped: string;
      try {
        // A denied file is closed by its name, so each other name of it is closed too.
        const names = await deniedNames(before.linked, deniedPaths(profile, context), scan.roots);
        config.denyRead.push(...names);
        config.denyWrite.push(...names);
        // Inside the try: a cache a confined command tampered with refuses the command.
        if (profile.cacheDir) prepareCache(profile.cacheDir, context.home);
        await deps.backend.initialize(profile.proxyPort, rgCommand, outcome.bwrap ?? null);
        wrapped = await deps.backend.wrap({
          commandLine:
            sshTransport(env) +
            commandLine(command, args, cwd, {
              ...proxyExports(profile, deps.platform),
              ...tempExports(profile),
            }),
          cwd,
          config,
        });
      } catch (error) {
        await scan.finish().catch(() => deps.logger.warn('sandbox.review_pending_recovery', {}));
        deps.logger.warn('sandbox.wrap_failed', {
          error: error instanceof Error ? error.name : 'unknown',
          message: error instanceof Error ? error.message.slice(0, 300) : 'unknown',
        });
        throw refuse();
      }
      const stop = deps.platform === 'linux' ? guardGitRedirects(before.dirs, existing) : null;
      held.set(links, 'running');
      let released = false;
      return {
        command: '/bin/sh',
        // dash keeps a waiting parent without exec. Keep the supervisor at the recorded PID.
        args: ['-c', deps.platform === 'linux' ? `exec ${wrapped}` : wrapped],
        env: { ...env },
        async release() {
          if (released) return;
          released = true;
          try {
            try {
              // The next command learns from it where a denied path is, until all of it is back.
              held.set(links, 'ended');
              deps.backend.release();
              await stop?.();
              if (await putBack(links)) held.delete(links);
              await profile.onExit?.();
            } finally {
              await scan.finish();
            }
          } catch {
            throw refuse();
          }
        },
      };
    },
  };
}

// The runtime injects its own SSH proxy after the outer environment is filtered.
// Keep the route for an authorized transfer, with batch mode before the proxy options.
function sshTransport(env: Readonly<Record<string, string>>): string {
  const batch = 'ssh -o BatchMode=yes';
  if (env.GIT_ALLOW_PROTOCOL !== 'ssh' || env.GIT_SSH_COMMAND !== batch) {
    return 'unset GIT_SSH_COMMAND SRT_SSH_PROXY_COMMAND || exit 1; ';
  }
  return `case "$GIT_SSH_COMMAND" in "${batch}") ;; "ssh "*) export GIT_SSH_COMMAND="${batch} \${GIT_SSH_COMMAND#ssh }" ;; *) exit 1 ;; esac; `;
}

/** POSIX single quoting: the only metacharacter inside `'…'` is `'` itself. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * `export` of the proxy variables carrying this command's credentials, then the command. The
 * library sets the variables without credentials after the caller's environment, so they are
 * set again here, inside the sandbox, where only this command sees them.
 */
export function commandLine(
  command: string,
  args: readonly string[],
  cwd: string,
  exports: Readonly<Record<string, string>>,
): string {
  const parts = Object.entries(exports).map(([name, value]) => `${name}=${shellQuote(value)}`);
  const exportLine = parts.length > 0 ? `export ${parts.join(' ')}; ` : '';
  const argv = [command, ...args].map(shellQuote).join(' ');
  return `${exportLine}cd ${shellQuote(cwd)} && exec ${argv}`;
}

/**
 * The proxy variables of one command (L09 §5.11): its token in the userinfo. On Linux they name
 * the bridge inside the network namespace (the library's relay serves IPv6 and IPv4 there). On
 * macOS they name Koda's listener itself, which binds 127.0.0.1 only: the address is spelled out,
 * so a client to which `localhost` is `::1` first still reaches it; the Seatbelt profile's
 * `(remote ip "localhost:<port>")` admits 127.0.0.1 (library 0.0.83, macos-sandbox-utils).
 */
export function proxyExports(
  profile: SandboxProfile,
  platform: NodeJS.Platform,
): Record<string, string> {
  if (!profile.proxyUrl || profile.proxyPort === null) return {};
  const url = new URL(profile.proxyUrl);
  const linux = platform === 'linux';
  const httpPort = linux ? LINUX_HTTP_PORT : profile.proxyPort;
  const socksPort = linux ? LINUX_SOCKS_PORT : profile.proxyPort;
  const auth = `${url.username}:${url.password}@`;
  const host = linux ? 'localhost' : '127.0.0.1';
  const http = `http://${auth}${host}:${httpPort}`;
  const socks = `socks5h://${auth}${host}:${socksPort}`;
  return {
    HTTP_PROXY: http,
    HTTPS_PROXY: http,
    http_proxy: http,
    https_proxy: http,
    ALL_PROXY: socks,
    all_proxy: socks,
  };
}

/**
 * The library points `TMPDIR` at its own shared directory; the run temp dir is the only child
 * `TMPDIR` (L03 §5.5), so it is set again inside the sandbox.
 */
export function tempExports(profile: SandboxProfile): Record<string, string> {
  const dir = profile.runTempDir;
  return dir ? { TMPDIR: dir, TMP: dir, TEMP: dir } : {};
}

/**
 * Creates the overlay cache dirs and links `CARGO_HOME/bin` to the user's (§5.10). The cache is
 * writable by confined commands and this runs unconfined, so nothing in it is followed: an entry
 * that is not a real directory (a planted link, a file) is removed and made again, and the
 * `bin` link is checked by `lstat` and replaced unless it is Koda's (adv-m3 guardrails #25).
 */
function prepareCache(cacheDir: string, home: string): void {
  const realDir = (dir: string) => {
    const stat = lstatOrNull(dir);
    if (stat && !stat.isDirectory()) unlinkSync(dir);
    if (!stat || !stat.isDirectory()) mkdirSync(dir, { mode: 0o700 });
  };
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  if (!lstatOrNull(cacheDir)?.isDirectory()) throw new Error('cache is not a directory');
  for (const dir of [...Object.values(cacheEnv(cacheDir)), join(cacheDir, 'm2')]) {
    if (dir.startsWith('-D')) continue;
    realDir(dir);
  }
  const userBin = join(home, '.cargo', 'bin');
  const link = join(cacheDir, 'cargo', 'bin');
  const current = lstatOrNull(link);
  if (current && !(current.isSymbolicLink() && readlinkSync(link) === userBin)) unlinkSync(link);
  if (existsSync(userBin) && !lstatOrNull(link)) symlinkSync(userBin, link);
}

function lstatOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}
