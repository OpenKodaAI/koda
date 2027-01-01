import type { Readable } from 'node:stream';
import type { BootPlace, BootState } from './boot';
import type { CoreBundles, HostHelpers, HostTarget, PinnedFile } from '@koda/contracts/host-builds';
import type { BundleTarget } from './target';

/**
 * What the installer needs from the driver of a host. B2's POSIX driver and the Windows driver
 * implement it over the control channel, so the installer never sees SSH.
 */
export interface InstallHost {
  readonly target: BundleTarget;
  /** Where the login shell of the user looks for programs, for a host with its own Node (§5.29). */
  readonly path?: string | null;
  /** `hosts.namespace`: this desktop's name on the host (L24b §2.1). */
  readonly namespace: string;
  /**
   * Runs one script with the fixed command of the platform (L24b §5.5): the script is the input, so
   * nothing in it is an argument. Resolves for every exit code. At most 64 KiB of each output come
   * back. Rejects with `host.offline` when the connection ended before the exit code.
   */
  script(
    text: string,
    options: { timeoutMs: number; signal: AbortSignal; maxBytes?: number },
  ): Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Writes a new file with this mode. It fails when the path is taken, also by a link. */
  upload(
    path: string,
    body: Readable,
    options: { mode: number; signal: AbortSignal },
  ): Promise<void>;
}

/** The files of this version, on the desktop's side. */
export interface HostBuilds {
  /** `build-manifest.json` of the desktop: what may go to a host, with size and hash. */
  readonly manifest: { coreBundles: CoreBundles; hostHelpers: HostHelpers };
  /** `releasePublicKey` of the manifest. Without one the size and the hash are the whole check. */
  readonly releasePublicKey?: string;
  /**
   * Opens a file of the release through the guarded client. It gives at most `size` bytes, and
   * the reader checks the hash. `net.unreachable` when it cannot.
   */
  download(url: string, size: number, signal: AbortSignal): Promise<Readable>;
  /** Opens a helper that ships inside the desktop app. */
  helper(target: HostTarget, name: HelperName): Promise<Readable>;
}

/** One version of a runtime for the platform of a host, as this version of Koda pins it (L29 §5.10). */
export interface RuntimePin {
  kind: 'node' | 'uv';
  version: string;
  size: number;
  sha256: string;
  url: string;
  mirrorUrl?: string | undefined;
}
/** Opens the archive of a runtime on this computer. The reader checks its size and its hash. */
export type OpenRuntime = (pin: RuntimePin, url: string, signal: AbortSignal) => Promise<Readable>;

export type HelperName = keyof NonNullable<HostHelpers[HostTarget]>;

export type InstallStep =
  | 'inspect'
  | 'signature'
  | 'download'
  | 'upload'
  | 'verify'
  | 'unpack'
  | 'place'
  | 'start'
  | 'stop'
  | 'boot'
  | 'remove';

export interface InstallOptions {
  signal: AbortSignal;
  onStep?(step: InstallStep, pct: number | null): void;
}

/** L24b §5.13. One job per host at a time: the caller keeps to that. */
export interface HostInstaller {
  /**
   * Leaves `core/<version>/` complete: reused when its mark equals the manifest, else unpacked
   * again. `host.unsupported_platform`, `host.install_failed` with its step, `host.disk_full`.
   */
  ensureCore(
    host: InstallHost,
    version: string,
    options: InstallOptions,
  ): Promise<{ reused: boolean }>;
  /**
   * Leaves the helper in `bin/<sha256>/`, checks its hash there and runs its self-test. Gives its
   * full path, or undefined when no build exists or the host cannot run it (a `noexec` home).
   */
  ensureHelper(
    host: InstallHost,
    name: HelperName,
    signal: AbortSignal,
  ): Promise<string | undefined>;
  /** Leaves `runtime/<kind>-<version>/` complete, and gives the full path of its program (§5.34). */
  ensureRuntime(
    host: InstallHost,
    pin: RuntimePin,
    open: OpenRuntime,
    options: InstallOptions,
  ): Promise<{ reused: boolean; program: string }>;
  /** What this namespace uses there. Versions that no namespace names go once they are a day old. */
  claimRuntimes(
    host: InstallHost,
    used: readonly Pick<RuntimePin, 'kind' | 'version'>[],
    signal: AbortSignal,
  ): Promise<{ removed: string[] }>;
  /**
   * Checks the mark again, then starts the Core of this namespace. It outlives the connection.
   * `host.core_newer` when its database is one of a later version.
   */
  startCore(
    host: InstallHost,
    version: string,
    options: {
      signal: AbortSignal;
      /** Its sshd does not forward to a socket, so the Core takes a port of the loopback. */
      loopback: boolean;
      /** Another version than this desktop's. Its hash is in the manifest of that one. */
      other?: boolean;
      /** Where the Core and what it starts look for programs. */
      path?: string | null;
    },
  ): Promise<void>;
  /** Places what the link needs to know of its desktop, for the next start (`data/link.key`). */
  placeKey(host: InstallHost, key: Uint8Array, signal: AbortSignal): Promise<void>;
  /** The Koda of this namespace runs on the Node of the host, which a person said yes to (§5.29). */
  runsOnOwnNode(host: InstallHost, signal: AbortSignal): Promise<boolean>;
  /** What `core-version` says. Nothing when no version ever ran in this namespace. */
  recorded(
    host: InstallHost,
    signal: AbortSignal,
  ): Promise<{ current?: string; previous?: string }>;
  /** The port that the Core of this namespace took, while the process that took it lives. */
  corePort(host: InstallHost, signal: AbortSignal): Promise<number | undefined>;
  /** Ends the group of `run/core.pid`, when that process is still the one that wrote it. */
  stopCore(host: InstallHost, signal: AbortSignal): Promise<{ running: boolean }>;
  /**
   * The Core starts with the host from now on, or with the login of its user. Nothing starts now.
   * `host.boot_service_failed` with the system and the step.
   */
  installBoot(host: InstallHost, place: BootPlace, signal: AbortSignal): Promise<BootState>;
  /** Takes that back. Fine when it was never there. */
  removeBoot(host: InstallHost, signal: AbortSignal): Promise<void>;
  /** Names the version that runs now, and keeps the one before it (`core-version`, L24b §2.6). */
  recordVersion(host: InstallHost, version: string, signal: AbortSignal): Promise<void>;
  /** Deletes the versions that no namespace names, once they are a day old. */
  pruneCores(host: InstallHost, signal: AbortSignal): Promise<{ removed: string[] }>;
  /**
   * Deletes the folder of this namespace, and everything else of `~/.koda` when it was the last one
   * (L24b §5.23). A Core that runs is `host.install_failed`: the caller stops it first.
   */
  removeNamespace(host: InstallHost, signal: AbortSignal): Promise<{ last: boolean }>;
}

export type { BundleTarget, CoreBundles, HostHelpers, HostTarget, PinnedFile };
