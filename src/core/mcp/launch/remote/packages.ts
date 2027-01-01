import * as z from 'zod';
import { KodaError, type IdGenerator } from '../../../kernel';
import type { ConnectionTransport } from '../../../provider-net';
import { sha256Hex } from '../../../workspace';
import { runtimeVersion, type Kind } from '../commands';
import {
  binaryName,
  constrainWheel,
  failed,
  pinPackage,
  verifyLock,
  type Package,
  type Replay,
} from '../package-pin';
import { npmArguments, wheelArguments } from '../packages';
import type { Preview } from '../prepare';
import type { McpHostMachine } from './ports';

/** npm and PyPI servers on a host, with the pins and the checks of this computer (L24b §5.34). */

export interface HostPackageDeps {
  ids: Pick<IdGenerator, 'ulid'>;
  transport: ConnectionTransport;
  catalogueIntegrity?: string | undefined;
}

const MAX_LOCK = 16 * 1024 * 1024;

/**
 * The interpreter of the host when it is new enough, else the one that Koda keeps there after a yes
 * (L24b §5.34).
 */
export async function hostRuntime(m: McpHostMachine, kind: Kind, signal: AbortSignal) {
  async function look(where: string) {
    const found = await m.steps.runtime(where, kind, signal);
    const version = runtimeVersion(found?.says ?? '');
    const [major = 0, minor = 0] = (version ?? '').split('.').map(Number);
    const fits =
      kind === 'node'
        ? major >= 20 && parseInt(found?.npmSays ?? '', 10) >= 9
        : major > 0 || minor >= 4;
    return found && version && fits ? found : undefined;
  }
  const own = await look(kind);
  if (own) return own;
  const managed = await m.managed(kind, signal);
  const found = managed && (await look(managed));
  if (found) return found;
  throw new KodaError('mcp.runtime_missing', { params: { tool: kind } });
}

const manifest = z.object({ bin: z.union([z.string(), z.record(z.string(), z.string())]) });
async function binOf(m: McpHostMachine, pkg: Package, path: string): Promise<string> {
  const bin = binaryName(pkg);
  let root = path;
  const scripts = m.path.sep === '/' ? ['bin', bin] : ['Scripts', `${bin}.exe`];
  let at = m.path.join(path, '.venv', ...scripts);
  if (pkg.kind === 'npm') {
    root = m.path.join(path, 'node_modules', pkg.name);
    const text = await m.read(m.path.join(root, 'package.json'), 1024 * 1024);
    const { bin: named } = manifest.parse(JSON.parse(text.toString('utf8')));
    at = m.path.join(root, typeof named === 'string' ? named : (named[bin] ?? failed()));
  }
  // A home folder may be a link, or have a second name on Windows. The package is none.
  const own = await m.realpath(path);
  const entry = await m.realpath(at);
  if (!own || !entry) failed();
  const inside = m.path.relative(m.path.join(own, m.path.relative(path, root)), entry);
  if (/^(?:\.\.(?:[\\/]|$)|$)/.test(inside) || m.path.isAbsolute(inside)) failed();
  if (!(await m.isFile(entry))) failed();
  return entry;
}

export function hostPackages(d: HostPackageDeps) {
  /** Servers whose old folders were looked for since this Core began. */
  const swept = new Set<string>();

  async function put(
    m: McpHostMachine,
    pkg: Package,
    path: string,
    runtime: Awaited<ReturnType<typeof hostRuntime>>,
    signal: AbortSignal,
    how: { replay?: Replay | undefined; scripts: boolean },
  ): Promise<Buffer<ArrayBuffer>> {
    const below = (name: string) => m.path.join(path, name);
    const run = (args: readonly string[]) => {
      const python = m.path.join(m.root, 'runtime/python');
      const cache = m.path.join(m.root, 'cache/uv');
      return m.steps.install(path, { command: runtime.command, args, python, cache }, signal);
    };
    const { replay } = how;
    const same = { replay: !!replay, scripts: how.scripts };
    if (pkg.kind === 'npm') {
      const lock = below('package-lock.json');
      const npm = npmArguments(path, m.path.join, `${pkg.name}@${pkg.version ?? failed()}`, same);
      await m.write(below('package.json'), Buffer.from(npm.manifest));
      if (replay) await m.write(lock, replay.lock);
      await run([runtime.npm, ...npm.args]);
      return m.read(lock, MAX_LOCK);
    }
    const lock = below('requirements.txt');
    const steps = wheelArguments(same);
    if (replay) await m.write(lock, replay.lock);
    else {
      const wanted = `${pkg.name}==${pkg.version ?? failed()}\n`;
      await m.write(below('requirements.in'), Buffer.from(wanted));
      await run(steps.compile);
    }
    let bytes = await m.read(lock, MAX_LOCK);
    if (d.catalogueIntegrity) {
      bytes = Buffer.from(constrainWheel(pkg, bytes, d.catalogueIntegrity));
      await m.steps.remove(lock, signal);
      await m.write(lock, bytes);
    }
    verifyLock(pkg, bytes, '');
    await run(steps.venv);
    await run(steps.install);
    return bytes;
  }

  return async function install(
    m: McpHostMachine,
    pkg: Package,
    id: string,
    signal: AbortSignal,
    scripts: boolean,
    replay?: Replay,
  ): Promise<Preview> {
    if (replay && sha256Hex(replay.lock) !== replay.lockHash) failed();
    const runtime = await hostRuntime(m, pkg.kind === 'npm' ? 'node' : 'uv', signal);
    const { launch, integrity } = await pinPackage(pkg, d.transport, signal, replay);
    if (launch.kind === 'npm' && d.catalogueIntegrity && d.catalogueIntegrity !== integrity)
      failed();
    if (replay) verifyLock(launch, replay.lock, integrity);
    const all = m.path.join(m.root, 'pkgs', launch.kind);
    const path = m.path.join(all, `${launch.name}@${launch.version}`, `${id}-${d.ids.ulid()}`);
    // A host that is away keeps the folder until the next installation of the server there.
    const remove = () =>
      m.steps.remove(path).then(
        () => undefined,
        () => undefined,
      );
    await m.steps.make(path, swept.has(id) ? null : { id, below: all }, signal);
    swept.add(id);
    try {
      const lock = await put(m, launch, path, runtime, signal, { replay, scripts });
      const lockedDependencies = verifyLock(launch, lock, integrity);
      const lockHash = sha256Hex(lock);
      if (replay && replay.lockHash !== lockHash) failed();
      return {
        ...{ launch, integrity: integrity || lockHash, lockedDependencies, lock, lockHash, path },
        bin: await binOf(m, launch, path),
        there: {
          remove,
          fingerprint: () => m.steps.look(path),
        },
      };
    } catch (error) {
      await remove();
      if (error instanceof KodaError) throw error;
      return failed();
    }
  };
}
export type HostPackages = ReturnType<typeof hostPackages>;
