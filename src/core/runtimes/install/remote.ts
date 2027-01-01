import { posix, win32 } from 'node:path';
import { CredentialIdSchema } from '@koda/contracts/entities/provider';
import { KodaError, type Clock } from '../../kernel';
import type { ProcessSpawner } from '../../processes';
import type { BridgeReason } from '../policy';
import type { ExternalKind } from '../ports';
import type { Executable, Machine } from './ports';
import { probe, quota } from './probe';
import { ProbeProcesses } from './process';
import { findOnWindows, type RemoteWindows } from './remote-windows';

/**
 * The agent CLIs of an SSH host (L05 §5.14.4). The rest of this module asks for a program at any
 * time, also while the host is away, so what the host said last is kept here.
 */

/** What the host gives. Each function rejects with `host.offline` without a link. */
export interface RemoteHost {
  platform: string;
  /** The home folder of the user there. */
  home(): string;
  /** The folder of this desktop on the host, `~/.koda/n/<ns>` as its full path. */
  folder(): string;
  /** Its login shell. */
  shell(): string;
  /** Asks what an agent CLI there can reach, once for each connection. */
  learn(): Promise<void>;
  unbridged(): BridgeReason | null;
  /** Runs a fixed script with these arguments and gives what it said. It rejects when it failed. */
  script(text: string, args: readonly string[]): Promise<string>;
  /** A Windows host has no shell for the scripts below, so it is asked this way (L24b §5.31). */
  native?(): Promise<RemoteWindows>;
  /** Programs with pipes that end with the link. Their variables belong to the host. */
  spawner: ProcessSpawner;
  /** A port of the host on this computer. */
  lend(port: number): Promise<{ port: number; close(): Promise<void> }>;
  forward: NonNullable<Machine['forward']>;
}

/** Where installers put a CLI that a login shell does not search (L05 §5.4). */
const PLACES = ['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin'];

const FIND = `look() {
  case $1 in /*) ;; *) return ;; esac
  [ -f "$1" ] || return
  r=$(readlink -f -- "$1" 2> /dev/null) || r=$(cd -P -- "\${1%/*}/" && pwd)/\${1##*/}
  [ -f "$r" ] && [ -x "$r" ] || { echo blocked; exit; }
  s=$(stat -Lc '%d:%i:%s:%Z:%Y' -- "$r" 2> /dev/null) || s=$(stat -Lf '%d:%i:%z:%c:%m' "$r") || exit 1
  printf 'found\\n%s\\n%s\\n' "$r" "$s"
  exit
}
name=$1
shift
case $name in
  /*) look "$name" ;;
  *)
    look "$(command -v -- "$name" 2> /dev/null)"
    for place in "$@"; do look "$place/$name"; done ;;
esac
echo none
`;
/** A folder that is there already belongs to somebody, so it is no private one. */
const MAKE = `umask 077
mkdir -p -- "\${1%/*}" && [ ! -h "\${1%/*}" ] && [ -O "\${1%/*}" ] && chmod 700 "\${1%/*}" && mkdir -- "$1"
`;
const REMOVE = `rm -rf -- "$1"
`;
/** Logins that were removed while the host was away. Nothing in them is read. */
const SWEEP = `for one in "$1"/crd_*; do
  [ -d "$one" ] && [ ! -h "$one" ] || continue
  case " $2 " in *" \${one##*/} "*) ;; *) rm -rf -- "$one" ;; esac
done
`;

export function remoteMachine(
  host: RemoteHost,
  deps: { clock: Clock; uuid: () => string },
): Machine & {
  /** Removes the folder of each login that is not one of these. */
  sweep(logins: readonly string[]): Promise<void>;
  close(): void;
} {
  const processes = new ProbeProcesses(deps.clock, host.spawner, deps.uuid, host.lend);
  const found = new Map<string, Executable | 'none' | 'blocked'>();
  /** Folders of logins that are being made, and have no row yet. */
  const making = new Set<string>();
  const refused = () => new KodaError('runtime.not_executable');
  const rules = () => (host.platform === 'win32' ? win32 : posix);
  /** What an agent can write there is no program of the user (L05 §5.4). */
  function isOwn(path: string): boolean {
    const { dirname, join, sep } = rules();
    const fold = (text: string) => (host.platform === 'linux' ? text : text.toLowerCase());
    const own = [dirname(dirname(host.folder())), join(host.home(), 'koda')];
    return own.some((root) => fold(path).startsWith(fold(root + sep)));
  }
  /** The scripts of a POSIX shell, or the same on a Windows host. */
  async function files() {
    if (host.platform === 'win32') {
      const native = await host.native?.();
      if (!native)
        throw new KodaError('host.unsupported_platform', { params: { target: 'win32' } });
      return {
        find: (command: string) => findOnWindows(native, command, isOwn),
        make: native.folder,
        erase: native.erase,
        sweep: native.sweep,
      };
    }
    return {
      async find(command: string) {
        const home = host.home();
        const places = [
          ...PLACES.map((place) => posix.join(home, place)),
          '/opt/homebrew/bin',
          '/usr/local/bin',
        ];
        return read(await host.script(FIND, [command, ...places]));
      },
      make: (path: string) => host.script(MAKE, [path]),
      erase: (path: string) => host.script(REMOVE, [path]),
      sweep: (folder: string, keep: readonly string[]) =>
        host.script(SWEEP, [folder, keep.join(' ')]),
    };
  }

  function read(answer: string): Executable | 'none' | 'blocked' {
    const [what, path, stamp, end, ...more] = answer.split('\n');
    if (what === 'none' || what === 'blocked') return what;
    if (what !== 'found' || !path || !stamp || end !== '' || more.length || !posix.isAbsolute(path))
      throw refused();
    return isOwn(path) ? 'blocked' : { path, stamp };
  }
  const directory = (id: string) =>
    rules().join(host.folder(), 'cli', CredentialIdSchema.parse(id));

  return {
    get platform() {
      return host.platform;
    },
    get env() {
      return host.platform === 'win32' ? { USERPROFILE: host.home() } : { HOME: host.home() };
    },
    get shell() {
      return host.shell();
    },
    executable(command) {
      const known = found.get(command);
      if (!known) throw new KodaError('host.offline');
      if (known === 'none') throw new KodaError('runtime.not_installed');
      if (known === 'blocked') throw refused();
      return known;
    },
    async look(command) {
      if (!rules().isAbsolute(command) && !/^[-\w.]+$/.test(command)) throw refused();
      await host.learn();
      found.set(command, await (await files()).find(command));
    },
    directory: (id) => directory(id),
    async prepare(id) {
      making.add(id);
      await (await files()).make(directory(id));
    },
    async remove(id) {
      making.delete(id);
      await (await files()).erase(directory(id));
    },
    async sweep(logins) {
      const folder = rules().join(host.folder(), 'cli');
      await (await files()).sweep(folder, [...logins, ...making]);
    },
    async scratch(id) {
      const dir = rules().join(host.folder(), 'run', 'rts', id);
      await (await files()).make(dir);
      return {
        dir,
        // What stays goes away with the next connection.
        close: () =>
          files()
            .then((by) => by.erase(dir))
            .then(
              () => undefined,
              () => undefined,
            ),
      };
    },
    unbridged: host.unbridged,
    forward: host.forward,
    quota: (command) => quota(processes, command),
    run: (command) => processes.run(command),
    probe: (runtime: ExternalKind, command) => probe(processes, runtime, command),
    close: () => processes.close(),
  };
}
