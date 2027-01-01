import type { Duplex, Readable, Writable } from 'node:stream';
import type * as z from 'zod';
import type { HostCapabilities } from '@koda/contracts/entities/host-capabilities';
import type { ForwardViewSchema } from '@koda/contracts/entities/hosts';
import type { Principal } from '@koda/contracts/principal';
import type { KodaErrorCode } from '../kernel';
import type { HostLinkState } from '@koda/contracts/views/hosts';
import type { InstallHost } from './install';
import type { SftpSession } from './ssh';

/**
 * What the rest of the Core uses to reach a host (L24b §4.1, §5.1). Consumers: the drivers and the
 * workspace (B2), the installer (H) and the link to a host Core (C1). None of them sees `ssh2`.
 */

/**
 * Who a channel is for. `control` always finds one: a stop, a kill, the collection after a lost
 * link. `long` is a stream, a terminal, a watcher or the file transfer. Everything else is `short`.
 */
export type ChannelClass = 'control' | 'short' | 'long';

export interface ExecOptions {
  class: ChannelClass;
  signal?: AbortSignal;
  pty?: { cols: number; rows: number; term: string };
  /** Only for Koda's own Git calls, with the host's switch on (L24b §5.2). */
  forwardAgent?: boolean;
  /** Only looks at the host. It does not keep a link open that nobody else uses (L24b §4.1). */
  passing?: boolean;
}

/** One command on the host. Its streams end with the connection. */
export interface HostChannel {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /**
   * After both outputs were read to their end. Both are null when the host named neither. Rejects with `host.offline` when the connection
   * ended first: then nobody knows whether the command ended.
   */
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
  resize(cols: number, rows: number): void;
  /** Ends the channel. A command without a terminal only loses its pipes by it. */
  close(): void;
}

/** A connection that passed the key check and the login. It is over when `lost` settles. */
export interface HostLink {
  readonly hostId: string;
  /** This desktop's name on the host (L24b §2.1). */
  readonly namespace: string;
  readonly platform: 'posix' | 'windows';
  /** The software that the server names in its first line. */
  readonly server: string;
  /**
   * Starts one command. `command` is one of the fixed texts of L24b §5.5: what varies goes to its
   * input. `host.busy` after 30 s without a free channel, `host.offline` without a connection.
   */
  exec(command: string, options: ExecOptions): Promise<HostChannel>;
  /** A channel of the class `long`. The caller ends it. */
  sftp(signal?: AbortSignal): Promise<SftpSession>;
  /** Reaches an address or a socket as the host sees it. */
  dial(
    to: { host: string; port: number } | { socketPath: string },
    signal?: AbortSignal,
  ): Promise<Duplex>;
  /**
   * Listens on the host and gives each connection to `accept`. Port 0 lets the host choose.
   * `host.forwarding_denied` when its server does not allow it.
   */
  listen(
    at: { port: number } | { socketPath: string },
    accept: (stream: Duplex) => void,
  ): Promise<{ port: number | null; close(): Promise<void> }>;
  readonly lost: Promise<void>;
}

export interface LinkStatus {
  state: HostLinkState;
  /** Why the last attempt ended, or the reason that waits for a person. */
  error: KodaErrorCode | null;
  /** The jump host that stands in the way, when it is not this host itself. */
  via: string | null;
}

/** Work that wants a host. While one is held, a lost link comes back on its own. */
export interface HostHold {
  release(): void;
}

export interface HostConnections {
  /**
   * The link, made when there is none. It never asks a person: a changed key, a rejected login or a
   * question of the host rejects with its code of L24b §6 and stays that way until a person acts.
   * Calls at the same time share one attempt.
   */
  need(hostId: string, signal?: AbortSignal): Promise<HostLink>;
  /** The link that is up now. */
  current(hostId: string): HostLink | undefined;
  status(hostId: string): LinkStatus;
  hold(hostId: string): HostHold;
  /** After each change of a state, in order. */
  onStatus(listener: (hostId: string, now: LinkStatus, before: LinkStatus) => void): () => void;
}

/** One path of a host. The host names no device and no inode, so two names of one file look alike. */
export interface HostStat {
  kind: 'file' | 'dir' | 'symlink' | 'other';
  size: number;
  mtimeMs: number;
  mode: number;
  uid: number;
}
export interface HostEntry extends HostStat {
  name: string;
}

