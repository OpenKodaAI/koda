import type { SandboxStatus } from '@koda/contracts/entities/guardrails';
import type { SpawnedProcess, SpawnRequest } from '../processes';

/**
 * Ports of the workspace module (L08 §5.7, L09 §5.9): file access for tools and rewind. Frozen at
 * the M3 contract freeze as the name and the methods below; T adds methods but does not rename or
 * remove what other packages consume.
 */

// ---------------------------------------------------------------------------------------------
// Offered

export interface WorkspaceFile {
  path: string;
  bytes: Uint8Array;
  mode: number;
  sha256: string;
}

/** `lstat` of one path (L08 §5.7 `Stat`). Never follows a final symlink. */
export interface WorkspaceStat {
  kind: 'file' | 'dir' | 'symlink' | 'other';
  size: number;
  mtimeMs: number;
  mode: number;
  dev: number;
  ino: number;
  nlink: number;
}

export interface DirEntry {
  /** Path relative to the listed directory, `/`-separated. */
  name: string;
  kind: WorkspaceStat['kind'];
  size: number;
  mtimeMs: number;
}

export interface DirPage {
  items: DirEntry[];
  nextCursor: string | null;
  /** True when entries were left out by `limit` (the cursor continues). */
  truncated: boolean;
}

export interface SearchOpts {
  /** Realpath of the directory searched. */
  root: string;
  pattern: string;
  mode: 'content' | 'names';
  glob?: string;
  caseSensitive: boolean;
  contextLines: number;
  maxResults: number;
  /** Files whose lines are not given (`content`), by their path relative to `root`. */
  skip?: (path: string) => boolean;
  signal?: AbortSignal;
}

export interface SearchMatch {
  /** Path relative to `root`, `/`-separated. */
  path: string;
  line?: number;
  text?: string;
}

export interface ExecOpts {
  cwd: string;
  /** Built per L03 §5.5; never contains secret values. */
  env: Readonly<Record<string, string>>;
  timeoutMs: number;
  /** Abort kills the process group (SIGTERM, then SIGKILL after 5 s for a runtime or 3 s otherwise). */
  signal: AbortSignal;
  stdin?: Uint8Array | 'pipe';
  /** Binary protocols such as git cat-file require stdout without diagnostic bytes. */
  stdoutOnly?: boolean;
  /** With `stdoutOnly`: receives stderr, which is otherwise discarded. Never log or forward it. */
  onStderr?(chunk: Uint8Array): void;
  /** Runs confined (L09 §5.10); the spawner refuses when the sandbox is unavailable. */
  sandboxed?: boolean;
  owner?: SpawnRequest['owner'];
  runId?: string | null;
  stepId?: string | null;
  /**
   * Work that goes on without its caller, such as a background job. On a host it survives a lost
   * link and is followed again (L24b §4.2). Without it a command that a cut left alone is ended.
   */
  background?: boolean;
  /** Names in `env` that are on no list, only for the shell (R4971). */
  shellEnvKeys?: readonly string[];
  /** Only Koda's own Git on a host whose agent forwarding is on (L24b §5.2). */
  forwardAgent?: boolean;
}

export interface PtyControl {
  resize(size: { cols: number; rows: number }): void;
  pause(): void;
  resume(): void;
  snapshot(lines?: number): Promise<{ seq: number; data: string }>;
  dispose?(): void;
}

export interface SpawnOpts extends ExecOpts {
  runtimeEnvKeys?: readonly string[];
  pty?: { cols: number; rows: number; term: string; scrollback?: number };
  /** Long-lived bidirectional process; `LocalWorkspace` ignores it (L08 AC 32). */
  streaming?: boolean;
}

export interface ProcessHandle {
  readonly pid: number;
  readonly pty?: PtyControl;
  readonly pgid: number | null;
  /** Raw stdout, merged with stderr unless stdoutOnly. Redact before leaving the executor. */
  readonly output: AsyncIterable<Uint8Array>;
  write(data: Uint8Array): void;
  endInput(): void;
  /** Kills the whole process group (L08 AC 11). */
  kill(signal?: 'SIGTERM' | 'SIGKILL'): void;
  readonly exited: Promise<{ exitCode: number | null; signal: string | null }>;
  /**
   * P2: what the egress proxy saw for a sandboxed command (its own listener); `null` or absent
   * when the command was not sandboxed or the spawner has no proxy.
   */
  readonly egress?: ProcessEgress | null;
}

/** The egress proxy's view of one sandboxed command (L09 §5.11, L08 §5.5). */
export interface ProcessEgress {
  /** The command reached the network through the proxy (it is then untrusted, AC 24). */
  connected(): boolean;
  /** Hosts the proxy refused for it (`blocked_hosts` of the shell result). */
  blockedHosts(): readonly string[];
}

export type ExecHandle = ProcessHandle;

export interface WatchEvent {
  kind: 'change' | 'rename';
  /** Path relative to the watched directory, when the platform reports it. */
  path: string | null;
}

export interface WatchHandle extends Disposable {
  /** Per watcher: a native watch can fall back to polling (ENOSPC, EMFILE). */
  readonly mode: 'native' | 'polling';
  readonly pollIntervalMs: number | null;
}

