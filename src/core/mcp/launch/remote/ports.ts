import type { posix } from 'node:path';
import type { SpawnedProcess } from '../../../processes';

/**
 * What is done on a host for its MCP servers, once in `sh` and once for Windows. Each rejects with
 * `mcp.install_failed` when it fails or takes too long, and any user of the host can read its
 * arguments.
 */
export interface HostSteps {
  /**
   * The program of a name or of a full path. `before` are arguments that go before those of the
   * server: the script that a shim of npm stands for on Windows (L15 §5.1).
   */
  where(name: string, signal: AbortSignal): Promise<{ command: string; before: string[] } | null>;
  /** Docker, or else Podman. */
  engine(signal: AbortSignal): Promise<string | null>;
  /** What the engine says about an image. A pull says nothing. */
  image(engine: string, words: readonly string[], signal: AbortSignal): Promise<string>;
  /** Private folders of this user, made when they are not there. */
  own(folders: readonly string[], signal: AbortSignal): Promise<void>;
  /** `where` is the name or a full path. Of Node also its npm, and what each says it is. */
  runtime(
    where: string,
    kind: 'node' | 'uv',
    signal: AbortSignal,
  ): Promise<{ command: string; says: string; npm: string; npmSays: string } | null>;
  /**
   * A new private folder. With `old`, each folder of that server goes that is two or three levels
   * below there.
   */
  make(path: string, old: { id: string; below: string } | null, signal: AbortSignal): Promise<void>;
  /** Runs a step of an installer in its folder. It sees nothing of the user but the network. */
  install(
    folder: string,
    step: { command: string; args: readonly string[]; python: string; cache: string },
    signal: AbortSignal,
  ): Promise<void>;
  /** Every file, folder and link below there in one number. */
  look(path: string): Promise<string>;
  /** Also when it is not there. */
  remove(path: string, signal?: AbortSignal): Promise<void>;
}
/** What an MCP server on an SSH host needs of it (L15 §5.15, L24b §5.34). Paths are those of the host. */
export interface McpHostMachine {
  /** The folder of the MCP servers of this desktop there: `~/.koda/n/<ns>/mcp`. */
  readonly root: string;
  /** How the host writes a path. */
  readonly path: Pick<
    typeof posix,
    'sep' | 'join' | 'dirname' | 'resolve' | 'relative' | 'isAbsolute'
  >;
  readonly steps: HostSteps;
  /** Why no server can be confined there, or null. */
  noSandbox(): string | null;
  /**
   * The program of the runtime that Koda keeps there (L24b §5.34). Undefined without the consent of a
   * person for it.
   */
  managed(kind: 'node' | 'uv', signal: AbortSignal): Promise<string | undefined>;
  /** Null when nothing is there. */
  realpath(path: string): Promise<string | null>;
  isFile(path: string): Promise<boolean>;
  read(path: string, limit: number): Promise<Buffer<ArrayBuffer>>;
  /** The bytes are read over the link and counted on this computer. */
  sha256(path: string, signal: AbortSignal): Promise<string>;
  /** A new private file. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Starts it with pipes. It ends with the link, and its values are part of the input (L24b §5.6). */
  spawn(
    server: {
      id: string;
      command: string;
      args: readonly string[];
      cwd: string;
      env: Readonly<Record<string, string>>;
      confined?: { read: readonly string[]; write: readonly string[]; hosts: readonly string[] };
    },
    signal: AbortSignal,
  ): Promise<HostServer>;
}
export interface HostServer {
  child: SpawnedProcess;
  /** Whether it ended because the host went away. Settles when that is known. */
  lost: Promise<boolean>;
}
