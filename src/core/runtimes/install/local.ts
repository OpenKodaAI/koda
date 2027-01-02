import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { CredentialIdSchema } from '@koda/contracts/entities/provider';
import { KodaError } from '../../kernel';
import { buildChildEnv } from '../../secrets';
import type { ExternalKind } from '../ports';
import { probe, quota } from './probe';
import { ProbeProcesses } from './process';
import type { Executable, InstallDeps, Machine } from './ports';
import { HOME_PLACES, UNIX_PLACES, WINDOWS_PLACES } from './places';
import { npmShim } from './shim';

function inside(root: string, path: string) {
  const sub = relative(realpathSync(root), path);
  return !isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep);
}
export function localMachine(d: InstallDeps) {
  const data = realpathSync(d.dataDir);
  const processes = new ProbeProcesses(d.clock, d.spawner, d.uuid);
  const env = buildChildEnv({ platform: d.platform, source: d.env, consumer: 'agent-cli' });
  const home = env.HOME ?? env.USERPROFILE;
  const dirs =
    d.discovery === 'path'
      ? (env.PATH ?? '').split(delimiter).filter(isAbsolute)
      : [
          ...(env.PATH ?? '').split(delimiter),
          ...(home ? HOME_PLACES.map((place) => join(home, place)) : []),
          ...(d.platform === 'win32'
            ? WINDOWS_PLACES.map(([name, place]) => join(env[name] ?? '', place))
            : UNIX_PLACES),
        ].filter(isAbsolute);
  /**
   * A program from a package manager starts Node by its name, and starts programs of the person. An
   * app from the Dock has neither on its search path, so the child gets the one that found it (R5913).
   */
  const share = () => (env.PATH = [...new Set(dirs)].join(delimiter));
  share();
  const fail = () => new KodaError('runtime.not_executable');
  /** `null` when the file is absent. A file that may not run fails. */
  function accept(path: string) {
    if (!existsSync(path)) return null;
    try {
      const real = realpathSync(path);
      const folders = [d.workspaceFolder(), ...(d.served?.writable ?? [])];
      if (inside(data, real) || folders.some((dir) => dir && existsSync(dir) && inside(dir, real)))
        throw fail();
      const stat = statSync(real, { bigint: true });
      if (!stat.isFile()) throw fail();
      accessSync(real, constants.X_OK);
      return {
        path: real,
        stamp: [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':'),
      };
    } catch {
      throw fail();
    }
  }
  function first(paths: string[]) {
    for (const path of paths) {
      const found = accept(path);
      if (found) return found;
    }
    return null;
  }
  const search = (file: string) => first(dirs.map((dir) => join(dir, file)));
  /** Windows starts an `.exe`. An npm shim is replaced by what it names, never run (R4064). */
  function windows(file: Executable): Executable {
    if (/\.exe$/i.test(file.path)) return file;
    const shim = /\.cmd$/i.test(file.path) ? npmShim(file.path) : null;
    const target = shim && accept(shim.target);
    if (!shim || !target) throw fail();
    const node = shim.node && (accept(shim.node) ?? search('node.exe'));
    const program = shim.node ? node : target;
    if (!program || !/\.exe$/i.test(program.path)) throw fail();
    return {
      path: file.path,
      stamp: [...new Set([file, program, target])].map((part) => part.stamp).join('/'),
      launch: node ? [node.path, ...shim.args, target.path] : [target.path],
    };
  }
  function executable(command: string): Executable {
    if (d.discovery === 'disabled') throw new KodaError('runtime.not_installed');
    if (!isAbsolute(command) && !/^[-\w.]+$/.test(command)) throw fail();
    const win = d.platform === 'win32';
    const named = !win || /\.exe$/i.test(command);
    const found = isAbsolute(command)
      ? accept(command)
      : named
        ? search(command)
        : (search(command + '.exe') ?? search(command + '.cmd'));
    if (!found) throw new KodaError('runtime.not_installed');
    return win ? windows(found) : found;
  }
  let discovered: Promise<void> | undefined;
  async function readPath() {
    if (!home || !isAbsolute(home)) return;
    const win = d.platform === 'win32';
    const tool = win ? join(env.SystemRoot ?? '', 'System32', 'reg.exe') : d.shell;
    if (!isAbsolute(tool)) return;
    const command = executable(tool).path;
    const args = win
      ? ['query', 'HKCU\\Environment', '/v', 'Path']
      : ['-ilc', `printf '\\nKODA_PATH=%s\\n' "$PATH"`];
    const { code, stdout } = await processes.run({
      argv: [command, ...args],
      cwd: home,
      env,
      timeoutMs: 3000,
    });
    if (code !== 0) return;
    const value = win
      ? /^[ \t]*Path[ \t]+REG_(?:EXPAND_)?SZ[ \t]+([^\r\n]+)/im.exec(stdout)?.[1]
      : /^KODA_PATH=([^\r\n]+)\r?\n?$/.exec(stdout.slice(stdout.lastIndexOf('KODA_PATH=')))?.[1];
    if (!value) return;
    const candidates = value
      .split(delimiter)
      .filter(
        (p) =>
          isAbsolute(p) &&
          !p.includes('\0') &&
          !d.redactor.containsSecret(p) &&
          !p.startsWith('\\\\'),
      );
    dirs.unshift(...new Set(candidates));
    share();
  }
  function privateDir(parts: string[], create: boolean, root = data) {
    let path = root;
    for (const [index, part] of parts.entries()) {
      path = join(path, part);
      if (create && (index === parts.length - 1 || !existsSync(path)))
        mkdirSync(path, { mode: 0o700 });
      const stat = lstatSync(path);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        realpathSync(path) !== path ||
        (d.platform !== 'win32' && (stat.mode & 0o077) !== 0)
      )
        throw fail();
    }
    return path;
  }
  function directory(id: string, runtime: ExternalKind, create: boolean) {
    const name = CredentialIdSchema.parse(id);
    if (!d.served) return privateDir(['runtimes', runtime, name], create);
    const { logins } = d.served;
    return privateDir([basename(logins), name], create, realpathSync(dirname(logins)));
  }
  return {
    discoverPath() {
      if (d.discovery && d.discovery !== 'system') return Promise.resolve();
      return (discovered ??= readPath().catch(() => {}));
    },
    platform: d.platform,
    shell: d.shell,
    env,
    executable,
    directory,
    remove(id: string, runtime: ExternalKind) {
      rmSync(directory(id, runtime, false), { recursive: true });
    },
    scratch(id: string) {
      const dir = privateDir(['runtime-probes', id], true);
      return {
        dir,
        close() {
          rmSync(dir, { recursive: true, force: true });
        },
      };
    },
    quota: (cmd) => quota(processes, cmd),
    run: (cmd) => processes.run(cmd),
    probe: (runtime, cmd) => probe(processes, runtime, cmd),
    close: () => processes.close(),
  } satisfies Machine & { close(): void; discoverPath(): Promise<void> };
}
export function isolatedEnv(
  machine: Pick<Machine, 'platform' | 'env'>,
  runtime: ExternalKind,
  dir: string | null,
): Record<string, string> {
  return {
    ...buildChildEnv({ platform: machine.platform, source: machine.env, consumer: 'agent-cli' }),
    ...overrides(machine.platform, runtime, dir),
  };
}
export function overrides(platform: string, runtime: ExternalKind, dir: string | null) {
  const env: Record<string, string> = {};
  if (!dir) return env;
  if (runtime === 'claude-cli') return { ...env, CLAUDE_CONFIG_DIR: dir };
  if (runtime === 'codex') return { ...env, CODEX_HOME: dir };
  if (runtime === 'copilot') env.COPILOT_HOME = dir;
  return {
    ...env,
    HOME: dir,
    XDG_CONFIG_HOME: dir,
    XDG_DATA_HOME: dir,
    XDG_CACHE_HOME: dir,
    XDG_STATE_HOME: dir,
    ...(platform === 'win32' ? { USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir } : {}),
  };
}