export interface OwnedListener {
  /** A host must attest to the bind and process group before a login can use this observation. */
  binding?: { hostId: string; rootPid: number; pgid: number; address: string };
  pid: number;
  label: string;
  port: number;
}
export interface ListeningSocket {
  inode: string;
  pid: number;
  port: number;
  address: string;
}

export interface WorkspaceCapabilities {
  watch: 'native' | 'polling';
  /** L09 §5.9 step 4 (handle re-resolution) available. */
  handlePathCheck: boolean;
  listeningPorts: boolean;
  sandbox: SandboxStatus;
}

/** `LocalWorkspace` at M3; host workspaces arrive with L24b (M10). */
export interface Workspace {
  read(path: string): Promise<WorkspaceFile | null>;
  /** Temp-and-rename write; returns the new content's sha256. */
  write(path: string, bytes: Uint8Array, mode?: number): Promise<string>;
  /** Moves to the OS trash (L08 AC 9). */
  trash(path: string): Promise<void>;
  /**
   * Loopback ports with a listener (U's `web-fetch` loopback exception). With `pids`, only ports
   * held by those processes or their descendants.
   */
  listListeningPorts(
    pids?: readonly number[],
    observe?: (listener: OwnedListener) => void,
  ): Promise<readonly number[]>;
  closePortSampler?(): Promise<void>;

  // L08 §5.7 members (T, M3).
  readonly target: { kind: 'local' } | { kind: 'host'; hostId: string };
  readonly platform: 'linux' | 'darwin' | 'win32';
  readonly capabilities: WorkspaceCapabilities;
  /** Realpath of the deepest existing ancestor plus the remaining components. */
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<WorkspaceStat | null>;
  /** Aggregate all regular bytes, including hidden and ignored descendants, without following links. */
  measureTree(path: string, signal: AbortSignal): Promise<number>;
  readFile(path: string, range?: { offset: number; length: number }): Promise<Uint8Array>;
  listDir(
    path: string,
    opts: { depth: number; hidden: boolean; limit: number; cursor?: string },
  ): Promise<DirPage>;
  /** Every name directly in a directory, with none left out by ignore rules or a pending review. */
  readNames(path: string): Promise<string[]>;
  /** The target text of a link, without following it. */
  readLink(path: string): Promise<string>;
  search(opts: SearchOpts): AsyncIterable<SearchMatch>;
  writeFileAtomic(
    path: string,
    data: Uint8Array,
    opts: { expectSha256?: string; expectMtimeMs?: number; mode?: number },
  ): Promise<WorkspaceStat>;
  /** One component at a time, each verified. */
  mkdir(path: string): Promise<void>;
  move(from: string, to: string, opts?: { overwrite?: boolean }): Promise<void>;
  copy(from: string, to: string, opts: { recursive: boolean; overwrite: boolean }): Promise<void>;
  symlink(target: string, linkPath: string): Promise<void>;
  moveToTrash(path: string, runId: string): Promise<{ trashPath: string; count: number }>;
  /** Resolves once the child is spawned (P's spawner is asynchronous). */
  exec(file: string, args: readonly string[], opts: ExecOpts): Promise<ExecHandle>;
  spawn(argv: readonly string[], opts: SpawnOpts): Promise<ProcessHandle>;
  watch(
    path: string,
    opts: { recursive: boolean; ignore: readonly string[] },
    onEvent: (event: WatchEvent) => void,
  ): WatchHandle;
  listeningSockets(pids: readonly number[]): Promise<ListeningSocket[]>;
  /** Host targets forward a port; local returns the same port. */
  forward(remotePort: number, remoteHost?: string): Promise<{ localPort: number; close(): void }>;
}

// ---------------------------------------------------------------------------------------------
// Consumed

/**
 * The re-verification predicate of L09 §5.9 steps 3–4 (G's roots and denylist, already
 * realpathed). The workspace asks it about the path a handle really resolves to.
 */
export type ScopeVerdict = 'ok' | 'outside_scope' | 'denylisted_path' | 'git_internal';
export type ScopeGuard = (realPath: string, access: 'read' | 'write') => ScopeVerdict;

/**
 * P's `ProcessSpawner` with the output and input streams the workspace needs (requested of P in
 * T's report: `SpawnedProcess` gains `output`, `pgid`, `write` and `endInput`).
 */
export interface StreamingProcess extends SpawnedProcess {
  readonly pty?: PtyControl;
  readonly pgid: number | null;
  /** P2's sandboxed spawner reports the command's egress (`ProcessHandle.egress`). */
  readonly egress?: ProcessEgress | null;
  readonly output: AsyncIterable<Uint8Array>;
  write(data: Uint8Array): void;
  endInput(): void;
}

export interface StreamingSpawner {
  spawn(
    request: Omit<SpawnRequest, 'stdin'> & {
      stdin: 'pipe' | 'null';
      pty?: { cols: number; rows: number; term: string; scrollback?: number; signal?: AbortSignal };
    },
  ): Promise<StreamingProcess>;
}
