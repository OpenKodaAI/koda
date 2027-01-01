import { win32 } from 'node:path';
import { KodaError } from '../../../kernel';
import { npmShim } from '../review';
import type { HostSteps } from './ports';

/** What a Windows host does for its MCP servers (L15 §5.15). Its driver has the PowerShell. */

export interface WindowsServerHost {
  home: string;
  /**
   * Runs a program with the variables that Windows needs, these ones and those that `keep` names.
   * Gives what it said, or nothing for a `quiet` one. Rejects with `mcp.install_failed`.
   */
  run(
    command: {
      argv: readonly string[];
      cwd: string;
      env: Readonly<Record<string, string>>;
      keep?: readonly string[];
    },
    options: { signal?: AbortSignal; timeoutMs: number; quiet?: boolean },
  ): Promise<string>;
  /** The full path of the first of these file names in the search path. */
  find(names: readonly string[], folders: readonly string[]): Promise<string | null>;
  isFile(path: string): Promise<boolean>;
  /** The text of a small file. Null for a larger one. */
  text(path: string, limit: number): Promise<string | null>;
  /** A new private folder. */
  folder(path: string): Promise<void>;
  erase(path: string): Promise<void>;
  servers: {
    own(folders: readonly string[], signal?: AbortSignal): Promise<void>;
    drop(below: string, id: string, signal?: AbortSignal): Promise<void>;
    digest(path: string): Promise<string>;
  };
}

const LOOK_MS = 15_000;
const INSTALL_MS = 120_000;
const SHIM_BYTES = 64 * 1024;
const PROXIES = ['HTTPS_PROXY', 'NO_PROXY'];
const isBatch = (path: string) => /\.(?:cmd|bat)$/i.test(path);

export function windowsSteps(host: WindowsServerHost): HostSteps {
  /** The host answered that it could not. That it is away is said as it is. */
  const work = async <T>(doing: Promise<T>): Promise<T> => {
    try {
      return await doing;
    } catch (error) {
      if (error instanceof KodaError && error.code !== 'host.unreachable') throw error;
      throw new KodaError('mcp.install_failed');
    }
  };
  /** The first line of what a program says about itself. Empty when it cannot. */
  const says = async (argv: readonly string[], signal: AbortSignal) => {
    const use = { signal, timeoutMs: LOOK_MS };
    const said = await host.run({ argv, cwd: host.home, env: {} }, use).catch((error: unknown) => {
      if (error instanceof KodaError && error.code === 'mcp.install_failed') return '';
      throw error;
    });
    return said.split(/\r?\n/)[0]?.trim() ?? '';
  };

  return {
    async where(name) {
      let file: string | null = name;
      if (!win32.isAbsolute(name)) {
        if (/[\\/:]/.test(name)) return null;
        const names = win32.extname(name)
          ? [name]
          : ['.exe', '.cmd', '.bat'].map((end) => name + end);
        file = await work(host.find(names, []));
      }
      if (file === null || !isBatch(file) || !(await host.isFile(file)))
        return file === null ? null : { command: file, before: [] };
      const script = npmShim(file, (await host.text(file, SHIM_BYTES)) ?? '');
      if (script === undefined) return { command: file, before: [] };
      const node = await work(host.find(['node.exe'], []));
      if (node === null) throw new KodaError('mcp.runtime_missing', { params: { tool: 'node' } });
      return { command: node, before: [script] };
    },
    async engine(signal) {
      const command = await work(host.find(['docker.exe', 'podman.exe'], []));
      if (command === null || !/docker\.exe$/i.test(command)) return command;
      // An image of Linux and the limits of its container mean nothing to the other kind.
      const system = await says([command, 'version', '--format', '{{.Server.Os}}'], signal);
      if (system !== 'windows') return command;
      const params = { tool: 'docker', reason: 'windows_containers' };
      throw new KodaError('mcp.runtime_missing', { params });
    },
    async image(engine, words, signal) {
      const command = { argv: [engine, ...words], cwd: host.home, env: {} };
      const quiet = words[0] === 'pull';
      const said = await host.run(command, { signal, timeoutMs: INSTALL_MS, quiet });
      return said.trim();
    },
    own: (folders, signal) => work(host.servers.own(folders, signal)),
    async runtime(where, kind, signal) {
      const command = win32.isAbsolute(where) ? where : await work(host.find([`${where}.exe`], []));
      if (command === null || !(await host.isFile(command))) return null;
      const found = { command, says: await says([command, '--version'], signal), npm: '' };
      if (kind === 'uv') return { ...found, npmSays: '' };
      const npm = win32.join(win32.dirname(command), 'node_modules/npm/bin/npm-cli.js');
      if (!(await host.isFile(npm))) return { ...found, npmSays: '' };
      return { ...found, npm, npmSays: await says([command, npm, '--version'], signal) };
    },
    async make(path, old, signal) {
      if (old) await work(host.servers.drop(old.below, old.id, signal));
      await work(host.folder(path));
    },
    async install(folder, { command, args, python, cache }, signal) {
      const shell = await work(host.find(['cmd.exe'], []));
      const own = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR'];
      const env = {
        ...Object.fromEntries(own.map((name) => [name, folder])),
        PATH: [win32.dirname(command), ...(shell ? [win32.dirname(shell)] : [])].join(';'),
        UV_PYTHON_INSTALL_DIR: python,
        UV_CACHE_DIR: cache,
      };
      const step = { argv: [command, ...args], cwd: folder, env, keep: PROXIES };
      await host.run(step, { signal, timeoutMs: INSTALL_MS, quiet: true });
    },
    look: (path) => work(host.servers.digest(path)),
    remove: (path) => work(host.erase(path)),
  };
}