/**
 * One file call each. A failure is an `Error` with the `code` that Node gives it: `ENOENT`,
 * `EACCES`, or `EIO` for what the protocol does not tell apart. `host.offline` when the link ends.
 */
export interface HostFiles {
  realpath(path: string): Promise<string>;
  /** Null when nothing is there. `stat` follows a last link, `lstat` does not. */
  lstat(path: string): Promise<HostStat | null>;
  stat(path: string): Promise<HostStat | null>;
  readLink(path: string): Promise<string>;
  /** Everything in one folder, links not followed. */
  list(path: string): Promise<HostEntry[]>;
  read(path: string, range: { offset: number; length: number }): Promise<Buffer>;
  /** A new file. It fails when the name is taken, also by a link. `host.disk_full` without room. */
  create(path: string, data: Uint8Array, mode: number): Promise<void>;
  mkdir(path: string, mode: number): Promise<void>;
  /** Fails when the new name is taken. */
  rename(from: string, to: string): Promise<void>;
  /** Takes the place of a file in one step. */
  replace(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  /** Sets both times, in whole seconds. */
  touch(path: string, seconds: number): Promise<void>;
}

/** What a confined command of an agent may touch on a host (L09 §5.10), as real paths there. */
export interface HostFence {
  read: readonly string[];
  write: readonly string[];
  /** Closed whatever else is open. */
  denied: readonly string[];
  /** Folders inside a denied one that can be read all the same. */
  kept: readonly string[];
}

/**
 * The network of a confined command: none, that of the host, or a port of this computer alone. The
 * command finds that one at its own loopback, at the number of the door.
 */
export type HostWay = 'none' | 'host' | { door: number };

/**
 * What goes around a command of an agent (L24b §5.7, L09 §5.15). Each command has a private folder
 * on the host for it, which goes away with the other files of the command (`discard`).
 */
export interface HostBoxes {
  /** Runs it as it is. `quiet` are folders inside the roots whose files `changed` leaves out. */
  noted(
    id: string,
    command: HostCommand,
    look: { roots: readonly string[]; quiet?: readonly string[] },
  ): HostCommand;
  /** Runs it in the sandbox of the host. `guardrail.denied` where there is none. */
  confined(
    id: string,
    command: HostCommand,
    use: { fence: HostFence; way: HostWay; quiet?: readonly string[]; terminal?: boolean },
  ): Promise<HostCommand>;
  /** Whether a door can be made on this host. */
  relay(): Promise<boolean>;
  /**
   * Leads the door of one command to a port of this computer, until it is closed. A command that
   * runs already knows the number of its door, so after a cut it gets that one again.
   */
  door(id: string, port: number, again?: number): Promise<{ at: number; close(): Promise<void> }>;
  /**
   * `refused`: the command never ran, because it could not be confined. `failed`: that is so for
   * every command there. `blocked`: it had no network and wanted one.
   */
  said(id: string): Promise<{ refused: boolean; failed: boolean; blocked: boolean }>;
  /**
   * Where each of these denied paths leads by the notes of the commands that are still there. One of
   * them can have a link on the way away (R5440).
   */
  leads(paths: readonly string[]): Promise<string[][]>;
  /** What it wrote or moved, each file once. `guardrail.scope_race` when the host cannot say all. */
  changed(id: string, signal?: AbortSignal): Promise<{ path: string; sha256: string }[]>;
}

/** What starts on a host. No shell reads `argv`, and nobody but the program sees `env`. */
export interface HostCommand {
  argv: readonly string[];
  cwd: string;
  /** Added to what the host itself gives, and stronger than it. Values may be secret. */
  env: Readonly<Record<string, string>>;
  /**
   * More variables of the connection that the program gets as they are. Only for a Windows host,
   * where a program gets none but the ones that Windows itself needs (L24b §5.30).
   */
  keep?: readonly string[];
  /** Lets it see the socket of a forwarded agent: only for Koda's own Git (L24b §5.2). */
  agent?: boolean;
  /**
   * Private files that are written before it starts, into the folder that `HostPrograms.open` made
   * for it (L24b §5.31). Only `pipes` takes them. They are part of the input, so they may be secret.
   */
  files?: readonly HostPrivateFile[];
}
export interface HostPrivateFile {
  /** Without a folder. */
  name: string;
  body: string;
}
/** The private folder of a program with pipes, and the way from it to this desktop (L24b §5.31). */
export interface HostPrograms {
  /** `socketPath` is null where the name would be too long, and on a Windows host. */
  open(id: string): Promise<{ folder: string; socketPath: string | null }>;
  /**
   * Gives each connection to its socket, or to a port of the host's own loopback, to `accept`.
   * `host.forwarding_denied` when the server of the host does not allow it.
   */
  listen(
    id: string,
    at: 'socket' | 'port',
    accept: (stream: Duplex) => void,
  ): Promise<{ port: number | null; close(): Promise<void> }>;
  /** Removes what is left of it. A program that ran has removed its folder itself. */
  close(id: string): Promise<void>;
}

/** A process by its group and the moment it began. The host gives an id to others later on. */
export interface HostIdentity {
  pgid: number;
  startTime: number;
}

/** What a host still knows of a job. `alive` is the process that was started, and no later one. */
export interface HostJob {
  id: string;
  state: 'exited' | 'alive' | 'lost';
  identity: HostIdentity | null;
}

/** How a command ended. `null`: it is gone and left no word. */
export interface HostEnd {
  code: number | null;
  /** The disk of the host had no room for all it said. */
  full: boolean;
}

/** The outputs of a command from where the caller was, for as long as the connection holds. */
export interface HostFollow {
  readonly identity: HostIdentity;
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** Rejects with `host.offline` when the connection ends first. The command goes on then. */
  readonly ended: Promise<HostEnd>;
  /** Stops listening. The command goes on. */
  leave(): void;
}

export interface HostPipes extends HostChannel {
  readonly supervisor: 'hook' | 'sh' | 'winsup' | 'powershell';
}

/** What the driver has on this connection, for the card of the host (L24b §5.6, §5.30). */
export type HostTraits = Partial<Pick<HostCapabilities, 'posix' | 'windows' | 'watch'>>;

/**
 * What the workspace does with the programs of a POSIX host, on a host that has none of them. The
 * driver of a Windows host does it with its supervisor (L24b §5.30).
 */
export interface HostNative {
  /** A file or a whole folder, to a name that is free. A link stays a link. */
  copy(from: string, to: string): Promise<void>;
  /** The same for a move, also to another disk. */
  move(from: string, to: string): Promise<void>;
  /** A link at `path`. The target may be relative to its folder. */
  link(target: string, path: string): Promise<void>;
  /**
   * Tells each change below a folder until the signal ends it. A null name stands for the whole
   * folder. It settles when the folder is gone, and rejects when it cannot be watched.
   */
  watch(
    path: string,
    options: { everyMs: number; signal: AbortSignal },
    onChange: (kind: 'change' | 'rename', name: string | null) => void,
  ): Promise<void>;
  /**
   * The full path of the first of these file names in the search path, or else in one of these
   * folders, which may begin with a variable such as `%APPDATA%`. The first name counts more.
   */
  find(names: readonly string[], folders: readonly string[]): Promise<string | null>;
  /** A new folder, with the folder that it is in. Only this user enters what is below `.koda`. */
  folder(path: string): Promise<void>;
  /** Takes away a folder that Koda made. A link in it goes, and never what it leads to. */
  erase(path: string): Promise<void>;
  /** Erases each `crd_…` in a folder that is not one of these. */
  sweep(folder: string, keep: readonly string[]): Promise<void>;
  readonly servers: HostServerFolders;
  /** Who listens, and the parent and the name of each process. */
  listeners(): Promise<{
    sockets: { address: string; port: number; pid: number }[];
    processes: { pid: number; parent: number; name: string }[];
  }>;
}

/** The folders of MCP servers on a Windows host, all below `.koda` (L24b §5.34). */
export interface HostServerFolders {
  /** Makes each one that is not there. Rejects for a link. */
  own(folders: readonly string[], signal?: AbortSignal): Promise<void>;
  /** Erases each folder `<id>-…` two or three levels below there. */
  drop(below: string, id: string, signal?: AbortSignal): Promise<void>;
  /** Every file, folder and link below a folder in one number. */
  digest(path: string): Promise<string>;
}

export interface HostTerminal extends HostChannel {
  readonly identity: HostIdentity;
  /** Says that this computer is still there. A terminal ends after ten seconds without it. */
  touch(): Promise<void>;
}

/**
 * What a host can be asked to do: one file call, one command and one durable job (L24b §5.5, §5.6).
 * It belongs to one connection and ends with it. Both kinds of host have one.
 */
export interface HostDriver extends Omit<InstallHost, 'target'> {
  readonly hostId: string;
  /** Null for a system that no file of Koda is made for. */
  readonly target: InstallHost['target'] | null;
  /** `linux`, `darwin` or the name of another system. */
  readonly os: string;
  /** The home folder of the user, as its full path. */
  readonly home: string;
  /** Where the login shell of the user looks for programs. Null when it did not say. */
  readonly path: string | null;
  /** Where deleted files of this desktop go. */
  readonly trash: string;
  /** A private folder for small files. What is older than a week goes away with a connection. */
  readonly scratch: string;
  readonly files: HostFiles;
  readonly boxes: HostBoxes;
  /** Only where the programs of a POSIX host are missing. */
  readonly native?: HostNative;
  /** It puts the helper of the host there first, or finds out that it cannot run. */
  traits(): Promise<HostTraits>;
  readonly programs: HostPrograms;
  /** The full path of `koda-hook`, checked for this connection. Undefined where it cannot run. */
  hook(): Promise<string | undefined>;
  /**
   * A command of Koda itself, such as a search. It ends with its channel, and no file is written
   * for it. The streams have nothing of the login in them. `input` is what the command reads.
   * The end of the channel's input ends the command: nothing else tells the host that it is gone.
   */
  run(
    command: HostCommand,
    options: Omit<ExecOptions, 'pty'> & { input?: Uint8Array },
  ): Promise<HostChannel>;
  /** Starts a job that goes on without a connection. `input` is what it reads. */
  start(
    id: string,
    command: HostCommand,
    options: { input?: Uint8Array; signal?: AbortSignal },
  ): Promise<HostFollow>;
  /** Listens to a job again. Undefined when it is not known on the host. */
  follow(id: string, from: { out: number; err: number }): Promise<HostFollow | undefined>;
  /** Every job that the host had when the connection was made. */
  readonly found: readonly HostJob[];
  /** What became of jobs. One that the host does not know is `lost`. */
  inspect(ids: readonly string[]): Promise<HostJob[]>;
  /** Asks a group to end, and ends it after the time. False when it is not that process any more. */
  stop(at: HostIdentity, graceMs: number): Promise<boolean>;
  /** Removes the files of jobs whose end is known. */
  discard(ids: readonly string[]): Promise<void>;
  /** A program that ends with the link, with frames on its input (L24b §5.6). */
  pipes(id: string, command: HostCommand, signal?: AbortSignal): Promise<HostPipes>;
  /** A program that owns a terminal and ends with the link. `touch` keeps it alive. */
  terminal(
    id: string,
    command: HostCommand,
    pty: { cols: number; rows: number; term: string },
    signal?: AbortSignal,
  ): Promise<HostTerminal>;
}

/** A port of a host that somebody on this computer can reach now, and who opened it. */
export interface OpenForward {
  hostId: string;
  remoteHost: string;
  remotePort: number;
  localPort: number;
  owner: 'user' | ForwardLoan['owner'];
}
/** A port for one piece of work. It ends with the work and with the connection. */
export interface ForwardLoan {
  hostId: string;
  remotePort: number;
  remoteHost?: string | undefined;
  /** The same number here or nothing: `host.local_port_unavailable`. */
  exact?: boolean;
  owner: 'sign-in' | 'work';
  signal?: AbortSignal | undefined;
}

/** Ports of the hosts on this computer, on 127.0.0.1 only (L24b §5.9). */
export interface HostForwards {
  /** A person opened it. It comes back with the connection until that person closes it. */
  open(input: {
    hostId: string;
    remotePort: number;
    remoteHost?: string | undefined;
    by: Principal;
    signal?: AbortSignal | undefined;
  }): Promise<z.infer<typeof ForwardViewSchema>>;
  close(id: string, by: Principal): void;
  /** What a person opened. */
  list(hostId?: string): z.infer<typeof ForwardViewSchema>[];
  lend(loan: ForwardLoan): Promise<{ localPort: number; close(): void }>;
  /** All that are open now. */
  all(): OpenForward[];
}
